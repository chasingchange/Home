-- Run this once in the Supabase SQL editor (Project → SQL Editor → New query).
-- Turns on Supabase Realtime for the tables that are edited in one place and
-- shown live in another:
--   client_tasks / client_cores / client_dashboard — the coach's quick-edit
--     popup → an open client portal (client-portal/portal.js →
--     subscribePortalRealtime).
--   client_assignments — assignment library edits auto-save onto every
--     client's open copy, and the portal redraws it without a reload.
--   assignment_library — other open library tabs / devices pick up saves.
-- Realtime still respects each table's RLS policies.

do $$
declare t text;
begin
  foreach t in array array['client_tasks','client_cores','client_dashboard','client_assignments','assignment_library'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
