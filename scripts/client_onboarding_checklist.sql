-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (needs public.is_coach(uuid)). Safe to re-run.
--
-- The coach's onboarding checklist for each client (was the "Onboarding"
-- page under each client in the Notion CRM: Pre/Post Onboarding plus the
-- Body Onboarding card). Shown on the client's Client Info tab, in the
-- Onboarding card (client-portal/portal.js, ONB_CHECKLIST_DEFAULT).
--
-- The checklist itself is a template the coach edits from the Forms tab
-- ("Onboarding checklist"), stored in public.form_settings under the key
-- 'onboarding_checklist' as { items:[{ id, type, label, url, core }] }.
--
-- A client gets a copy of the template the first time the coach ticks one
-- of their tasks, kept here with what's been done. Editing the template
-- after that changes the checklist for clients who haven't started theirs
-- (new clients), not for ones already under way.
--
-- Coach only: clients can't read or change it.

create table if not exists public.client_onboarding_checklist (
  client_id  uuid primary key references public.profiles(id) on delete cascade,
  items      jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

alter table public.client_onboarding_checklist enable row level security;

drop policy if exists "coach can do everything" on public.client_onboarding_checklist;
create policy "coach can do everything" on public.client_onboarding_checklist for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_onboarding_checklist to authenticated;
