-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- A client's body composition scans (InBody, BodySpec, other DEXA): one row
-- per client. Written by the Body Scan Reader (/body-scan-reader/) when a
-- signed-in client adds a scan (a coach saves for a client with the picker
-- or /body-scan-reader/?client=<id>), and from the client's Body page.
-- Read by the Body page, which draws it under Review
-- (client-portal/body/index.html).
--
-- data: { v:1, unit:'lb'|'kg', sex:'male'|'female'|'',
--         scans:[{ id, date:'YYYY-MM-DD', device, source, addedAt,
--                  metrics:{ weight, bodyFatPct, fatMass, leanMass, … },
--                  regions:{ rightArm:{ lean, fat, fatPct, bmc, total }, … } }] }
--   Masses are always kilograms; unit is only how they're shown.
--   The report file itself isn't stored, only the numbers read from it.
-- scans: number of scans in data, for a quick look without opening the JSON.

create table if not exists public.client_body_scans (
  client_id   uuid primary key references public.profiles(id) on delete cascade,
  data        jsonb not null default '{}',
  scans       integer not null default 0,
  source      text not null default 'Body Scan Reader',
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

drop trigger if exists client_body_scans_set_updated_at on public.client_body_scans;
create trigger client_body_scans_set_updated_at
  before update on public.client_body_scans
  for each row execute procedure public.set_updated_at();

alter table public.client_body_scans enable row level security;

drop policy if exists "own or coach can read body scans" on public.client_body_scans;
create policy "own or coach can read body scans" on public.client_body_scans for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write body scans" on public.client_body_scans;
create policy "own or coach can write body scans" on public.client_body_scans for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_body_scans to authenticated;
