-- Run this once in the Supabase SQL editor, AFTER assignment_library.sql.
-- Safe to re-run.
--
-- Components: each core is split into components, e.g. Body -> Fitness,
-- Nutrition, Review. The Assignment Library shows a Component column, a
-- filter and a picker in the editor. '' = no component yet.
--
-- Required: whether a library item is required or optional.
--   null  -> the default: assignments are Required, Extra Credit and
--            Articles are Optional.
--   true  -> Required (e.g. a required Article; it also joins the client's
--            assignment track as expected).
--   false -> Optional.
-- Setting an assignment to Optional in the editor also makes it Extra Credit
-- (EC code), as before.

alter table public.assignment_library
  add column if not exists component text not null default '';

alter table public.assignment_library
  add column if not exists required boolean;

create index if not exists assignment_library_component_idx
  on public.assignment_library (core_key, component);
