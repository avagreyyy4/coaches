#!/usr/bin/env python3
# Run: python apply_sql.py ../sql/uploaded_players.sql
# Applies a (idempotent) SQL file from sql/ to the database in DATABASE_URL.
import os
import sys

from dotenv import load_dotenv

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import get_connection


def main():
    load_dotenv()
    if len(sys.argv) != 2:
        raise SystemExit("usage: python apply_sql.py <file.sql>")
    with open(sys.argv[1], encoding="utf-8") as f:
        script = f.read()
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(script)
        print(f"[info] Applied {sys.argv[1]}")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
