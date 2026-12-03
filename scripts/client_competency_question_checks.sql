-- Run this once in the Supabase SQL editor, AFTER client_portal_alpha.sql
-- (depends on public.is_coach(uuid), public.profiles and
-- public.education_questions). Safe to re-run.
--
-- Ticks on a competency's review questions, per client. The coach ticks a
-- question on the client's Education tab once the client has answered it on
-- a call. A competency turns light green (Achieved) when every assignment that
-- builds it is complete AND every one of its questions is ticked.
--
-- COACH writes; the client can read their own ticks. Delete the row to untick.

create table if not exists public.client_competency_question_checks (
  client_id    uuid not null references public.profiles(id) on delete cascade,
  question_id  uuid not null references public.education_questions(id) on delete cascade,
  checked_at   timestamptz not null default now(),
  primary key (client_id, question_id)
);

alter table public.client_competency_question_checks enable row level security;

drop policy if exists "client reads own question checks" on public.client_competency_question_checks;
create policy "client reads own question checks" on public.client_competency_question_checks for select
  using (client_id = auth.uid());

drop policy if exists "coach reads and writes question checks" on public.client_competency_question_checks;
create policy "coach reads and writes question checks" on public.client_competency_question_checks for all
  using (public.is_coach(auth.uid()))
  with check (public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_competency_question_checks to authenticated;
