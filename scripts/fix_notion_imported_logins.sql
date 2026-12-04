-- One-off fix for clients added to the portal by "Import from Notion"
-- before the notion-client-import function was changed to create their
-- logins as confirmed.
--
-- Those accounts were created unconfirmed and with no password. Supabase
-- treats that as a signup that was never finished, so when the client asked
-- for a sign-in link the portal said "No account found for that email" (or
-- Supabase sent a "Confirm your signup" email instead), and they never got
-- to the "Set your password" step.
--
-- This confirms the address on every Notion-linked client account that has
-- never been confirmed and where the client never set a password
-- (profiles.has_password is not true). Some of these accounts still hold a
-- password the client never chose (Supabase fills in a random one when a
-- sign-in link is requested for an unconfirmed address); it is cleared, so
-- the only way in is through the client's own inbox. They are still asked
-- to set a password the first time they sign in, and any invite email
-- already sent still works.
--
-- Run once in the Supabase SQL editor (Project → SQL Editor → New query),
-- after deploying the updated function:
--   supabase functions deploy notion-client-import
-- Safe to re-run.

-- 1. Who will be fixed (look before you change anything).
select u.email, u.created_at, u.invited_at, u.last_sign_in_at
from auth.users u
join public.client_dashboard d on d.client_id = u.id
join public.profiles p on p.id = u.id
where d.notion_page_id is not null
  and u.email_confirmed_at is null
  and p.has_password is not true
  and coalesce(p.role, '') <> 'coach'
order by u.created_at desc;

-- 2. Confirm them.
update auth.users u
set email_confirmed_at = now(),
    encrypted_password = ''
from public.client_dashboard d, public.profiles p
where d.client_id = u.id
  and p.id = u.id
  and d.notion_page_id is not null
  and u.email_confirmed_at is null
  and p.has_password is not true
  and coalesce(p.role, '') <> 'coach';
