-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- A client's current calorie and macro targets: one row per client. Written
-- by the macro calculator (/macro/, "Save to my profile"; a coach saves for a
-- client by opening /macro/?client=<id>). Read by the Body page, which shows
-- them at the top, and by meal plans, which follow them unless a plan sets
-- its own (client-portal/body/meal-plans.js).
--
-- stats: what the numbers were worked out from, all optional —
--   { "weight_lb": 182, "height_in": 71, "age": 34, "sex": "male",
--     "body_fat": 22, "activity": "moderate", "bmr": 1790, "tdee": 2775,
--     "weekly_lb": 0.5, "units": "us", "macro_style": "standard",
--     "goal_mode": "standard", "target_weight_lb": 170, "target_body_fat": 15 }

create table if not exists public.client_nutrition_targets (
  client_id   uuid primary key references public.profiles(id) on delete cascade,
  kcal        integer,
  protein     integer,
  carbs       integer,
  fat         integer,
  goal        text not null default 'maintain' check (goal in ('lose','maintain','gain')),
  stats       jsonb not null default '{}',
  source      text not null default 'Macro Calculator',
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

drop trigger if exists client_nutrition_targets_set_updated_at on public.client_nutrition_targets;
create trigger client_nutrition_targets_set_updated_at
  before update on public.client_nutrition_targets
  for each row execute procedure public.set_updated_at();

alter table public.client_nutrition_targets enable row level security;

drop policy if exists "own or coach can read nutrition targets" on public.client_nutrition_targets;
create policy "own or coach can read nutrition targets" on public.client_nutrition_targets for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write nutrition targets" on public.client_nutrition_targets;
create policy "own or coach can write nutrition targets" on public.client_nutrition_targets for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_nutrition_targets to authenticated;
