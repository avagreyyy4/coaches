#!/usr/bin/env python3
# Run: python archive_old_data.py sep_players
#      python archive_old_data.py --current --refresh   (what the nightly job runs)
#
# Copies every recruit in a monthly roster table (plus their shared note and
# texted flag) into the permanent `old_data` table, so nothing is lost when
# the roster changes. Run it BEFORE importing the next month's CSV or
# otherwise changing the data.
#
# By default it never overwrites an existing archive row, so it's safe to
# re-run. If recruits were checked/noted after a first run and you want the
# archive brought up to date, add --refresh (updates rows for that table in
# place; still never deletes anything).
#
# --current archives whichever monthly table the `current_players` view
# points at right now, so the nightly job never needs editing when a new
# month's roster is imported. With --refresh only rows that actually changed
# are touched (archived_at = when the row last changed). Old months' rows are
# never modified or deleted.
#
# Needs DATABASE_URL: scripts/.env locally, a repo secret in GitHub Actions.

import argparse
import os
import re
import sys

from dotenv import load_dotenv
from psycopg2 import sql

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import get_connection

CREATE_OLD_DATA = """
create table if not exists public.old_data (
  id uuid primary key default gen_random_uuid(),
  source_table text not null,
  player_key text not null,
  full_name text not null,
  first_name text,
  last_name text,
  assigned_coach text,
  acs_rank text,
  grad_year text,
  mobile_phone text,
  queue_status text,
  checked boolean,
  activated_at timestamptz,
  contacted_at timestamptz,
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
"""

COLUMNS = (
    "source_table, player_key, full_name, first_name, last_name, assigned_coach, "
    "acs_rank, grad_year, mobile_phone, queue_status, checked, activated_at, "
    "contacted_at, note, note_updated_by, note_updated_at, texted, "
    "texted_updated_by, texted_updated_at"
)


def main():
    load_dotenv()
    parser = argparse.ArgumentParser(description="Archive a roster table into old_data.")
    parser.add_argument("table", nargs="?", help="roster table name, e.g. sep_players")
    parser.add_argument("--current", action="store_true",
                        help="archive the table current_players points at")
    parser.add_argument("--refresh", action="store_true",
                        help="update rows already archived for this table")
    args = parser.parse_args()

    if bool(args.table) == args.current:
        raise SystemExit("[fatal] Give a table name, or --current (not both).")

    conn = get_connection()
    try:
        with conn.cursor() as cur:
            if args.current:
                cur.execute("select definition from pg_views "
                            "where schemaname = 'public' and viewname = 'current_players'")
                row = cur.fetchone()
                m = re.search(r"\bFROM\s+(?:public\.)?(\w+)", row[0], re.I) if row else None
                if not m:
                    raise SystemExit("[fatal] Couldn't tell which table current_players points at.")
                args.table = m.group(1)
                print(f"[info] current_players -> {args.table}")

            if not re.fullmatch(r"[a-z][a-z0-9_]*", args.table):
                raise SystemExit(f"[fatal] '{args.table}' isn't a valid table name.")

            cur.execute("select to_regclass(%s)", (f"public.{args.table}",))
            if cur.fetchone()[0] is None:
                raise SystemExit(f"[fatal] Table public.{args.table} doesn't exist.")

            cur.execute(CREATE_OLD_DATA)
            cur.execute("notify pgrst, 'reload schema'")  # let the site's API see a new table right away

            conflict = (
                sql.SQL("do nothing")
                if not args.refresh
                else sql.SQL("""do update set
                    player_key = excluded.player_key,
                    first_name = excluded.first_name,
                    last_name = excluded.last_name,
                    acs_rank = excluded.acs_rank,
                    grad_year = excluded.grad_year,
                    mobile_phone = excluded.mobile_phone,
                    queue_status = excluded.queue_status,
                    checked = excluded.checked,
                    activated_at = excluded.activated_at,
                    contacted_at = excluded.contacted_at,
                    note = excluded.note,
                    note_updated_by = excluded.note_updated_by,
                    note_updated_at = excluded.note_updated_at,
                    texted = excluded.texted,
                    texted_updated_by = excluded.texted_updated_by,
                    texted_updated_at = excluded.texted_updated_at,
                    archived_at = now()
                  where (old_data.player_key, old_data.first_name, old_data.last_name,
                         old_data.acs_rank, old_data.grad_year, old_data.mobile_phone,
                         old_data.queue_status, old_data.checked, old_data.activated_at,
                         old_data.contacted_at, old_data.note, old_data.note_updated_by,
                         old_data.note_updated_at, old_data.texted,
                         old_data.texted_updated_by, old_data.texted_updated_at)
                    is distinct from
                        (excluded.player_key, excluded.first_name, excluded.last_name,
                         excluded.acs_rank, excluded.grad_year, excluded.mobile_phone,
                         excluded.queue_status, excluded.checked, excluded.activated_at,
                         excluded.contacted_at, excluded.note, excluded.note_updated_by,
                         excluded.note_updated_at, excluded.texted,
                         excluded.texted_updated_by, excluded.texted_updated_at)""")
            )

            cur.execute(sql.SQL("select count(*) from public.{}").format(sql.Identifier(args.table)))
            total = cur.fetchone()[0]

            stmt = sql.SQL("""
                insert into public.old_data ({cols})
                select
                  %s, lower(trim(p.full_name)), p.full_name, p.first_name, p.last_name,
                  p.assigned_coach, p.acs_rank, p.grad_year, p.mobile_phone,
                  p.queue_status, p.checked, p.activated_at, p.contacted_at,
                  n.note, n.updated_by, n.updated_at,
                  t.texted, t.updated_by, t.updated_at
                from public.{tbl} p
                left join public.player_notes n on n.player_key = lower(trim(p.full_name))
                left join public.player_texted t on t.player_key = lower(trim(p.full_name))
                on conflict (source_table, full_name, assigned_coach) {conflict};
            """).format(
                cols=sql.SQL(COLUMNS),
                tbl=sql.Identifier(args.table),
                conflict=conflict,
            )
            cur.execute(stmt, (args.table,))
            written = cur.rowcount

            cur.execute("select count(*) from public.old_data where source_table = %s", (args.table,))
            archived = cur.fetchone()[0]

        print(f"[info] '{args.table}' has {total:,} recruits; "
              f"{written:,} row(s) written this run; "
              f"old_data now holds {archived:,} row(s) for it.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
