-- Run once in the Supabase SQL editor, AFTER client_portal_profile.sql and
-- client_invites.sql. Safe to re-run.
--
-- The coach roster's "Portal" column: has each client been invited, have they
-- signed on for the first time, and when did they last sign in. Those dates
-- live in auth.users, which the browser can't read, so this coach-only
-- function hands over just those few dates.
--
--   invited_at        latest invite (the portal's own stamp, else Supabase's)
--   first_sign_in_at  when they first opened the portal (confirmed their email
--                     through the invite link, or first signed in)
--   last_sign_in_at   their most recent sign-in
--
-- Coaches only: anyone else gets no rows.

create or replace function public.coach_client_logins()
returns table (
  client_id uuid,
  invited_at timestamptz,
  first_sign_in_at timestamptz,
  last_sign_in_at timestamptz
)
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    u.id,
    coalesce(p.invited_at, u.invited_at),
    case when u.last_sign_in_at is null then null
         else least(coalesce(u.email_confirmed_at, u.last_sign_in_at), u.last_sign_in_at) end,
    u.last_sign_in_at
  from auth.users u
  join public.profiles p on p.id = u.id
  where public.is_coach(auth.uid())
    and coalesce(p.role, '') <> 'coach';
$$;

revoke all on function public.coach_client_logins() from public, anon;
grant execute on function public.coach_client_logins() to authenticated;
