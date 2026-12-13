-- Run this once in the Supabase SQL editor, AFTER assignment_library_components.sql.
-- Safe to re-run.
--
-- Status: whether a library item is ready to share with clients.
--   'concept'       -> an idea / first draft (new items start here)
--   'not_complete'  -> being written, not ready yet
--   'complete'      -> ready to share with clients
-- Set in the editor's Status field, or with the Status buttons while auditing.
-- Items that existed before this column start as 'not_complete'.
--
-- Type: the separate Category field is retired. `category` now only holds the
-- Type: 'Assignment', 'Article' or 'Extra Credit'. Anything else becomes
-- 'Assignment'; Extra Credit and Article rows keep their type.

alter table public.assignment_library
  add column if not exists status text not null default 'not_complete';

alter table public.assignment_library
  alter column status set default 'concept';

alter table public.assignment_library
  drop constraint if exists assignment_library_status_check;
alter table public.assignment_library
  add constraint assignment_library_status_check
  check (status in ('concept', 'not_complete', 'complete'));

update public.assignment_library set category = 'Extra Credit'
  where category ~* '^extra[\s-]*credits?$' and category <> 'Extra Credit';
update public.assignment_library set category = 'Article'
  where category ~* '^articles?$' and category <> 'Article';
update public.assignment_library set category = 'Assignment'
  where category is null
     or category !~* '^(articles?|extra[\s-]*credits?)$';
