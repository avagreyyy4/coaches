-- Permanent archive of past recruit data. Reference copy: scripts/archive_old_data.py
-- creates this table itself, so you don't have to run this by hand.
--
-- One row per recruit per archived roster table (e.g. sep_players). Each row
-- freezes what the site knew about that recruit at archive time: who it was
-- assigned to, whether/when they were called, and the shared note and texted
-- flag (which live in player_notes / player_texted keyed by name).
--
-- Rows are never deleted by anything in this repo. The site can only read it
-- (select policy for authenticated coaches, no insert/update/delete policy);
-- only the archive script, using DATABASE_URL, writes to it.

create table if not exists public.old_data (
  id uuid primary key default gen_random_uuid(),
  source_table text not null,            -- roster table this came from, e.g. 'sep_players'
  player_key text not null,              -- lower(trim(full_name)), same key as player_notes
  full_name text not null,
  first_name text,
  last_name text,
  assigned_coach text,
  acs_rank text,
  grad_year text,
  mobile_phone text,
  queue_status text,                     -- pending / active / contacted when archived
  checked boolean,
  activated_at timestamptz,              -- when they landed on a coach's list
  contacted_at timestamptz,              -- when the nightly sweep marked them contacted
  note text,
  note_updated_by text,
  note_updated_at timestamptz,
  texted boolean,
  texted_updated_by text,
  texted_updated_at timestamptz,
  archived_at timestamptz not null default now(),
  unique (source_table, full_name, assigned_coach)
);

create index if not exists old_data_player_key_idx on public.old_data (player_key);

alter table public.old_data enable row level security;

drop policy if exists old_data_select on public.old_data;
create policy old_data_select on public.old_data
  for select to authenticated using (true);
