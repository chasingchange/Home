-- Run once in the Supabase SQL editor, AFTER client_checkin_coach_notes.sql,
-- client_checkin_prep.sql and notion_client_import.sql. Safe to re-run.
--
-- The Notion bridge: the in-between stage while some clients still use
-- Notion. The coach works only in the portal; the bridge keeps Notion in
-- step for the clients who haven't moved over yet.
--
--   Notion → portal (every client, automatic)
--     Client Pre Call Form rows  → client_pre_call_submissions
--     Check In rows              → Wins / Coach's Objectives (Tyler's Notes),
--                                  Claude's Talking Points (client_checkin_prep),
--                                  and the meeting time (Check-In Time) the
--                                  Check-in Notes page groups clients by.
--   Portal → Notion (only clients marked "On Notion")
--     Wins and Coach's Objectives you write in the portal are copied to that
--     week's Check In row (Wins, Tyler's Notes) so they still see them there.
--     Empty fields never blank out what's in Notion.
--
-- The notion-checkins Edge Function does the work (action "sync"). It runs
-- every 10 minutes from pg_cron below, and the Check-in Notes page also runs
-- it when you open it or press "Sync Notion".

-- ─── Who is still on Notion ──────────────────────────────────────────────
create table if not exists public.client_notion_bridge (
  client_id   uuid primary key references public.profiles(id) on delete cascade,
  on_notion   boolean not null default true,
  updated_at  timestamptz not null default now()
);

alter table public.client_notion_bridge enable row level security;

drop policy if exists "coach manages notion bridge" on public.client_notion_bridge;
create policy "coach manages notion bridge" on public.client_notion_bridge for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_notion_bridge to authenticated;

-- First guess: clients linked to a Notion CRM page who have never signed in
-- to the portal are still on Notion. Flip anyone on the Check-in Notes page.
insert into public.client_notion_bridge (client_id, on_notion)
select d.client_id, true
from public.client_dashboard d
join auth.users u on u.id = d.client_id
where coalesce(d.notion_page_id, '') <> '' and u.last_sign_in_at is null
on conflict (client_id) do nothing;

-- ─── Coach notes: meeting time + what was last copied to Notion ─────────
alter table public.client_checkin_coach_notes
  add column if not exists checkin_at       timestamptz,   -- Notion "Check-In Time" for that week
  add column if not exists notion_page_id   text not null default '',
  add column if not exists notion_pushed_at timestamptz;

-- updated_at moves only when the notes themselves change, so the bridge can
-- tell which rows still need copying to Notion.
create or replace function public.coach_notes_touch()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT'
     or new.wins is distinct from old.wins
     or new.coach_objectives is distinct from old.coach_objectives then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end $$;

drop trigger if exists client_checkin_coach_notes_touch on public.client_checkin_coach_notes;
create trigger client_checkin_coach_notes_touch
  before insert or update on public.client_checkin_coach_notes
  for each row execute procedure public.coach_notes_touch();

-- ─── Every 10 minutes: run the sync ──────────────────────────────────────
-- Before running this part, set the same random string in two places:
--   1. supabase secrets set NOTION_SYNC_SECRET=<long random string>
--   2. select vault.create_secret('<same string>', 'notion_sync_secret');
--      (to change it later: select vault.update_secret(id, '<new>') using
--       the id from vault.secrets where name = 'notion_sync_secret')
create extension if not exists pg_net;
create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'notion-bridge-sync';
select cron.schedule('notion-bridge-sync', '*/10 * * * *', $cron$
  select net.http_post(
    url     := 'https://datrgkjqwyfcbmtwwifm.supabase.co/functions/v1/notion-checkins',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-key', (select decrypted_secret from vault.decrypted_secrets where name = 'notion_sync_secret' limit 1)
    ),
    body    := '{"action":"sync"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);
