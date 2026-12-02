"""Safely add Vendor Coverage to an existing live SQLite database."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path


VENDOR_TABLES = {
    "vendor_settings",
    "vendor_coverage_ticket_scans",
    "vendor_source_files",
    "vendor_work_batches",
    "vendor_expected_changes",
    "vendor_verifications",
    "vendor_coverage_events",
    "vendor_coverage_pipeline_runs",
    "vendor_return_items",
}

GENERATED_TABLES = (
    "vendor_verifications",
    "vendor_expected_changes",
    "vendor_coverage_events",
    "vendor_work_batches",
    "vendor_source_files",
    "vendor_coverage_ticket_scans",
    "vendor_coverage_pipeline_runs",
)


def _quick_check(path: Path) -> str:
    uri = f"file:{path.resolve().as_posix()}?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as conn:
        row = conn.execute("PRAGMA quick_check(1)").fetchone()
    return str(row[0]) if row else "no result"


def _backup(path: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as source:
        with closing(sqlite3.connect(destination)) as target:
            source.backup(target)
    result = _quick_check(destination)
    if result.lower() != "ok":
        destination.unlink(missing_ok=True)
        raise RuntimeError(f"Backup integrity check failed: {result}")


def _add_freshdesk_recipient_column(path: Path) -> None:
    with closing(sqlite3.connect(path)) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(freshdesk_tickets)")}
        if columns and "recipient_emails_json" not in columns:
            conn.execute("ALTER TABLE freshdesk_tickets ADD COLUMN recipient_emails_json TEXT")
            conn.commit()


def _verify_schema(path: Path) -> None:
    with closing(sqlite3.connect(path)) as conn:
        tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        freshdesk_columns = {row[1] for row in conn.execute("PRAGMA table_info(freshdesk_tickets)")}
        source_columns = {row[1] for row in conn.execute("PRAGMA table_info(vendor_source_files)")}
        settings_columns = {row[1] for row in conn.execute("PRAGMA table_info(vendor_settings)")}
    missing = sorted(VENDOR_TABLES - tables)
    if missing:
        raise RuntimeError(f"Vendor Coverage tables were not created: {', '.join(missing)}")
    if "freshdesk_tickets" in tables and "recipient_emails_json" not in freshdesk_columns:
        raise RuntimeError("freshdesk_tickets.recipient_emails_json was not created")
    if not {"parser_method", "parser_metadata_json"} <= source_columns:
        raise RuntimeError("vendor_source_files Viktor parser audit columns were not created")
    if "parser_mapping_json" not in settings_columns:
        raise RuntimeError("vendor_settings.parser_mapping_json was not created")


def _reset_generated_data(path: Path) -> dict[str, int]:
    with closing(sqlite3.connect(path)) as conn:
        existing = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        removed = {
            table: int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
            for table in GENERATED_TABLES if table in existing
        }
        if "viktor_listing_queue_items" in existing:
            removed["viktor_listing_queue_items:vendor-coverage"] = int(conn.execute(
                "SELECT COUNT(*) FROM viktor_listing_queue_items WHERE source_key LIKE 'vendor-coverage:%'"
            ).fetchone()[0])
            conn.execute("DELETE FROM viktor_listing_queue_items WHERE source_key LIKE 'vendor-coverage:%'")
        for table in GENERATED_TABLES:
            if table in existing:
                conn.execute(f"DELETE FROM {table}")
        conn.commit()
    return removed


def _archive_generated_files(uploads_dir: Path, stamp: str) -> str | None:
    uploads_dir = uploads_dir.resolve()
    coverage = uploads_dir / "vendor-coverage"
    if not coverage.exists():
        coverage.mkdir(parents=True)
        return None
    resolved = coverage.resolve()
    if resolved.parent != uploads_dir:
        raise RuntimeError(f"Refused to reset unexpected upload path: {resolved}")
    archive = uploads_dir / f"vendor-coverage.before-reset-{stamp}"
    shutil.move(str(resolved), str(archive))
    coverage.mkdir(parents=True)
    return str(archive)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Back up app.db, add Vendor Coverage schema, and optionally sync live sources."
    )
    parser.add_argument("database", type=Path, help="Path to the live app.db copy")
    parser.add_argument("--uploads-dir", type=Path, help="Server uploads directory")
    parser.add_argument(
        "--reset-generated-data", action="store_true",
        help="Clear generated Vendor Coverage runs/results and archive downloaded files before syncing",
    )
    parser.add_argument("--sync", action="store_true", help="Run Sheet1, Freshdesk, parser, and Shopify sync")
    args = parser.parse_args()

    database = args.database.resolve()
    if not database.is_file():
        parser.error(f"database does not exist: {database}")

    result = _quick_check(database)
    if result.lower() != "ok":
        raise SystemExit(
            f"REFUSED: SQLite integrity check failed for {database}: {result}\n"
            "Obtain a consistent live backup before migration; this file was not modified."
        )

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = database.with_name(f"{database.name}.before-vendor-coverage-{stamp}.bak")
    _backup(database, backup)

    os.environ["DB_PATH"] = str(database)
    if args.uploads_dir:
        os.environ["UPLOADS_DIR"] = str(args.uploads_dir.resolve())

    _add_freshdesk_recipient_column(database)
    from config import settings
    from services.viktor.vendor_coverage import ensure_vendor_coverage_schema, sync_vendor_coverage

    ensure_vendor_coverage_schema()
    removed = _reset_generated_data(database) if args.reset_generated_data else None
    upload_archive = None
    if args.reset_generated_data:
        upload_archive = _archive_generated_files(Path(settings.UPLOADS_DIR), stamp)
    sync_result = sync_vendor_coverage() if args.sync else None
    _verify_schema(database)

    result = _quick_check(database)
    if result.lower() != "ok":
        raise RuntimeError(f"Post-migration integrity check failed: {result}. Restore {backup}")

    print(json.dumps({
        "database": str(database),
        "backup": str(backup),
        "schema": "ready",
        "removed": removed,
        "upload_archive": upload_archive,
        "sync": sync_result,
    }, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
