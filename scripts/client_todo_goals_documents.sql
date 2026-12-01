-- Run once in the Supabase SQL editor, AFTER client_todos.sql and
-- goal_tab_migration.sql. Safe to re-run.
--
-- 1. To-dos linked to goals. A to-do (client_assignments, kind 'todo') can
--    belong to one goal; the goal shows its to-dos where milestones used to
--    be, and counts them for its progress bar. Deleting the goal keeps the
--    to-dos (they just lose the link).
--
-- 2. Documents. Per-client links the coach (or client) wants kept somewhere
--    on their own instead of inside a note: a finished memoir, a plan, a
--    shared spreadsheet. Shown at the top of the client's Uploads tab;
--    Google Docs / Sheets / Slides / Drive files open in a viewer on the
--    page.

alter table public.client_assignments
  add column if not exists goal_id uuid references public.client_goals(id) on delete set null;

create index if not exists client_assignments_goal_idx
  on public.client_assignments (goal_id) where goal_id is not null;

create table if not exists public.client_documents (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.profiles(id) on delete cascade,
  title       text not null default '',
  url         text not null,
  created_by  text not null default 'coach',   -- coach | client
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists client_documents_client_idx
  on public.client_documents (client_id, created_at desc);

alter table public.client_documents enable row level security;

drop policy if exists "own or coach reads documents" on public.client_documents;
create policy "own or coach reads documents" on public.client_documents for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach writes documents" on public.client_documents;
create policy "own or coach writes documents" on public.client_documents for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_documents to authenticated;
