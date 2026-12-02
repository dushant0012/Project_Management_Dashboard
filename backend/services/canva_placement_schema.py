"""Idempotent SQLite schema for Canva Apps SDK placement requests."""
from __future__ import annotations

from database import get_db


def init_canva_placement_schema() -> None:
    """Create placement tables without modifying existing Canva Connect data."""
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS canva_placement_requests (
                id TEXT PRIMARY KEY,
                created_by INTEGER NOT NULL,
                destination_design_id TEXT NOT NULL,
                destination_design_title TEXT NOT NULL,
                destination_design_type TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN (
                    'pending', 'claimed', 'processing', 'completed',
                    'completed_with_errors', 'failed', 'expired', 'cancelled'
                )),
                claim_token_hash TEXT NOT NULL UNIQUE,
                claim_expires_at TEXT NOT NULL,
                claim_consumed_at TEXT,
                session_token_hash TEXT,
                session_expires_at TEXT,
                canva_user_id TEXT,
                canva_brand_id TEXT,
                claimed_at TEXT,
                completed_at TEXT,
                error_code TEXT,
                error_message TEXT,
                idempotency_key_hash TEXT UNIQUE,
                request_fingerprint TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS canva_placement_items (
                id TEXT PRIMARY KEY,
                placement_request_id TEXT NOT NULL
                    REFERENCES canva_placement_requests(id) ON DELETE CASCADE,
                stylehub_asset_id TEXT,
                original_asset_id TEXT NOT NULL,
                ordinal INTEGER NOT NULL,
                filename TEXT NOT NULL,
                media_type TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                byte_size INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL CHECK (status IN (
                    'pending', 'inserting', 'placed', 'failed',
                    'ambiguous', 'skipped'
                )),
                attempt_id TEXT,
                started_at TEXT,
                completed_at TEXT,
                error_code TEXT,
                error_message TEXT,
                UNIQUE(placement_request_id, original_asset_id),
                UNIQUE(placement_request_id, ordinal)
            );

            CREATE INDEX IF NOT EXISTS idx_canva_placement_creator
                ON canva_placement_requests(created_by, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_canva_placement_status_expiry
                ON canva_placement_requests(status, claim_expires_at);
            CREATE INDEX IF NOT EXISTS idx_canva_placement_design
                ON canva_placement_requests(destination_design_id, status);
            CREATE INDEX IF NOT EXISTS idx_canva_placement_items_request
                ON canva_placement_items(placement_request_id, ordinal);
            """
        )
