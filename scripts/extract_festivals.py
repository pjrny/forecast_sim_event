#!/usr/bin/env python3
"""Extract competitor festivals from the Everfest-style Excel into festivals.json.

Contacts are NEVER written. Columns contact_name, contact_email, contact_phone
(and any email/phone/personal-URL fields) are ignored and must not appear in
the output. Re-running this script cannot put them back.

Usage:
  python3 scripts/extract_festivals.py --from-xlsx /path/to/listings.xlsx
  python3 scripts/extract_festivals.py --strip           # drop contacts from existing festivals.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JSON = ROOT / "festivals.json"

# Public listing fields only. Never add contact/email/phone/url here.
PUBLIC_FIELDS = (
    "name",
    "city",
    "state",
    "country",
    "start",
    "end",
    "category",
    "subcategory",
    "attendance",
)
CONTACT_KEYS = {
    "contact",
    "email",
    "phone",
    "contact_email",
    "contact_phone",
    "contact_name",
    "contact_url",
}
EMAIL_RE = re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", re.I)

US_STATES = {
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA",
    "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK",
    "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY", "DC",
}
STATE_NAME_TO_CODE = {
    "ALABAMA": "AL", "ALASKA": "AK", "ARIZONA": "AZ", "ARKANSAS": "AR", "CALIFORNIA": "CA", "COLORADO": "CO",
    "CONNECTICUT": "CT", "DELAWARE": "DE", "FLORIDA": "FL", "GEORGIA": "GA", "HAWAII": "HI", "IDAHO": "ID",
    "ILLINOIS": "IL", "INDIANA": "IN", "IOWA": "IA", "KANSAS": "KS", "KENTUCKY": "KY", "LOUISIANA": "LA",
    "MAINE": "ME", "MARYLAND": "MD", "MASSACHUSETTS": "MA", "MICHIGAN": "MI", "MINNESOTA": "MN",
    "MISSISSIPPI": "MS", "MISSOURI": "MO", "MONTANA": "MT", "NEBRASKA": "NE", "NEVADA": "NV",
    "NEW HAMPSHIRE": "NH", "NEW JERSEY": "NJ", "NEW MEXICO": "NM", "NEW YORK": "NY",
    "NORTH CAROLINA": "NC", "NORTH DAKOTA": "ND", "OHIO": "OH", "OKLAHOMA": "OK", "OREGON": "OR",
    "PENNSYLVANIA": "PA", "RHODE ISLAND": "RI", "SOUTH CAROLINA": "SC", "SOUTH DAKOTA": "SD",
    "TENNESSEE": "TN", "TEXAS": "TX", "UTAH": "UT", "VERMONT": "VT", "VIRGINIA": "VA", "WASHINGTON": "WA",
    "WEST VIRGINIA": "WV", "WISCONSIN": "WI", "WYOMING": "WY", "DISTRICT OF COLUMBIA": "DC",
}


def normalize_state(state):
    if state is None:
        return None
    s = str(state).strip()
    if not s:
        return None
    up = s.upper()
    if up in US_STATES:
        return up
    if up in STATE_NAME_TO_CODE:
        return STATE_NAME_TO_CODE[up]
    return s


def normalize_country(c):
    if c is None or str(c).strip() == "":
        return "US"
    c = str(c).strip().upper()
    if c in ("USA", "UNITED STATES", "UNITED STATES OF AMERICA", "U.S.", "U.S.A."):
        return "US"
    return c


def parse_date(v):
    if v is None or v == "":
        return None, "null"
    if isinstance(v, datetime):
        return v.date().isoformat(), "full"
    if isinstance(v, date):
        return v.isoformat(), "full"
    s = str(v).strip()
    if not s:
        return None, "null"
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%Y/%m/%d", "%d-%b-%Y", "%b %Y", "%Y-%m", "%Y"):
        try:
            dt = datetime.strptime(s, fmt)
            if fmt == "%Y":
                return None, "year_only_left_null"
            if fmt in ("%b %Y", "%Y-%m"):
                return date(dt.year, dt.month, 1).isoformat(), "month_first"
            return dt.date().isoformat(), "full"
        except ValueError:
            continue
    return None, "unparsed"


def is_junk_row(name):
    if not name or not str(name).strip():
        return True
    n = str(name).strip().lower()
    if n in ("festival_series", "name", "festival", "n/a", "none", "null"):
        return True
    if n.startswith("===") or n.startswith("---"):
        return True
    return False


def public_row(**kwargs):
    """Build a listing dict with only PUBLIC_FIELDS. Contact kwargs are rejected."""
    unexpected = set(kwargs) - set(PUBLIC_FIELDS)
    if unexpected:
        raise ValueError("refusing to emit non-public fields: " + ", ".join(sorted(unexpected)))
    return {k: kwargs.get(k) for k in PUBLIC_FIELDS}


def assert_no_contacts(festivals, raw: str):
    for i, f in enumerate(festivals):
        bad = [k for k in f if k in CONTACT_KEYS or k.lower().startswith("contact")]
        if bad:
            raise SystemExit(f"contact field leaked at row {i}: {bad}")
    if EMAIL_RE.search(raw):
        raise SystemExit("email pattern found in festivals.json — contacts must not be emitted")


def write_festivals(festivals, dest: Path):
    dest.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(festivals, ensure_ascii=False, indent=2) + "\n"
    assert_no_contacts(festivals, raw)
    dest.write_text(raw, encoding="utf-8")
    print(f"Wrote {dest} ({dest.stat().st_size:,} bytes, {len(festivals):,} rows)")


def strip_existing(path: Path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise SystemExit(f"{path} is not a JSON array")
    kept = []
    for row in data:
        kept.append({k: row.get(k) for k in PUBLIC_FIELDS if k in row})
    write_festivals(kept, path)


def extract_from_xlsx(src: Path, dest: Path):
    try:
        import openpyxl
    except ImportError as e:
        raise SystemExit("openpyxl is required for --from-xlsx") from e

    print(f"Loading workbook {src} (read_only)...")
    wb = openpyxl.load_workbook(src, data_only=True, read_only=True)
    main_ws = wb["Fest List by Cat & Loc with Con"]
    header_row = next(main_ws.iter_rows(min_row=1, max_row=1, values_only=True))
    headers = {h: i for i, h in enumerate(header_row) if h}

    def col(row, key):
        i = headers.get(key)
        return row[i] if i is not None and i < len(row) else None

    festivals = []
    skipped = 0
    print("Extracting main sheet (contact columns ignored)...")
    for row in main_ws.iter_rows(min_row=2, values_only=True):
        name = col(row, "festival_series")
        if is_junk_row(name):
            skipped += 1
            continue
        start, _ = parse_date(col(row, "start_date"))
        end, _ = parse_date(col(row, "end_date"))
        attendance = col(row, "avg_attendance")
        att = None
        if attendance is not None and str(attendance).strip() != "":
            try:
                att = int(float(attendance))
            except (TypeError, ValueError):
                att = None
        city = col(row, "city")
        category = col(row, "category_name")
        subcategory = col(row, "subcategory_name")
        # Deliberately unused: contact_name, contact_email, contact_phone
        festivals.append(
            public_row(
                name=str(name).strip(),
                city=str(city).strip() if city and str(city).strip() else None,
                state=normalize_state(col(row, "state")),
                country=normalize_country(col(row, "ascountry_abbr")),
                start=start,
                end=end,
                category=str(category).strip() if category and str(category).strip() else None,
                subcategory=str(subcategory).strip() if subcategory and str(subcategory).strip() else None,
                attendance=att,
            )
        )

    music_ws = wb["Music"]
    sheet3_ws = wb["Sheet3"]
    music_rows = list(music_ws.iter_rows(min_row=2, values_only=True))
    sheet3_rows = list(sheet3_ws.iter_rows(min_row=2, values_only=True))
    main_names = {f["name"].lower() for f in festivals}
    music_added = 0
    for i, mrow in enumerate(music_rows):
        mname = mrow[0] if mrow else None
        if not mname or not str(mname).strip():
            continue
        if str(mname).strip().lower() in main_names:
            continue
        srow = sheet3_rows[i] if i < len(sheet3_rows) else (None,) * 9
        city, state, sub = srow[0], srow[1], srow[2]
        # Sheet3 col 8 is email; Music cols 4/6 are contact name/phone — ignored.
        att_raw = mrow[2] if len(mrow) > 2 else None
        att = None
        if att_raw is not None and str(att_raw).strip() != "":
            try:
                att = int(float(att_raw))
            except (TypeError, ValueError):
                att = None
        festivals.append(
            public_row(
                name=str(mname).strip(),
                city=str(city).strip() if city and str(city).strip() else None,
                state=normalize_state(state),
                country="US",
                start=None,
                end=None,
                category="Music",
                subcategory=str(sub).strip() if sub and str(sub).strip() else None,
                attendance=att,
            )
        )
        music_added += 1
    wb.close()
    print(f"  main kept {len(festivals) - music_added}, unique Music added {music_added}, skipped junk {skipped}")
    write_festivals(festivals, dest)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build or sanitize festivals.json with no contact fields.")
    ap.add_argument("--from-xlsx", type=Path, help="Everfest-style listings workbook")
    ap.add_argument("--strip", nargs="?", const=str(OUT_JSON), default=None, help="Drop contact fields from an existing festivals.json (default: repo file)")
    ap.add_argument("-o", "--output", type=Path, default=OUT_JSON)
    args = ap.parse_args(argv)
    if args.from_xlsx:
        extract_from_xlsx(args.from_xlsx, args.output)
    elif args.strip is not None:
        strip_existing(Path(args.strip))
    else:
        ap.error("pass --from-xlsx PATH or --strip [festivals.json]")


if __name__ == "__main__":
    main()
