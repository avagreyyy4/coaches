#!/usr/bin/env python3
# Run: python fetch_calendar.py
#
# Pulls events from named calendars (Staff, WBB) and upserts them into
# Supabase's `calendar_events` table, tagged with calendar_name so the site
# can tell them apart. Each calendar can be wired up either way:
#
#   - Secret iCal URL (FOO_CALENDAR_ICAL_URL): a private read-only feed
#     link from that calendar's Settings -> "Integrate calendar" -> "Secret
#     address in iCal format". Works from any Google account regardless of
#     domain sharing policy, since it's just an unguessable URL, not a
#     grant to a specific identity. Preferred when available.
#   - Service account (FOO_CALENDAR_ID + GOOGLE_CALENDAR_SA_JSON): the
#     calendar owner shares the calendar (view-only) with the service
#     account's email. Needs Calendar API access and (for external
#     accounts) a domain sharing policy that allows it.
#
# Every run also removes events that were deleted, cancelled or moved in the
# source calendar (see prune_removed_events). `--dry-run` lists what would be
# removed without writing anything.
#
# Both paths are read-only by construction — an iCal feed can't be used to
# write anything, and the service account only ever requests the read-only
# Calendar scope.

import json
import os
import sys
from datetime import datetime, timedelta, timezone

import requests
from icalendar import Calendar as ICalFeed
import recurring_ical_events
from google.oauth2.service_account import Credentials
from googleapiclient.discovery import build
from supabase import create_client
from dotenv import load_dotenv

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import get_connection

load_dotenv()

# Raw JSON contents of the service account key (paste the whole .json file
# as the GitHub secret value / .env value) — never write this to a file in
# the repo. Only needed for calendars using the *_CALENDAR_ID path below.
GOOGLE_CALENDAR_SA_JSON = os.getenv("GOOGLE_CALENDAR_SA_JSON")

# Labels this script knows about. The label is what gets stored as
# calendar_name in Supabase and is what the site should filter/display on —
# not whatever Google's own calendar title happens to be. Add more labels
# here later the same way, wiring up either a *_CALENDAR_ICAL_URL or a
# *_CALENDAR_ID (+ GOOGLE_CALENDAR_SA_JSON) for each.
CALENDAR_LABELS = ["Staff", "WBB"]

# Labels that only ever use the iCal URL, even if a *_CALENDAR_ID is also
# configured. Staff syncing via both stored two sets of rows (different
# calendar_ids) and showed every event twice.
ICAL_ONLY_LABELS = {"Staff"}

# label -> secret iCal feed URL
ICAL_SOURCES = {
    label: url
    for label in CALENDAR_LABELS
    if (url := os.getenv(f"{label.upper()}_CALENDAR_ICAL_URL"))
}

# label -> Calendar ID (service-account path). Skipped for any label already
# covered by ICAL_SOURCES above, and for iCal-only labels.
API_SOURCES = {
    label: cal_id
    for label in CALENDAR_LABELS
    if label not in ICAL_SOURCES
    and label not in ICAL_ONLY_LABELS
    and (cal_id := os.getenv(f"{label.upper()}_CALENDAR_ID"))
}

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY")

SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"]

# How far back/forward from "today" to pull events. Re-synced on every run,
# so this window just needs to cover how far coaches page around in the
# site's calendar.
WINDOW_PAST_DAYS = 60
WINDOW_FUTURE_DAYS = 180

missing = []
if not (ICAL_SOURCES or API_SOURCES):
    missing.append("at least one of STAFF_CALENDAR_ICAL_URL / WBB_CALENDAR_ICAL_URL / STAFF_CALENDAR_ID / WBB_CALENDAR_ID")
if API_SOURCES and not GOOGLE_CALENDAR_SA_JSON:
    missing.append("GOOGLE_CALENDAR_SA_JSON (required because a *_CALENDAR_ID source is configured)")
if not SUPABASE_URL: missing.append("SUPABASE_URL")
if not SUPABASE_SERVICE_ROLE_KEY: missing.append("SUPABASE_SERVICE_ROLE_KEY")
if not os.getenv("DATABASE_URL"): missing.append("DATABASE_URL")
if missing:
    raise SystemExit(f"[fatal] Missing required env: {', '.join(missing)}")

