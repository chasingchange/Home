-- Goals as projects: to-dos on a goal keep a drag order and can hold
-- subtasks, and clients can add to-dos to their own goals.
-- Applied 2026-12-05. Safe to re-run.

alter table public.client_assignments
  add column if not exists goal_position int;

-- [{ "label": "Compare 3 banks", "done": false }, …]
alter table public.client_assignments
  add column if not exists subtasks jsonb not null default '[]'::jsonb;

-- Clients may add to-dos, but only ones tied to one of their own goals.
drop policy if exists "client can insert own goal todos" on public.client_assignments;
create policy "client can insert own goal todos" on public.client_assignments
  for insert with check (
    client_id = auth.uid()
    and kind = 'todo'
    and goal_id is not null
    and exists (select 1 from public.client_goals g where g.id = goal_id and g.client_id = auth.uid())
  );
