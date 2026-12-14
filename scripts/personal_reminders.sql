-- Reminders (/reminders): Ty's own to-dos, reminders and time blocks.
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- Nothing here touches coaching: clients never see these rows. Each row
-- belongs to the signed-in user who made it (owner_id) and row level
-- security keeps everyone else out.
--
--   kind 'todo'     → no time; due_date is optional.
--   kind 'reminder' → starts_at only; goes on Google Calendar as a short
--                     event with a pop-up alert at that time.
--   kind 'block'    → starts_at + ends_at; goes on Google Calendar as a
--                     time block.
--   repeat          → '' | 'daily' | 'weekdays' | 'weekly' | 'monthly'.
--                     Ticking off a repeating item moves it to its next date.
--   gcal_event_id   → the Google Calendar event this item made, so moving,
--                     ticking off or deleting the item updates the calendar.
--
-- Google Calendar uses the same connection as the client portal
-- (google-calendar-token Edge Function + client_google_tokens), keyed by
-- your own profile id, so nothing new needs deploying.

create table if not exists public.personal_reminders (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title          text not null default '',
  notes          text not null default '',
  list           text not null default 'Personal',
  kind           text not null default 'todo',
  due_date       date,
  starts_at      timestamptz,
  ends_at        timestamptz,
  repeat         text not null default '',
  flagged        boolean not null default false,
  done           boolean not null default false,
  done_at        timestamptz,
  position       double precision not null default 0,
  gcal_event_id  text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

alter table public.personal_reminders drop constraint if exists personal_reminders_kind_check;
alter table public.personal_reminders add constraint personal_reminders_kind_check
  check (kind in ('todo','reminder','block'));
alter table public.personal_reminders drop constraint if exists personal_reminders_repeat_check;
alter table public.personal_reminders add constraint personal_reminders_repeat_check
  check (repeat in ('','daily','weekdays','weekly','monthly'));

create index if not exists personal_reminders_owner_idx on public.personal_reminders (owner_id, done, starts_at);

alter table public.personal_reminders enable row level security;

drop policy if exists "owner reads own reminders"   on public.personal_reminders;
drop policy if exists "owner adds own reminders"    on public.personal_reminders;
drop policy if exists "owner edits own reminders"   on public.personal_reminders;
drop policy if exists "owner deletes own reminders" on public.personal_reminders;

create policy "owner reads own reminders" on public.personal_reminders
  for select using (owner_id = auth.uid());
create policy "owner adds own reminders" on public.personal_reminders
  for insert with check (owner_id = auth.uid());
create policy "owner edits own reminders" on public.personal_reminders
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "owner deletes own reminders" on public.personal_reminders
  for delete using (owner_id = auth.uid());

grant select, insert, update, delete on public.personal_reminders to authenticated;