_sb = create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)


def ensure_calendar_events_table():
    """Idempotent: mirrors sql/calendar_events.sql. Lets this script
    bootstrap a fresh Supabase project on its own."""
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                create table if not exists public.calendar_events (
                  id uuid primary key default gen_random_uuid(),
                  calendar_id text,
                  calendar_name text,
                  uid text not null,
                  title text,
                  description text,
                  location text,
                  start_at timestamptz not null,
                  end_at timestamptz,
                  all_day boolean not null default false,
                  synced_at timestamptz not null default now()
                );
            """)
            cur.execute("""
                alter table public.calendar_events add column if not exists calendar_id text;
            """)
            cur.execute("""
                alter table public.calendar_events add column if not exists calendar_name text;
            """)
            cur.execute("""
                update public.calendar_events set calendar_id = coalesce(calendar_id, '') where calendar_id is null;
            """)
            cur.execute("""
                alter table public.calendar_events alter column calendar_id set not null;
            """)
            cur.execute("""
                alter table public.calendar_events drop constraint if exists calendar_events_uid_start_at_key;
            """)
            cur.execute("""
                alter table public.calendar_events drop constraint if exists calendar_events_calendar_id_uid_start_at_key;
            """)
            cur.execute("""
                alter table public.calendar_events
                  add constraint calendar_events_calendar_id_uid_start_at_key
                  unique (calendar_id, uid, start_at);
            """)
            cur.execute("""
                create index if not exists calendar_events_start_at_idx
                  on public.calendar_events (start_at);
            """)
            cur.execute("alter table public.calendar_events enable row level security;")
            cur.execute(
                'drop policy if exists "Authenticated coaches can read calendar_events" on public.calendar_events;'
            )
            cur.execute("""
                create policy "Authenticated coaches can read calendar_events"
                  on public.calendar_events for select to authenticated using (true);
            """)
    finally:
        conn.close()


def _calendar_service():
    info = json.loads(GOOGLE_CALENDAR_SA_JSON)
    creds = Credentials.from_service_account_info(info, scopes=SCOPES)
    return build("calendar", "v3", credentials=creds)


def diagnose():
    """
    python fetch_calendar.py --diagnose
    Lists every calendar the service account currently has access to,
    straight from Google — independent of whatever CALENDAR_ID we've
    configured. Doesn't touch Supabase. Useful whenever a calendar 404s:
    tells you definitively whether sharing actually took effect, and
    exactly what id/name Google has on file for it. Only relevant to the
    service-account path; iCal URLs don't need diagnosing this way.
    """
    if not GOOGLE_CALENDAR_SA_JSON:
        print("[diagnose] GOOGLE_CALENDAR_SA_JSON isn't set — nothing to diagnose "
              "(only relevant if you're using the *_CALENDAR_ID/service-account path).")
        return
    info = json.loads(GOOGLE_CALENDAR_SA_JSON)
    print(f"[diagnose] Authenticating as service account: {info.get('client_email')!r}")
    service = _calendar_service()
    items = service.calendarList().list().execute().get("items", [])
    if not items:
        print("[diagnose] This service account has ZERO calendars shared with it right now.")
        return
    print(f"[diagnose] This service account currently sees {len(items)} calendar(s):")
    for item in items:
        print(f"  - id={item.get('id')!r} summary={item.get('summary')!r} access_role={item.get('accessRole')!r}")


def _check_access(service, label, cal_id):
    try:
        service.calendars().get(calendarId=cal_id).execute()
    except Exception as e:
        raise SystemExit(
            f"[fatal] Couldn't access the '{label}' calendar ({cal_id}): {e}. "
            "Check the id is correct and the calendar has been shared "
            "with the service account (view-only)."
        )


def _as_utc_iso(dt):
    """Normalizes an icalendar/Calendar-API date or datetime value to a UTC
    ISO string, and reports whether it was an all-day (date-only) value."""
    if isinstance(dt, datetime):
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat(), False
    # date-only (all-day event)
    return f"{dt.isoformat()}T00:00:00Z", True


def _fetch_ical_records(label, url, time_min, time_max):
    resp = requests.get(url, timeout=30)
    resp.raise_for_status()
    feed = ICalFeed.from_ical(resp.content)

    records = []
    for ev in recurring_ical_events.of(feed).between(time_min, time_max):
        uid = str(ev.get("UID") or "")
        if not uid:
            continue
        start = ev.get("DTSTART")
        if start is None:
            continue
        start_iso, all_day = _as_utc_iso(start.dt)
        end = ev.get("DTEND")
        end_iso = _as_utc_iso(end.dt)[0] if end is not None else None

        records.append({
            "calendar_id": f"ical:{label}",
            "calendar_name": label,
            "uid": uid,
            "title": str(ev.get("SUMMARY")) if ev.get("SUMMARY") else None,
            "description": str(ev.get("DESCRIPTION")) if ev.get("DESCRIPTION") else None,
            "location": str(ev.get("LOCATION")) if ev.get("LOCATION") else None,
            "start_at": start_iso,
            "end_at": end_iso,
            "all_day": all_day,
        })
    return records


def _start_end(event):
    """Returns (start_iso, end_iso, all_day) from a Calendar API event's start/end."""
    start = event.get("start", {})
    end = event.get("end", {})

    if "dateTime" in start:
        start_iso = start["dateTime"]
        end_iso = end.get("dateTime")
        return start_iso, end_iso, False

    # all-day event: only a "date" (YYYY-MM-DD)
    start_date = start.get("date")
    end_date = end.get("date")
    start_iso = f"{start_date}T00:00:00Z" if start_date else None
    end_iso = f"{end_date}T00:00:00Z" if end_date else None
    return start_iso, end_iso, True


