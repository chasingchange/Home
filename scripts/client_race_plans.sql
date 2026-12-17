-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- A client's current race plan: one row per client. Written by the race
-- planner (/race-planner/, "Save to my Body page"; a coach saves for a client
-- by opening /race-planner/?client=<id>). Read by the Body page, which shows
-- it under Fitness → Cardio (client-portal/body/index.html).
--
-- race:        5k | 10k | half | full
-- goal:        finish | time
-- start_date:  the Monday of week 1, so the Body page can show "this week"
-- inputs:      the planner's form, so opening the planner again fills it in
--              { unit, dist, weeks, raceDate, goal, goalTime, prs:{…}, longRunMi, days:[0-6] }
-- plan:        the plan as built, so the Body page draws it without the planner
--              { unit, raceLabel, focus, focusText, focusNote, predicted, goalLabel,
--                paces:[{ name, sub, value, color }],
--                weeks:[{ phase, isCut, isRace, long, key,
--                         days:[{ day, type, label, color, desc }] }],
--                log:{ "<day>": { done, to, skip, makeup, dist }, "m<day>": { done, skip, dist } } }
--              log is written by the Body page as runs are checked off, moved or
--              skipped, or edited to another distance (dist, in the plan's unit;
--              the planned distance stays in weeks) (<day> = days since start_date
--              of the run as planned);
--              the planner keeps it when a plan is saved again with the same start.
--              trainerize: { at } when the coach has marked the plan "On Trainerize"
--              on the Body page (a note only, not a completion status); the
--              planner keeps it when the plan is saved again.

create table if not exists public.client_race_plans (
  client_id     uuid primary key references public.profiles(id) on delete cascade,
  race          text not null check (race in ('5k','10k','half','full')),
  goal          text not null default 'finish' check (goal in ('finish','time')),
  goal_time_sec integer,
  race_date     date,
  start_date    date not null,
  weeks         integer not null check (weeks between 1 and 52),
  inputs        jsonb not null default '{}',
  plan          jsonb not null default '{}',
  source        text not null default 'Race Planner',
  updated_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

drop trigger if exists client_race_plans_set_updated_at on public.client_race_plans;
create trigger client_race_plans_set_updated_at
  before update on public.client_race_plans
  for each row execute procedure public.set_updated_at();

alter table public.client_race_plans enable row level security;

drop policy if exists "own or coach can read race plans" on public.client_race_plans;
create policy "own or coach can read race plans" on public.client_race_plans for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write race plans" on public.client_race_plans;
create policy "own or coach can write race plans" on public.client_race_plans for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_race_plans to authenticated;
