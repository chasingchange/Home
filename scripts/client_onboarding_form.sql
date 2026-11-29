-- Run this once in the Supabase SQL editor, AFTER client_program_forms.sql
-- and client_status.sql. Safe to re-run.
--
-- The onboarding form (was the Notion "Chasing Change Audit" form, the
-- Onboarding Audit database): a new client fills it in right after they
-- sign in and set their password for the first time, and can't see the
-- rest of the portal until it's sent (client-portal/portal.js,
-- ONBOARDING_FORM / the onboarding gate).
--
-- Answers live in public.client_program_forms with form_key 'onboarding'
-- and program_start NULL — onboarding happens once per client, so a client
-- who renews doesn't get asked again. The coach edits the questions in the
-- portal's form editor (stored in public.form_settings, key 'pf_onboarding').
--
-- source says where a finished onboarding came from:
--   portal    the client filled it in here
--   notion    copied from their Notion Onboarding Audit ("Import from Notion")
--   existing  a client who was already onboarded before this form existed,
--             or one the coach marked as already onboarded — answers may be
--             empty. Import from Notion fills them in later.
--
-- A client counts as onboarded once their row is 'submitted' or 'reviewed'.

-- ─── Allow 'onboarding' as a form ───────────────────────────────────────
alter table public.client_program_forms
  drop constraint if exists client_program_forms_form_key_check;
alter table public.client_program_forms
  add constraint client_program_forms_form_key_check
  check (form_key in ('onboarding','midpoint','renewal','offboarding'));

alter table public.client_program_forms
  add column if not exists source text not null default 'portal';

alter table public.client_program_forms
  drop constraint if exists client_program_forms_source_check;
alter table public.client_program_forms
  add constraint client_program_forms_source_check
  check (source in ('portal','notion','existing'));

-- One onboarding per client.
create unique index if not exists client_program_forms_one_onboarding
  on public.client_program_forms (client_id) where form_key = 'onboarding';

-- ─── Existing clients don't have to do it again ────────────────────────────
-- Every client already in the portal whose status isn't "Onboarding" is
-- marked as onboarded (source 'existing', no answers). New clients — and
-- anyone still at "Onboarding" — get the form. To put a specific client
-- through it anyway, use "Ask them to fill it in" on their Client Info tab.
insert into public.client_program_forms (client_id, form_key, program_start, answers, status, source, submitted_at)
select p.id, 'onboarding', null, '{}'::jsonb, 'reviewed', 'existing', now()
from public.profiles p
left join public.client_status s on s.client_id = p.id
where coalesce(p.role, 'client') <> 'coach'
  and coalesce(s.status, '') not in ('', 'Onboarding')
on conflict do nothing;
