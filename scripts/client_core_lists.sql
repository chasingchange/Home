-- Run this once in the Supabase SQL editor, AFTER client_portal_profile.sql
-- (depends on public.is_coach(uuid)) and notion_client_import.sql
-- (depends on public.set_updated_at()). Safe to re-run.
--
-- Backs the editable lists on the core pages (client-portal/core-lists.js):
--   Body → Grocery List                 list_key 'grocery'
--   Life → Relationships                'circle' (Circle of Influence), 'companion' (Companion Chart)
--   Life → Environment                  'homes'  (Home Sweet Home)
--   Life → Experiences                  'peace'  (Prospecting Peace)
--   Mind → Fear List / Skills           'fears', 'skills'
-- One row per item; the fields live in data (keys per list are listed in
-- core-lists.js). Both the client and the coach can add, edit and delete.
-- Rows imported from the client's Notion dashboard keep their Notion page
-- id so a re-import updates them instead of adding copies
-- (supabase/functions/notion-client-import, action "lists").

create table if not exists public.client_list_items (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.profiles(id) on delete cascade,
  list_key        text not null check (list_key in ('grocery','circle','companion','homes','peace','fears','skills')),
  data            jsonb not null default '{}',
  position        double precision not null default 0,
  notion_page_id  text,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (client_id, list_key, notion_page_id)
);

create index if not exists client_list_items_client_idx
  on public.client_list_items (client_id, list_key, position);

drop trigger if exists client_list_items_set_updated_at on public.client_list_items;
create trigger client_list_items_set_updated_at
  before update on public.client_list_items
  for each row execute procedure public.set_updated_at();

alter table public.client_list_items enable row level security;

drop policy if exists "own or coach can read list items" on public.client_list_items;
create policy "own or coach can read list items" on public.client_list_items for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write list items" on public.client_list_items;
create policy "own or coach can write list items" on public.client_list_items for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_list_items to authenticated;

-- Per-list settings, e.g. the names of the Companion Chart criteria
-- ({ "labels": { "c1": "Faith", … } }) or Home Sweet Home requirements.
create table if not exists public.client_list_settings (
  client_id   uuid not null references public.profiles(id) on delete cascade,
  list_key    text not null,
  config      jsonb not null default '{}',
  updated_at  timestamptz not null default now(),
  primary key (client_id, list_key)
);

drop trigger if exists client_list_settings_set_updated_at on public.client_list_settings;
create trigger client_list_settings_set_updated_at
  before update on public.client_list_settings
  for each row execute procedure public.set_updated_at();

alter table public.client_list_settings enable row level security;

drop policy if exists "own or coach can read list settings" on public.client_list_settings;
create policy "own or coach can read list settings" on public.client_list_settings for select
  using (client_id = auth.uid() or public.is_coach(auth.uid()));

drop policy if exists "own or coach can write list settings" on public.client_list_settings;
create policy "own or coach can write list settings" on public.client_list_settings for all
  using (client_id = auth.uid() or public.is_coach(auth.uid()))
  with check (client_id = auth.uid() or public.is_coach(auth.uid()));

grant select, insert, update, delete on public.client_list_settings to authenticated;