def _fetch_api_records(service, label, cal_id, time_min_iso, time_max_iso):
    _check_access(service, label, cal_id)
    records = []
    page_token = None
    while True:
        resp = service.events().list(
            calendarId=cal_id,
            timeMin=time_min_iso,
            timeMax=time_max_iso,
            singleEvents=True,
            orderBy="startTime",
            pageToken=page_token,
            maxResults=2500,
        ).execute()
        for ev in resp.get("items", []):
            uid = ev.get("id")
            if not uid:
                continue
            start_iso, end_iso, all_day = _start_end(ev)
            if not start_iso:
                continue
            records.append({
                "calendar_id": cal_id,
                "calendar_name": label,
                "uid": uid,
                "title": ev.get("summary") or None,
                "description": ev.get("description") or None,
                "location": ev.get("location") or None,
                "start_at": start_iso,
                "end_at": end_iso,
                "all_day": all_day,
            })
        page_token = resp.get("nextPageToken")
        if not page_token:
            break
    return records


def fetch_events(now=None):
    """Pulls events in [today-WINDOW_PAST_DAYS, today+WINDOW_FUTURE_DAYS]
    from every configured calendar (iCal feeds and/or the API), already
    normalized into the record shape upsert_events expects."""
    now = now or datetime.now(timezone.utc)
    time_min_dt = now - timedelta(days=WINDOW_PAST_DAYS)
    time_max_dt = now + timedelta(days=WINDOW_FUTURE_DAYS)
    time_min_iso = time_min_dt.isoformat()
    time_max_iso = time_max_dt.isoformat()

    records = []
    for label, url in ICAL_SOURCES.items():
        records.extend(_fetch_ical_records(label, url, time_min_dt, time_max_dt))

    if API_SOURCES:
        service = _calendar_service()
        for label, cal_id in API_SOURCES.items():
            records.extend(_fetch_api_records(service, label, cal_id, time_min_iso, time_max_iso))

    return records


def upsert_events(records, now):
    if not records:
        return 0

    # synced_at is stamped on every row the feed still contains, so it really
    # means "last seen in the source" (it used to stay at the insert time).
    stamp = now.isoformat()
    BATCH = 500
    for i in range(0, len(records), BATCH):
        _sb.table("calendar_events").upsert(
            [{**r, "synced_at": stamp} for r in records[i:i + BATCH]],
            on_conflict="calendar_id,uid,start_at",
        ).execute()

    return len(records)


