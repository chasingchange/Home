-- Run this once in the Supabase SQL editor, AFTER client_crm.sql and
-- client_portal_profile.sql (depends on public.client_crm and
-- public.is_coach(uuid)). Safe to re-run.
--
-- The client's Profile tab (was the coach-only Info tab) and the profile card
-- on their Body page. Adds the personal fields the onboarding form now asks
-- for (birthday, height, current weight) and the emergency contact to
-- public.client_crm, plus two functions so a client can read and edit THEIR
-- OWN profile fields without being able to read the rest of client_crm
-- (renewal, testimonial, case study and Notion links stay coach only).
--
--   get_client_profile(target)        → jsonb of the profile fields
--   save_client_profile(target, patch) → saves the keys present in patch,
--                                        returns the same jsonb
--
-- target = null means "me". A coach can pass any client's id.

alter table public.client_crm add column if not exists birthday          date;
alter table public.client_crm add column if not exists height_in         numeric;   -- total inches
alter table public.client_crm add column if not exists current_weight    numeric;   -- lbs; `weight` stays the start weight
alter table public.client_crm add column if not exists emergency_contact text not null default '';

create or replace function public.get_client_profile(target uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me  uuid := auth.uid();
  uid uuid := coalesce(target, auth.uid());
  out jsonb;
begin
  if me is null or (uid <> me and not public.is_coach(me)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'client_id',         p.id,
    'full_name',         coalesce(p.full_name, ''),
    'login_email',       coalesce(p.email, ''),
    'email',             coalesce(c.email, ''),
    'address',           coalesce(c.address, ''),
    'time_zone',         coalesce(c.time_zone, ''),
    'birthday',          c.birthday,
    'height_in',         c.height_in,
    'weight',            c.weight,
    'current_weight',    c.current_weight,
    'goal_weight',       c.goal_weight,
    'emergency_contact', coalesce(c.emergency_contact, ''),
    'updated_at',        c.updated_at
  )
  into out
  from public.profiles p
  left join public.client_crm c on c.client_id = p.id
  where p.id = uid;
  return out;
end;
$$;

create or replace function public.save_client_profile(target uuid, patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me       uuid := auth.uid();
  uid      uuid := coalesce(target, auth.uid());
  coach    boolean := public.is_coach(auth.uid());
  crm_keys text[] := array['email','address','time_zone','birthday','height_in','weight','current_weight','goal_weight','emergency_contact'];
  touched  text[];
begin
  if me is null or (uid <> me and not coach) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if patch is null or jsonb_typeof(patch) <> 'object' then
    raise exception 'patch must be an object';
  end if;

  if patch ? 'full_name' and length(trim(coalesce(patch->>'full_name', ''))) > 0 then
    update public.profiles set full_name = left(trim(patch->>'full_name'), 200) where id = uid;
  end if;

  select coalesce(array_agg(k), '{}') into touched
  from jsonb_object_keys(patch) k
  where k = any(crm_keys);
  if array_length(touched, 1) is null then
    return public.get_client_profile(uid);
  end if;

  insert into public.client_crm (client_id) values (uid) on conflict (client_id) do nothing;

  update public.client_crm c set
    email             = case when patch ? 'email'             then left(trim(coalesce(patch->>'email', '')), 320)             else c.email end,
    address           = case when patch ? 'address'           then left(trim(coalesce(patch->>'address', '')), 500)           else c.address end,
    time_zone         = case when patch ? 'time_zone'         then left(trim(coalesce(patch->>'time_zone', '')), 120)         else c.time_zone end,
    emergency_contact = case when patch ? 'emergency_contact' then left(trim(coalesce(patch->>'emergency_contact', '')), 1000) else c.emergency_contact end,
    birthday          = case when patch ? 'birthday'          then nullif(patch->>'birthday', '')::date                       else c.birthday end,
    height_in         = case when patch ? 'height_in'         then nullif(patch->>'height_in', '')::numeric                   else c.height_in end,
    current_weight    = case when patch ? 'current_weight'    then nullif(patch->>'current_weight', '')::numeric              else c.current_weight end,
    goal_weight       = case when patch ? 'goal_weight'       then nullif(patch->>'goal_weight', '')::numeric                 else c.goal_weight end,
    -- The start weight is the coach's; a client can only fill it in while it's blank.
    weight            = case when patch ? 'weight' and (coach or c.weight is null)
                             then nullif(patch->>'weight', '')::numeric else c.weight end,
    edited_fields     = array(select distinct unnest(c.edited_fields || touched)),
    updated_at        = now()
  where c.client_id = uid;

  return public.get_client_profile(uid);
end;
$$;

revoke all on function public.get_client_profile(uuid) from public;
revoke all on function public.save_client_profile(uuid, jsonb) from public;
grant execute on function public.get_client_profile(uuid) to authenticated;
grant execute on function public.save_client_profile(uuid, jsonb) to authenticated;
