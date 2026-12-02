-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- and client_pre_call_submissions.sql (depends on public.is_coach(uuid)).
--
-- Pre-call form gate for coaching calls (chasingchange.co/join).
--
-- Each client's Google Meet link is stored here instead of in the calendar
-- invite. The invite points at chasingchange.co/join; that page signs the
-- client in and calls public.my_call_gate(), which hands back the Meet link
-- ONLY once the client has sent a pre-call form recently. Until then the
-- page sends them to the form.
--
-- COACH ONLY table. Clients have no select policy, so a client's session
-- can't read the link through the API; the one way to it is my_call_gate().
--
-- "Recently" = within the last CALL_GATE_DAYS days (6). Weekly calls stay
-- in step: a form sent for last week's call is 7 days old by the next one,
-- so it no longer counts, while one sent the night before (even in a new
-- calendar week) does.

create table if not exists public.client_call_links (
  client_id   uuid primary key references public.profiles(id) on delete cascade,
  meet_url    text not null default '',
  updated_at  timestamptz not null default now()
);

alter table public.client_call_links enable row level security;

drop policy if exists "coach reads and writes call links" on public.client_call_links;
create policy "coach reads and writes call links" on public.client_call_links for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_call_links to authenticated;

-- Returns, for the signed-in client:
--   { form_done: bool, last_form_at: timestamptz|null, has_link: bool,
--     meet_url: text|null  -- only when form_done and has_link }
create or replace function public.my_call_gate()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid       uuid := auth.uid();
  gate_days constant int := 6;  -- CALL_GATE_DAYS
  last_at   timestamptz;
  url       text;
  done      boolean;
begin
  if uid is null then
    raise exception 'not signed in';
  end if;

  select max(submitted_at) into last_at
    from public.client_pre_call_submissions
   where client_id = uid;

  select nullif(trim(meet_url), '') into url
    from public.client_call_links
   where client_id = uid;

  done := last_at is not null and last_at > now() - make_interval(days => gate_days);

  return jsonb_build_object(
    'form_done',    done,
    'last_form_at', last_at,
    'has_link',     url is not null,
    'meet_url',     case when done then url else null end
  );
end;
$$;

revoke all on function public.my_call_gate() from public;
grant execute on function public.my_call_gate() to authenticated;
