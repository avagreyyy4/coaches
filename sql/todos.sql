-- Manual to-dos shown in a coach's "To do" panel (MW's page for now).
-- Run via scripts/apply_sql.py. Idempotent.
--
-- Anyone logged in can add, tick off, edit the note on, and remove a to-do,
-- same "everyone edits everything" model as the other tables. `coach` says
-- whose page the to-do appears on, so other coaches can get one later.

create table if not exists public.todos (
  id uuid primary key default gen_random_uuid(),
  coach text not null check (coach in ('ty', 'allie', 'kiz', 'mg', 'mw')),
  title text not null,
  note text not null default '',
  done boolean not null default false,
  done_at timestamptz,
  created_by text,
  created_at timestamptz not null default now()
);

create index if not exists todos_coach_idx on public.todos (coach);

alter table public.todos enable row level security;

drop policy if exists todos_select on public.todos;
create policy todos_select on public.todos
  for select to authenticated using (true);

drop policy if exists todos_insert on public.todos;
create policy todos_insert on public.todos
  for insert to authenticated with check (true);

drop policy if exists todos_update on public.todos;
create policy todos_update on public.todos
  for update to authenticated using (true) with check (true);

drop policy if exists todos_delete on public.todos;
create policy todos_delete on public.todos
  for delete to authenticated using (true);

notify pgrst, 'reload schema';
