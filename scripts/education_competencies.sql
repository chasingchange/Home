-- Run this once in the Supabase SQL editor, AFTER client_portal_alpha.sql and
-- assignment_library.sql (depends on public.is_coach(uuid),
-- public.set_updated_at() and public.assignment_library). Safe to re-run:
-- the starter competencies are only added if no competency has that title yet,
-- so re-running never undoes the coach's edits.
--
-- Competencies (the Education tab). Like TEKS for students: each competency is
-- a skill a client can show, and it is earned through master assignments from
-- the Assignment Library. One shared list for every client, so whatever the
-- coach adds, edits, moves or deletes shows up on every client's portal at once.
--
--   - public.education_competencies -> the competencies. library_ids are the
--     master assignments that build each one.
--   - The timeline comes from those assignments' weeks: linked to B.9, B.10
--     and B.11 -> "Weeks 9–11", ranked by the week of the last assignment.
--     Change an assignment's week in the library and the timeline follows.
--   - public.competency_assignments() lets clients see the title / week of the
--     linked assignments (they can't read the library itself).
--
-- Review questions (public.education_questions) stay as they are; questions
-- whose `competency` text matches a competency's title show under it.

create table if not exists public.education_competencies (
  id           uuid primary key default gen_random_uuid(),
  core_key     text not null default 'body',     -- body | mind | art | soul | career | life
  title        text not null,                    -- e.g. "Gym set up"
  description  text not null default '',         -- what the client can do once they have it
  library_ids  uuid[] not null default '{}',     -- master assignments that build it
  position     int not null default 0,           -- tiebreak when timelines match / no weeks yet
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists education_competencies_core_idx
  on public.education_competencies (core_key, position);

drop trigger if exists education_competencies_set_updated_at on public.education_competencies;
create trigger education_competencies_set_updated_at
  before update on public.education_competencies
  for each row execute procedure public.set_updated_at();

-- Any signed-in user reads; only the coach writes.
alter table public.education_competencies enable row level security;

drop policy if exists "signed in can read competencies" on public.education_competencies;
create policy "signed in can read competencies" on public.education_competencies for select
  using (auth.uid() is not null);

drop policy if exists "coach can write competencies" on public.education_competencies;
create policy "coach can write competencies" on public.education_competencies for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select, insert, update, delete on public.education_competencies to authenticated;

-- The master assignments linked to any competency: just enough for clients to
-- see each one's title and week. Clients can't read assignment_library
-- directly, so this runs as the owner and returns only linked, live rows.
create or replace function public.competency_assignments()
returns table (id uuid, title text, core_key text, category text, week int)
language sql stable security definer set search_path = public as $$
  select l.id, l.title, l.core_key, l.category, l.week
  from public.assignment_library l
  where auth.uid() is not null
    and l.archived_at is null
    and l.id in (select unnest(c.library_ids) from public.education_competencies c);
$$;

revoke all on function public.competency_assignments() from public;
grant execute on function public.competency_assignments() to authenticated;

-- ─── Starter competencies ────────────────────────────────────────────────
-- Linked to library assignments by title. If a title in your library differs,
-- fix the link in Competencies (coach view) — no need to edit this file.
do $$
declare
  s record;
  ids uuid[];
  pos int := 0;
begin
  for s in
    select * from (values
      ('Gym set up',                     'You have a gym (or home setup) that fits your goals and schedule, and you know how to use it.',
         array['%ideal gym%']),
      ('Repeatable meal system',         'You can eat on plan week after week: a meal system you repeat, a protein anchor in every meal, and a plan for restaurants and travel.',
         array['%ideal meal%', '%meal plan%', '%protein anchor%', '%restaurant%', '%travel strategy%']),
      ('Build a routine',                'You can build your own training routine: pick a split, choose the exercises and know why each is there.',
         array['%split sculptor%', '%exercise education%']),
      ('Complete endurance challenges',  'You can train for and finish an endurance event.',
         array['%endurance race%'])
    ) as t(title, description, patterns)
  loop
    pos := pos + 1;
    if exists (select 1 from public.education_competencies c where lower(c.title) = lower(s.title)) then
      continue;
    end if;
    select coalesce(array_agg(l.id order by l.week nulls last, l.title), '{}')
      into ids
      from public.assignment_library l
     where l.archived_at is null
       and l.title ilike any (s.patterns);
    insert into public.education_competencies (core_key, title, description, library_ids, position)
    values ('body', s.title, s.description, ids, pos);
  end loop;
end $$;
