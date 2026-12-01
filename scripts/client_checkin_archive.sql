-- Run this once in the Supabase SQL editor, AFTER client_checkin_coach_notes.sql.
--
-- "Archive" on the Check-in Master Database (checkin-notes/): once the coach
-- has met with a client, the row can be archived so it folds down to one
-- line (name, time, "Archived"). archived_at is when it was archived; NULL
-- means the row is open. Per client, per week, so next week starts fresh.
--
-- Same table and policies as the Wins / Objectives notes, so nothing else
-- to set up. Until this is run the page still works and keeps archived rows
-- in the browser only.
alter table public.client_checkin_coach_notes
  add column if not exists archived_at timestamptz;
