-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- A client's lifting history from the Strong app: one row per client.
-- Written by the Strong Analysis Tool (/strong-analysis/) when a signed-in
-- client uploads their Strong CSV export (a coach saves for a client by
-- opening /strong-analysis/?client=<id>, or from the client's Body page).
-- Read by the Body page, which charts it under Fitness → Strong
-- (client-portal/body/index.html).
--
-- data: the uploaded sets, rolled up to one session per exercise per day
--   { v:1, updated:'<iso>', files:[{ name, at, sets }],
--     sessions:{ "<Exercise>": [{ d:'YYYY-MM-DD', w:'<workout name>', s:<sets>, r:<reps>,
--                                 v:<volume lb>, mw:<heaviest set lb>, br:<reps at heaviest>,
--                                 e:<estimated 1RM lb> }] } }
--   Weights are always pounds (kg files are converted on upload).
-- sets: total sets in data, for a quick look without opening the JSON.

create table if not exists public.client_strong_logs (
  client_id   uuid primary key references public.profiles(id) on delete cascade,
  data        jsonb not null default '{}',
  sets        integer not null default 0,
  source      text not null default 'Strong Analysis Tool',
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

drop trigger if exists client_strong_logs_set_updated_at on public.client_strong_logs;
create trigger client_strong_logs_set_updated_at
  before update on public.client_strong_logs
  for each row execute procedure public.set_updated_at();

alter table public.client_strong_logs enable row level security;

drop policy if exists "own or coach can read strong logs" on public.client_strong_logs;
create policy "own or coach can read strong logs" on public.client_strong_logs for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write strong logs" on public.client_strong_logs;
create policy "own or coach can write strong logs" on public.client_strong_logs for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_strong_logs to authenticated;
