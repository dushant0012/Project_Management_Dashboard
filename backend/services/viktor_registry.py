"""Atomic JSON indexes for Viktor's local image and template assets."""

import json
import logging
import os
import tempfile
from pathlib import Path
from threading import RLock


_locks = tuple(RLock() for _ in range(32))
_logger = logging.getLogger(__name__)


def registry_lock(path: Path):
    """Hold across read/modify/write; nested reads and writes use the same lock."""
    return _locks[hash(str(path.resolve()).casefold()) % len(_locks)]


def read_registry(path: Path, expected_type: type[dict] | type[list]) -> dict | list:
    with registry_lock(path):
        try:
            content = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return expected_type()
        records = json.loads(content)
        if not isinstance(records, expected_type):
            raise ValueError(f"Invalid {path.name} registry: expected {expected_type.__name__}.")
        return records


def write_registry(path: Path, records: dict | list) -> None:
    payload = json.dumps(records, indent=2, ensure_ascii=False)
    with registry_lock(path):
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=path.parent,
                prefix=f".{path.name}.", suffix=".tmp", delete=False,
            ) as temporary:
                temporary_path = Path(temporary.name)
                temporary.write(payload)
                temporary.flush()
                os.fsync(temporary.fileno())
            os.replace(temporary_path, path)
        finally:
            if temporary_path is not None:
                discard_unreferenced_asset(temporary_path)


def discard_unreferenced_asset(path: Path) -> None:
    """Cleanup must not turn a committed registry change into an apparent failure."""
    try:
        path.unlink(missing_ok=True)
    except OSError:
        _logger.warning("Unable to remove unreferenced Viktor asset %s", path.name, exc_info=True)
