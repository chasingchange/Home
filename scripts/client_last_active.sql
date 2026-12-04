-- Run once in the Supabase SQL editor, AFTER client_portal_logins.sql.
-- Safe to re-run.
--
-- "Last active" for the coach roster. last_sign_in_at (auth.users) only
-- moves when a client signs in from scratch; the portal keeps people signed
-- in for weeks, so a client using it every day could still read "Last signed
-- in Nov 19". This adds:
--
--   profiles.last_active_at   stamped by the portal (shared-last-active.js)
--                             whenever the client opens or uses a portal
--                             page, at most every few minutes.
--   touch_last_active()       the function the portal calls to stamp it. It
--                             only ever touches the caller's own row.
--
-- and coach_client_logins() gains last_active_at: the latest of that stamp,
-- their last sign-in, and their sign-in session last being refreshed (the
-- browser refreshes it about hourly while the portal is open), so clients
-- show a sensible date even before the portal has stamped them.

alter table public.profiles add column if not exists last_active_at timestamptz;

create or replace function public.touch_last_active()
returns void
language sql
volatile
security definer
set search_path = public
as $$
  update public.profiles
  set last_active_at = now()
  where id = auth.uid()
    and (last_active_at is null or last_active_at < now() - interval '1 minute');
$$;

revoke all on function public.touch_last_active() from public, anon;
grant execute on function public.touch_last_active() to authenticated;

-- The return columns change, so the old definition has to go first.
drop function if exists public.coach_client_logins();

create function public.coach_client_logins()
returns table (
  client_id uuid,
  invited_at timestamptz,
  first_sign_in_at timestamptz,
  last_sign_in_at timestamptz,
  last_active_at timestamptz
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
    u.last_sign_in_at,
    nullif(greatest(
      coalesce(p.last_active_at, '-infinity'),
      coalesce(u.last_sign_in_at, '-infinity'),
      coalesce((select max(coalesce(s.updated_at, s.created_at))
                from auth.sessions s where s.user_id = u.id), '-infinity')
    ), '-infinity')
  from auth.users u
  join public.profiles p on p.id = u.id
  where public.is_coach(auth.uid())
    and coalesce(p.role, '') <> 'coach';
$$;

revoke all on function public.coach_client_logins() from public, anon;
grant execute on function public.coach_client_logins() to authenticated;
