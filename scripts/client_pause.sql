-- Run this once in the Supabase SQL editor, AFTER client_status.sql and
-- client_program_dates.sql. Safe to re-run.
--
-- Pausing a client stops their program clock. They don't lose any weeks:
--
--   • Set to Paused → client_status.paused_at = today (left alone if it's
--     already set, so a pause can be back-dated by writing paused_at).
--   • While paused, the portal and check-in notes freeze the week count at
--     the week they paused in.
--   • Moved off Paused → the pause is added to client_status.pauses as
--     {from, to}, and client_dashboard.offboard_date moves later by the
--     length of the pause, so the program keeps the weeks it had.
--
-- The portal counts weeks as days since onboarding minus the paused days in
-- between (client-portal/portal.js programTimeline). Pauses from before a
-- renewal's new onboarding date fall outside it and don't count.

alter table public.client_status
  add column if not exists paused_at date,
  add column if not exists pauses    jsonb not null default '[]'::jsonb;

create or replace function public.client_status_pause_clock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  was_paused boolean := tg_op = 'UPDATE' and old.status = 'Paused';
  len int;
begin
  if new.status = 'Paused' then
    if not was_paused or new.paused_at is null then
      new.paused_at := coalesce(new.paused_at, current_date);
    end if;
  elsif was_paused then
    if old.paused_at is not null then
      len := current_date - old.paused_at;
      if len > 0 then
        new.pauses := coalesce(old.pauses, '[]'::jsonb)
          || jsonb_build_array(jsonb_build_object('from', old.paused_at, 'to', current_date));
        update public.client_dashboard
           set offboard_date = offboard_date + len
         where client_id = new.client_id and offboard_date is not null;
      end if;
    end if;
    new.paused_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists client_status_pause_clock on public.client_status;
create trigger client_status_pause_clock
  before insert or update on public.client_status
  for each row execute function public.client_status_pause_clock();

-- Clients already Paused before this script ran start their pause today.
-- Back-date one with:  update public.client_status set paused_at = '2026-10-01' where client_id = '…';
update public.client_status set paused_at = current_date
 where status = 'Paused' and paused_at is null;
