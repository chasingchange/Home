-- Run this once in the Supabase SQL editor, AFTER client_race_plans.sql,
-- client_portal_profile.sql (depends on public.is_coach(uuid)) and
-- notion_client_import.sql (depends on public.set_updated_at()). Safe to re-run.
--
-- 1. client_food_logs: a client's food log, one row per client. Written by The
--    Food Log (/food-log/) and the Body page (Nutrition → Food Log); a coach
--    saves for a client from either. Both go through food-log/food-store.js.
--    data: { v:1, updated:'<iso>', days:{ 'YYYY-MM-DD': [{ m, f, k, p, c, t, b, h?, a? }] } }
--          (see food-log/food-log.js). days_logged / first_day / last_day are a
--          quick look without opening the JSON.
--
-- 2. client_saved_versions: earlier copies to roll back to, for the food log
--    and the race plan. The triggers below write them, so nothing can replace
--    or delete a saved copy without the old one being kept first, whichever
--    page did it. The newest 20 of each kind are kept per client. Restoring
--    one is an ordinary save, so the copy it replaces is kept too.
--    kind:     food_log | race_plan
--    snapshot: the columns to put back (everything but ids and timestamps)
--    summary:  small facts for the list (days, first, last | race, weeks, …)
--    saved_at: when that copy was last saved; created_at: when it was replaced

create table if not exists public.client_food_logs (
  client_id   uuid primary key references public.profiles(id) on delete cascade,
  data        jsonb not null default '{"v":1,"days":{}}',
  days_logged integer not null default 0,
  first_day   date,
  last_day    date,
  source      text not null default 'The Food Log',
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

drop trigger if exists client_food_logs_set_updated_at on public.client_food_logs;
create trigger client_food_logs_set_updated_at
  before update on public.client_food_logs
  for each row execute procedure public.set_updated_at();

alter table public.client_food_logs enable row level security;

drop policy if exists "own or coach can read food logs" on public.client_food_logs;
create policy "own or coach can read food logs" on public.client_food_logs for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write food logs" on public.client_food_logs;
create policy "own or coach can write food logs" on public.client_food_logs for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_food_logs to authenticated;

create table if not exists public.client_saved_versions (
  id          bigint generated always as identity primary key,
  client_id   uuid not null references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('food_log','race_plan')),
  snapshot    jsonb not null,
  summary     jsonb not null default '{}',
  saved_at    timestamptz not null,
  created_at  timestamptz not null default now()
);

create index if not exists client_saved_versions_lookup
  on public.client_saved_versions (client_id, kind, id desc);

-- Read only: rows are written by the triggers, never by a page.
alter table public.client_saved_versions enable row level security;

drop policy if exists "own or coach can read saved versions" on public.client_saved_versions;
create policy "own or coach can read saved versions" on public.client_saved_versions for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

revoke all on public.client_saved_versions from anon, authenticated;
grant select on public.client_saved_versions to authenticated;

create or replace function public.keep_saved_version() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  k    text := tg_argv[0];
  o    jsonb := to_jsonb(old);
  snap jsonb;
  info jsonb;
begin
  if k = 'food_log' then
    -- Same days, or nothing in the old copy: nothing would be lost.
    if tg_op = 'UPDATE' and old.data->'days' is not distinct from new.data->'days' then return null; end if;
    if coalesce(old.data->'days', '{}'::jsonb) = '{}'::jsonb then return null; end if;
    info := jsonb_build_object('days', old.days_logged, 'first', old.first_day, 'last', old.last_day);
  else
    -- Checking off, moving or skipping a run only changes plan.log: not a new version.
    if tg_op = 'UPDATE'
      and (old.plan - 'log') is not distinct from (new.plan - 'log')
      and old.start_date is not distinct from new.start_date
      and old.race_date is not distinct from new.race_date
      -- A log wiped by a save still counts as a loss.
      and not (coalesce(old.plan->'log', '{}'::jsonb) <> '{}'::jsonb and new.plan->'log' is null)
    then return null; end if;
    info := jsonb_build_object('race', old.race, 'weeks', old.weeks, 'race_date', old.race_date, 'start_date', old.start_date,
      'done', (select count(*) from jsonb_each(case when jsonb_typeof(old.plan->'log') = 'object' then old.plan->'log' else '{}'::jsonb end) e where e.value->>'done' = 'true'));
  end if;
  -- The whole client is being deleted: there's no one to keep it for.
  if not exists (select 1 from public.profiles where id = old.client_id) then return null; end if;

  snap := o - 'client_id' - 'created_at' - 'updated_at' - 'updated_by' - 'source';
  insert into public.client_saved_versions (client_id, kind, snapshot, summary, saved_at)
    values (old.client_id, k, snap, info, old.updated_at);
  delete from public.client_saved_versions v
    where v.client_id = old.client_id and v.kind = k
      and v.id not in (select id from public.client_saved_versions
                       where client_id = old.client_id and kind = k order by id desc limit 20);
  return null;
end $$;

revoke all on function public.keep_saved_version() from public, anon, authenticated;

drop trigger if exists client_food_logs_keep_version on public.client_food_logs;
create trigger client_food_logs_keep_version
  after update or delete on public.client_food_logs
  for each row execute procedure public.keep_saved_version('food_log');

drop trigger if exists client_race_plans_keep_version on public.client_race_plans;
create trigger client_race_plans_keep_version
  after update or delete on public.client_race_plans
  for each row execute procedure public.keep_saved_version('race_plan');
