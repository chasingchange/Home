-- Run this once in the Supabase SQL editor, AFTER client_checkin_coach_notes.sql.
--
-- "Cancel" on the Check-in Master Database (checkin-notes/): when the coach
-- and a client don't meet this week, the row can be marked cancelled so it
-- folds down to one line (name, time, "Cancelled — didn't meet"). "Undo"
-- brings it back. cancelled_at is when it was cancelled; NULL means the
-- meeting is still on. Per client, per week, so next week starts fresh.
--
-- Same table and policies as the Wins / Objectives notes, so nothing else
-- to set up. Until this is run the page still works and keeps cancelled
-- check-ins in this browser only.
alter table public.client_checkin_coach_notes
  add column if not exists cancelled_at timestamptz;