def _parse_utc(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(timezone.utc)


def prune_removed_events(records, now, dry_run=False, force=False):
    """Deletes events that were deleted, cancelled or moved in the source.

    The upsert only adds and updates, so without this an event removed from
    Google Calendar stayed on the site forever, and an event moved to a new
    time showed up twice (old time and new). For every calendar we just
    fetched, any stored row inside the sync window whose (uid, start time)
    isn't in the fetch is gone from the source, so it goes here too.

    Safety: only calendars that returned events are touched (a failed or
    empty fetch can't wipe anything), only rows inside the window are
    touched (older history is kept), and if a calendar would lose more than
    half its in-window rows (and more than 25) we skip it and warn, since
    that looks like a partial feed. --force-prune overrides that."""
    lo = now - timedelta(days=WINDOW_PAST_DAYS)
    hi = now + timedelta(days=WINDOW_FUTURE_DAYS)

    by_cal = {}
    for r in records:
        by_cal.setdefault(r["calendar_id"], []).append((r["uid"], _parse_utc(r["start_at"])))

    conn = get_connection()
    removed_total = 0
    try:
        with conn.cursor() as cur:
            for cal_id, keys in sorted(by_cal.items()):
                uids = [k[0] for k in keys]
                starts = [k[1] for k in keys]
                gone = """
                    from public.calendar_events ce
                    where ce.calendar_id = %(cal)s
                      and ce.start_at >= %(lo)s and ce.start_at <= %(hi)s
                      and not exists (
                        select 1 from unnest(%(uids)s::text[], %(starts)s::timestamptz[]) as k(uid, start_at)
                        where k.uid = ce.uid and k.start_at = ce.start_at
                      )
                """
                params = {"cal": cal_id, "lo": lo, "hi": hi, "uids": uids, "starts": starts}

                cur.execute("select count(*) from public.calendar_events "
                            "where calendar_id = %(cal)s and start_at >= %(lo)s and start_at <= %(hi)s", params)
                total = cur.fetchone()[0]
                cur.execute("select count(*) " + gone, params)
                stale = cur.fetchone()[0]

                if stale > 25 and stale > total * 0.5 and not force:
                    print(f"[warn] {cal_id}: {stale} of {total} stored events look gone from the feed — "
                          "that's more than half, so NOT deleting (possible partial feed). "
                          "Re-run with --force-prune if that's really intended.")
                    continue

                if dry_run:
                    cur.execute("select ce.calendar_name, ce.title, ce.start_at " + gone +
                                " order by ce.start_at", params)
                    for name, title, start in cur.fetchall()[:40]:
                        print(f"  would remove  {name} | {title} | {start.astimezone(timezone(timedelta(hours=-5))):%a %b %d %I:%M%p}")
                else:
                    cur.execute("delete from public.calendar_events ce where ce.id in "
                                "(select ce.id " + gone + ")", params)
                removed_total += stale
                print(f"[info] {cal_id}: {stale} removed event(s) of {total} in the window"
                      + (" (dry run, nothing deleted)" if dry_run else " deleted."))
    finally:
        conn.close()
    return removed_total


def prune_stale_sources(records):
    """Deletes rows for a synced label whose calendar_id isn't one we just
    fetched from. Earlier runs stored Staff events under the Google calendar
    id; once we switched to iCal-only, those rows were never overwritten and
    kept showing as duplicates. Only runs for labels that returned records,
    so a failed/empty fetch can't wipe a calendar."""
    current = {}
    for r in records:
        current.setdefault(r["calendar_name"], set()).add(r["calendar_id"])
    for label, keep in current.items():
        _sb.table("calendar_events").delete() \
            .eq("calendar_name", label) \
            .not_.in_("calendar_id", sorted(keep)).execute()


def main():
    if "--diagnose" in sys.argv:
        diagnose()
        return
    dry_run = "--dry-run" in sys.argv
    force = "--force-prune" in sys.argv
    ensure_calendar_events_table()
    now = datetime.now(timezone.utc)
    fetched = fetch_events(now)
    if dry_run:
        print("[info] dry run: showing what would be removed, writing nothing.")
        prune_removed_events(fetched, now, dry_run=True, force=force)
        return
    records = upsert_events(fetched, now)
    prune_stale_sources(fetched)
    prune_removed_events(fetched, now, force=force)
    labels = sorted(set(ICAL_SOURCES) | set(API_SOURCES))
    print(f"[info] upserted {records:,} calendar_events rows from: {', '.join(labels)}")


if __name__ == "__main__":
    main()
