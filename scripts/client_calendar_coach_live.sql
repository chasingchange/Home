-- Run this once in the Supabase SQL editor, AFTER client_calendar_write.sql
-- and client_google_tokens.sql.
--
-- Lets a coach's calendar edits land on a client's Google Calendar straight
-- away, instead of waiting for the client to next open their portal.
--
-- How it works: the google-calendar-token Edge Function now accepts
-- { action: "token", client_id } from a coach (public.is_coach) and hands
-- back an hour-long access token for that client's Google Calendar. The
-- refresh token still never leaves the server. Redeploy the function:
--   supabase functions deploy google-calendar-token --project-ref datrgkjqwyfcbmtwwifm
--
-- This script lets the coach's browser also refresh the client's saved
-- copy of their events (client_calendar_connections.events), so the Body
-- page's training week and other coach views pick up the change at once.
-- Without it, coach edits still land on Google; only that saved copy waits
-- until the client's next visit.
--
-- Outlook is unchanged: its sign-in lives only in the client's browser, so
-- coach edits to Outlook events still wait for the client's next visit.

drop policy if exists "coach can update" on public.client_calendar_connections;
create policy "coach can update" on public.client_calendar_connections for update
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));
