-- Run this once in the Supabase SQL editor, AFTER client_checkin_coach_notes.sql.
--
-- Editable check-in date & time on the Check-in Master Database
-- (checkin-notes/). Click a client's time chip (or "Set time") to change when
-- their meeting is this week — for when someone moves. meeting_at is the
-- coach's own answer and wins over the Google Calendar and the Notion
-- "Check-In Time" (checkin_at). NULL means "go by the calendar / Notion".
--
-- Same table and policies as the Wins / Objectives notes, so nothing else
-- to set up. Until this is run the page still works and keeps edited times
-- in this browser only.
alter table public.client_checkin_coach_notes
  add column if not exists meeting_at timestamptz;
