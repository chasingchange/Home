-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql.
-- Safe to re-run.
--
-- Stops clients making themselves a coach. The "Users can update their own
-- profile" policy (client_portal_profile.sql) covers the whole row, and
-- public.is_coach() trusts profiles.role, so without this a signed-in client
-- could set their own role to 'coach' and read every client's data.
--
-- Row level security can't limit single columns, so a trigger does it: from
-- the browser, only someone who is already a coach can change a role or
-- create a coach row. The SQL editor, the Edge Functions (service role) and
-- the new-user trigger are unaffected.

create or replace function public.lock_profile_role()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Signed-in browsers arrive as authenticated (or anon); anything else is
  -- the SQL editor, the service role or a security definer function.
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if public.is_coach(auth.uid()) then return new; end if;

  if tg_op = 'INSERT' then
    if new.role = 'coach' then
      raise exception 'Only a coach can set a role.' using errcode = '42501';
    end if;
  elsif new.role is distinct from old.role then
    raise exception 'Only a coach can change a role.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists lock_profile_role on public.profiles;
create trigger lock_profile_role
  before insert or update on public.profiles
  for each row execute function public.lock_profile_role();

-- Check: everyone who is a coach right now. Only you should be listed. To
-- turn someone back into a client:
--   update public.profiles set role = 'client' where email = 'their@email';
select id, email, full_name, role from public.profiles where role = 'coach';
