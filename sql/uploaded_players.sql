-- Players a coach is assigned to call, added through the Upload page.
-- Run in the Supabase SQL editor (or via scripts/apply_sql.py). Idempotent.
--
-- A player can go through more than once: one row per ROUND. A round is
-- "open" while archived_at is null (it shows on the coach's page); when
-- someone who was already called is uploaded again, the old round is closed
-- (archived_at set, call date kept) and a fresh one starts. Closed rounds
-- are what the Archive page shows as "past". At most one open round per
-- player, enforced by the partial unique index below.
--
-- The sheet someone uploads only carries the ARMS ID and a name; everything
-- else (rank, phone, grad year, what's missing) is read live from `arms`,
-- which the ARMS ingest refreshes every 6 hours. arms_id is unique, so a
-- player belongs to one coach at a time: uploading them again with a
-- different coach moves them.
--
-- Notes and the "texted" flag are NOT stored here: they stay in
-- player_notes / player_texted, keyed by lower(trim(first || ' ' || last)),
-- so anything already written about a recruit carries over.
--
-- Same "everyone edits everything" model as the other tables: any logged-in
-- coach can read, add, update and remove rows.

create table if not exists public.uploaded_players (
  id uuid primary key default gen_random_uuid(),
  arms_id text not null,
  first_name text not null,
  last_name text not null,
  assigned_coach text not null check (assigned_coach in ('ty', 'allie', 'kiz', 'mg', 'mw')),
  called boolean not null default false,
  called_at timestamptz,
  uploaded_by text,
  uploaded_at timestamptz not null default now(),
  archived_at timestamptz
);

-- Migration for the first version of this table (one row per player).
alter table public.uploaded_players add column if not exists archived_at timestamptz;
alter table public.uploaded_players drop constraint if exists uploaded_players_arms_id_key;
create unique index if not exists uploaded_players_open_idx
  on public.uploaded_players (arms_id) where archived_at is null;

create index if not exists uploaded_players_coach_idx on public.uploaded_players (assigned_coach);

alter table public.uploaded_players enable row level security;

drop policy if exists uploaded_players_select on public.uploaded_players;
create policy uploaded_players_select on public.uploaded_players
  for select to authenticated using (true);

drop policy if exists uploaded_players_insert on public.uploaded_players;
create policy uploaded_players_insert on public.uploaded_players
  for insert to authenticated with check (true);

drop policy if exists uploaded_players_update on public.uploaded_players;
create policy uploaded_players_update on public.uploaded_players
  for update to authenticated using (true) with check (true);

drop policy if exists uploaded_players_delete on public.uploaded_players;
create policy uploaded_players_delete on public.uploaded_players
  for delete to authenticated using (true);

notify pgrst, 'reload schema';
