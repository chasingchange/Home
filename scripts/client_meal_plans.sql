-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- Backs the Meal Plans tab on the client's Body page
-- (client-portal/body/index.html). A client can have any number of plans,
-- each for a cut, a bulk or maintenance. Both the client and the coach can
-- create, edit and delete them.
--
-- targets: { "kcal": 1800, "p": 160, "c": 170, "f": 50 } (all optional)
-- meals:   [ { "name": "Breakfast",
--              "options": [                       -- "OR" alternatives
--                { "items": [ { "name": "Protein Shake", "kcal": 160, "p": 30, "c": 5, "f": 3 } ] }
--              ] } ]
-- Day totals use the first option of each meal.

create table if not exists public.client_meal_plans (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.profiles(id) on delete cascade,
  title       text not null default 'Meal plan',
  goal        text not null default 'cut' check (goal in ('cut','bulk','maintain')),
  targets     jsonb not null default '{}',
  meals       jsonb not null default '[]',
  notes       text not null default '',
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists client_meal_plans_client_idx
  on public.client_meal_plans (client_id, created_at);

drop trigger if exists client_meal_plans_set_updated_at on public.client_meal_plans;
create trigger client_meal_plans_set_updated_at
  before update on public.client_meal_plans
  for each row execute procedure public.set_updated_at();

alter table public.client_meal_plans enable row level security;

drop policy if exists "own or coach can read meal plans" on public.client_meal_plans;
create policy "own or coach can read meal plans" on public.client_meal_plans for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write meal plans" on public.client_meal_plans;
create policy "own or coach can write meal plans" on public.client_meal_plans for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_meal_plans to authenticated;
