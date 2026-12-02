-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- and assignment_library.sql (depends on public.is_coach(uuid)).
--
-- "Not needed" overrides for required assignments.
--
-- Library items tagged "Expected" / "Required" are required for every
-- client. Some clients already have the thing (e.g. they've already got
-- their Ideal Gem), so the coach can mark that item "Not needed" for that
-- one client from the Check-in Master Database assignments strip
-- (checkin-notes/assign.js). A waived item no longer counts toward the
-- client's "expected done" total and never shows as behind.
--
-- COACH ONLY. One row per client per library item; delete the row to make
-- it required again.

create table if not exists public.client_assignment_waivers (
  client_id   uuid not null references public.profiles(id) on delete cascade,
  library_id  uuid not null references public.assignment_library(id) on delete cascade,
  note        text not null default '',
  waived_at   timestamptz not null default now(),
  primary key (client_id, library_id)
);

alter table public.client_assignment_waivers enable row level security;

drop policy if exists "coach reads and writes waivers" on public.client_assignment_waivers;
create policy "coach reads and writes waivers" on public.client_assignment_waivers for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_assignment_waivers to authenticated;
