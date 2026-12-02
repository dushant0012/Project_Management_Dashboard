"""Recipient profiles (ShipStation recipient export) stored in app.db.

The CSV is imported by hand with `python import_recipient_profiles.py <csv>`.
Every profile is kept, not only today's W List matches: the popup looks a
customer up by email when it opens, so a customer added later gets their data
with no second import. Nothing here writes to `customer_master`.

An import loads a staging table in short batches, then swaps it in with one
rename. A bad or interrupted file never touches the table readers use.
"""
from __future__ import annotations

import csv
import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

from database import background_sync_context, get_db

logger = logging.getLogger(__name__)

TABLE = "recipient_profiles"
STAGING = "recipient_profiles_staging"
BATCH_SIZE = 1000
MAX_FIELD_BYTES = 1024 * 1024
PROFILE_FIELDS = (
    "name", "company_name", "email", "phone", "address_line1", "address_line2",
    "address_line3", "city_locality", "state_province", "postal_code", "country_code",
)
REQUIRED_HEADERS = frozenset(("profile_id", "recipient_variants", *PROFILE_FIELDS))


class InvalidRecipientFile(ValueError):
    """The CSV cannot be imported; the stored profiles are left unchanged."""


def lookup_profiles(email: str) -> list[dict[str, Any]]:
    """Every stored profile whose own email matches, ignoring case and spaces."""
    key = (email or "").strip().lower()
    if not key:
        return []
    with get_db() as conn:
        try:
            rows = conn.execute(
                f"SELECT payload FROM {TABLE} WHERE email = ? ORDER BY profile_id", (key,)
            ).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return []  # nothing imported yet
            raise
    return [json.loads(row["payload"]) for row in rows]


def validate_headers(path: Path) -> None:
    csv.field_size_limit(max(csv.field_size_limit(), MAX_FIELD_BYTES))
    try:
        with Path(path).open("r", encoding="utf-8-sig", newline="") as stream:
            headers = next(csv.reader(stream, strict=True), [])
    except (UnicodeError, csv.Error) as exc:
        raise InvalidRecipientFile("Invalid UTF-8 CSV header") from exc
    missing = REQUIRED_HEADERS - set(headers)
    if missing:
        raise InvalidRecipientFile("Missing required headers: " + ", ".join(sorted(missing)))
    if len(headers) != len(set(headers)):
        raise InvalidRecipientFile("Duplicate CSV headers are not allowed")


def _profile(row: dict[str, Any], row_number: int) -> dict[str, Any]:
    """Only the contact and address fields the popup uses; shipment history is dropped."""
    if None in row or any(row.get(key) is None for key in REQUIRED_HEADERS):
        raise InvalidRecipientFile(f"Row {row_number}: incorrect column count")
    profile_id = row["profile_id"].strip()
    if not profile_id:
        raise InvalidRecipientFile(f"Row {row_number}: missing profile_id")
    try:
        variants = json.loads(row["recipient_variants"] or "[]")
    except ValueError as exc:
        raise InvalidRecipientFile(f"Row {row_number}: invalid recipient_variants JSON") from exc
    if not isinstance(variants, list) or len(variants) > 100:
        raise InvalidRecipientFile(f"Row {row_number}: recipient_variants must be an array of at most 100 recipients")
    cleaned = []
    for variant in variants:
        if not isinstance(variant, dict) or any(
            value is not None and not isinstance(value, str)
            for key, value in variant.items() if key in PROFILE_FIELDS
        ):
            raise InvalidRecipientFile(f"Row {row_number}: invalid recipient variant fields")
        cleaned.append({key: (variant.get(key) or "").strip() for key in PROFILE_FIELDS})
    return {"profile_id": profile_id, **{key: row[key].strip() for key in PROFILE_FIELDS},
            "recipient_variants": cleaned}


def _write(work) -> None:
    """One short IMMEDIATE transaction under the app's background write lock."""
    with background_sync_context(), get_db() as conn:
        work(conn)


def _store(batch: list[tuple]) -> None:
    try:
        _write(lambda conn: conn.executemany(f"INSERT INTO {STAGING} VALUES(?,?,?)", batch))
    except sqlite3.IntegrityError as exc:
        raise InvalidRecipientFile("Duplicate profile_id in recipient CSV") from exc


def import_csv(path: str | Path) -> dict[str, Any]:
    """Replace the stored profiles with this CSV, all or nothing."""
    path = Path(path)
    started = time.perf_counter()
    validate_headers(path)

    def create_staging(conn):
        conn.execute(f"DROP TABLE IF EXISTS {STAGING}")  # left by an interrupted import
        conn.execute(f"CREATE TABLE {STAGING} (profile_id TEXT PRIMARY KEY, email TEXT NOT NULL, payload TEXT NOT NULL)")
    _write(create_staging)
    rows = 0
    try:
        with path.open("r", encoding="utf-8-sig", newline="") as stream:
            batch: list[tuple] = []
            for row in csv.DictReader(stream, strict=True):
                rows += 1
                profile = _profile(row, rows + 1)
                batch.append((profile["profile_id"], profile["email"].lower(),
                              json.dumps(profile, ensure_ascii=False, separators=(",", ":"))))
                if len(batch) == BATCH_SIZE:
                    _store(batch)
                    batch.clear()
            if batch:
                _store(batch)
        if not rows:
            raise InvalidRecipientFile("The recipient CSV has no rows")

        def swap(conn):
            conn.execute(f"DROP TABLE IF EXISTS {TABLE}")
            conn.execute(f"ALTER TABLE {STAGING} RENAME TO {TABLE}")
            conn.execute(f"CREATE INDEX idx_{TABLE}_email ON {TABLE}(email)")
        _write(swap)
    except BaseException:
        try:
            _write(lambda conn: conn.execute(f"DROP TABLE IF EXISTS {STAGING}"))
        except sqlite3.Error:
            logger.exception("Could not drop the recipient staging table")
        raise
    return {"rows_stored": rows, "matched_customers": count_matched_customers(),
            "seconds": round(time.perf_counter() - started, 1)}


def count_matched_customers() -> int:
    """W List records whose email has at least one stored profile."""
    with get_db() as conn:
        return conn.execute(
            f"""SELECT COUNT(*) FROM customer_master c WHERE EXISTS (
                SELECT 1 FROM {TABLE} p WHERE p.email = lower(trim(c.customer_email)))"""
        ).fetchone()[0]
