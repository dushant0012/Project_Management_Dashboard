"""Bounded, persistent background snapshots used only by Listing Maintenance."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import logging
from pathlib import Path
import threading
import time
import uuid

from config import settings

_log = logging.getLogger(__name__)


class ProductErrorsSnapshots:
    def __init__(self, directory: Path, *, max_entries: int = 32):
        self.directory = directory
        self.max_entries = max_entries
        self._lock = threading.RLock()
        self._entries = OrderedDict()
        self._jobs = {}
        self._errors = {}
        self._pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="product-errors")

    def _path(self, key):
        return self.directory / (hashlib.sha256(key.encode()).hexdigest() + ".json")

    def _entry(self, key):
        entry = self._entries.get(key)
        if entry is None:
            try:
                stored = json.loads(self._path(key).read_text(encoding="utf-8"))
                if isinstance(stored, dict) and stored.get("key") == key and stored.get("version") == 1 and isinstance(stored.get("data"), dict):
                    float(stored["saved_at"])
                    entry = stored
                    self._entries[key] = entry
            except (OSError, ValueError, KeyError, TypeError):
                pass
        if entry is not None:
            self._entries.move_to_end(key)
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)
        return entry

    def _build(self, key, load, revision):
        data = load()
        if not isinstance(data, dict):
            raise ValueError("Invalid Listing Maintenance snapshot")
        saved_at = time.time()
        # A cached Sheet response must retain its real source-read timestamp.
        source_time = data.get("source", {}).get("synced_at")
        if source_time:
            try:
                saved_at = min(saved_at, datetime.fromisoformat(source_time.replace("Z", "+00:00")).timestamp())
            except (ValueError, TypeError):
                pass
        entry = {"version": 1, "key": key, "data": data, "saved_at": saved_at, "revision": revision}
        path = self._path(key)
        temporary = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
        try:
            self.directory.mkdir(parents=True, exist_ok=True)
            temporary.write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")
            temporary.replace(path)
        except OSError:
            _log.warning("Could not persist Listing Maintenance snapshot; retaining it in memory")
        finally:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
        with self._lock:
            self._entries[key] = entry
            self._entries.move_to_end(key)
            self._errors.pop(key, None)
            while len(self._entries) > self.max_entries:
                self._entries.popitem(last=False)
        return entry

    def _finished(self, key, job):
        with self._lock:
            if self._jobs.get(key) is job:
                self._jobs.pop(key, None)
            if job.exception() is not None:
                self._errors[key] = time.time()
                _log.warning("Listing Maintenance snapshot refresh failed (%s)", type(job.exception()).__name__)

    async def read(self, key, load, *, ttl=60, revision=None, wait=False):
        # JSON-normalize version tuples so persisted and in-memory keys compare equally.
        revision = json.loads(json.dumps(revision))
        with self._lock:
            entry = self._entry(key)
            stale = entry is None or time.time() - entry["saved_at"] >= ttl or entry.get("revision") != revision
            job = self._jobs.get(key)
            retry_ready = key not in self._errors or time.time() - self._errors[key] >= 60
            # Serve cached values immediately while one bounded job fills missing or stale data.
            if job is None and len(self._jobs) < 4 and (wait or (stale and retry_ready)):
                job = self._pool.submit(self._build, key, load, revision)
                self._jobs[key] = job
                job.add_done_callback(lambda done: self._finished(key, done))
        if wait and job is not None:
            try:
                await asyncio.shield(asyncio.wrap_future(job))
            except Exception:
                pass  # Failed refreshes preserve the last successful snapshot.
        with self._lock:
            entry = self._entry(key)
            stale = entry is None or time.time() - entry["saved_at"] >= ttl or entry.get("revision") != revision
            return {
                "data": entry["data"] if entry else None,
                "snapshot": {
                    "updated_at": datetime.fromtimestamp(entry["saved_at"], timezone.utc).isoformat() if entry else None,
                    "stale": stale,
                    "refreshing": key in self._jobs,
                    "error": "Could not refresh this data. The last successful snapshot is retained." if key in self._errors else None,
                },
            }


snapshots = ProductErrorsSnapshots(Path(settings.DB_PATH).parent / "cache" / "product-errors")
