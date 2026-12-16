-- Run this once in the Supabase SQL editor, AFTER assignment_library.sql.
-- Safe to re-run.
--
-- Article links: "+ Link article" in the Assignment Library puts
-- [Title](article:<library id>) in an assignment. When a client clicks it,
-- the portal opens that article the way it reads in their To Do's.
--
-- Clients can't read assignment_library (coach only), so this function hands
-- a signed-in user ONE live Article by id, and nothing else: not assignments,
-- not archived rows, not the Notion fields.

create or replace function public.library_article(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(l) - array['notion_page_id','notion_url','notion_synced_at','source','tags']
  from public.assignment_library l
  where auth.uid() is not null
    and l.id = p_id
    and l.archived_at is null
    and l.category ~* '^\s*articles?\s*$';
$$;

revoke all on function public.library_article(uuid) from public, anon;
grant execute on function public.library_article(uuid) to authenticated;
