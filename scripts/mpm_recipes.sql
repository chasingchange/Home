-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- The coach's edits to the Meal Prep Matrix (meal-prep-matrix/index.html).
-- The built-in recipes live in meal-prep-matrix/recipes.js and howto.js; a row
-- here changes one of them, hides it, or adds a new recipe. Anyone can read
-- (the Matrix is a public page); only the coach can write.
--
-- key:  "builtin:<meal>:<original name>" for an edited built-in recipe,
--       "custom:<uuid>" for a recipe the coach added.
-- meal: breakfast | lunch | dinner | snack | dessert
-- data: { "name": "Taco Bowl", "label": "Mexican", "vegan": false, "df": true,
--         "kcal": 580, "p": 41, "c": 83, "f": 10,
--         "howto": [ { "h": "Ingredients | 1 Serving", "ul": ["…"] },
--                    { "h": "Ingredients | 7 Servings", "ul": ["…"] },
--                    { "h": "Instructions", "ol": ["…"] } ] }
--       Macros stay off the Matrix page; meal plans and the helper use them.
-- hidden: true takes the recipe off the Matrix.

create table if not exists public.mpm_recipes (
  key         text primary key,
  meal        text not null check (meal in ('breakfast','lunch','dinner','snack','dessert')),
  data        jsonb not null default '{}',
  hidden      boolean not null default false,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

drop trigger if exists mpm_recipes_set_updated_at on public.mpm_recipes;
create trigger mpm_recipes_set_updated_at
  before update on public.mpm_recipes
  for each row execute procedure public.set_updated_at();

alter table public.mpm_recipes enable row level security;

drop policy if exists "anyone can read matrix recipes" on public.mpm_recipes;
create policy "anyone can read matrix recipes" on public.mpm_recipes for select
  using (true);

drop policy if exists "coach can write matrix recipes" on public.mpm_recipes;
create policy "coach can write matrix recipes" on public.mpm_recipes for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select on public.mpm_recipes to anon, authenticated;
grant insert, update, delete on public.mpm_recipes to authenticated;
