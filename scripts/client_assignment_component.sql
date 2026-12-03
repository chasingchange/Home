-- Component on clients' copies of library assignments. Safe to re-run.
--
-- Clients can't read public.assignment_library, so the component
-- (Fitness, Nutrition, Performance…) is copied onto their own
-- client_assignments row for their homework cards ("Body · Nutrition").
--
--   - A new copy (or one relinked to another master) takes the master's
--     component, whichever page or import created it.
--   - Changing a master's component updates every client's copy.
--   - Existing copies are filled in once below.
--
-- Needs scripts/assignment_library_components.sql (the library's component
-- column) to have been run first.

alter table public.client_assignments add column if not exists component text not null default '';

create or replace function public.client_assignment_take_component()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.library_id is null then
    return new;
  end if;
  if tg_op = 'INSERT' or new.library_id is distinct from old.library_id then
    select coalesce(l.component, '') into new.component
      from public.assignment_library l where l.id = new.library_id;
    new.component := coalesce(new.component, '');
  end if;
  return new;
end $$;

drop trigger if exists client_assignments_take_component on public.client_assignments;
create trigger client_assignments_take_component
  before insert or update of library_id on public.client_assignments
  for each row execute function public.client_assignment_take_component();

create or replace function public.assignment_library_push_component()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.client_assignments
     set component = coalesce(new.component, '')
   where library_id = new.id and component is distinct from coalesce(new.component, '');
  return new;
end $$;

drop trigger if exists assignment_library_push_component on public.assignment_library;
create trigger assignment_library_push_component
  after update of component on public.assignment_library
  for each row when (old.component is distinct from new.component)
  execute function public.assignment_library_push_component();

-- One-time fill for copies made before this ran.
update public.client_assignments a
   set component = coalesce(l.component, '')
  from public.assignment_library l
 where a.library_id = l.id and a.component is distinct from coalesce(l.component, '');
