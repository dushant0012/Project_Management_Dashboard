"""Runs the scheduled background jobs WITHOUT serving any web pages.

    cd backend && source venv/bin/activate && python worker.py

Use it together with BACKGROUND_JOBS=web on the web process (see docs/BACKGROUND_WORKER.md).
It runs the same startup code as the web app, in "worker" mode, then waits until it is
stopped (Ctrl+C or SIGTERM from systemd) and shuts the jobs down cleanly.

A lock file stops a second worker from starting, so jobs never run twice.
"""
import os

os.environ["BACKGROUND_JOBS"] = "worker"

import asyncio
import signal
import sys
from pathlib import Path

_LOCK_PATH = Path(os.environ.get("WORKER_LOCK_FILE", Path(__file__).resolve().parent / "worker.lock"))


def _acquire_lock():
    try:
        import fcntl  # not available on Windows
    except ImportError:
        return None  # no lock on Windows; run a single worker yourself
    handle = open(_LOCK_PATH, "w")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print(f"[worker] another worker already holds {_LOCK_PATH}; exiting.")
        sys.exit(1)
    handle.write(str(os.getpid()))
    handle.flush()
    return handle


async def _run() -> None:
    from main import app, lifespan

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # Windows
            pass

    async with lifespan(app):
        print("[worker] background jobs running; press Ctrl+C to stop")
        try:
            await stop.wait()
        except asyncio.CancelledError:
            pass
    print("[worker] stopped")


if __name__ == "__main__":
    _lock = _acquire_lock()
    try:
        asyncio.run(_run())
    except KeyboardInterrupt:
        pass
