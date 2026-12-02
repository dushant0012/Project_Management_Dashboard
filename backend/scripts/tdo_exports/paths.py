"""Where these scripts read credentials and write their output.

Nothing here is machine-specific. The same files run on a Windows laptop and
inside the Docker image, because every location is derived from the backend
directory or from the environment the container already sets.

  DB_PATH         - already set by docker-compose to /app/data/app.db.
                    Falls back to backend/app.db for a local checkout.
  TDO_EXPORT_DIR  - where fetched JSON and built workbooks go. Defaults to a
                    tdo_exports folder next to the database, which on the
                    server is inside the mounted ./data volume, so the cache
                    survives a container restart. Anything written elsewhere
                    under /app is lost on redeploy.
  TDO_DAYS        - length of the window in days. Default 90.
  TDO_END         - last day of the window: an ISO date, "today", or
                    "yesterday" (the default).
"""
import os
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
# backend/scripts/tdo_exports -> backend
BACKEND = os.path.dirname(os.path.dirname(HERE))


def db_path():
    """The live app.db. Shopify tokens live in its store_credentials table;
    the .env copy is stale and returns 401."""
    p = os.environ.get("DB_PATH") or os.path.join(BACKEND, "app.db")
    return p if os.path.isabs(p) else os.path.join(BACKEND, p)


def _base():
    return (os.environ.get("TDO_EXPORT_DIR")
            or os.path.join(os.path.dirname(db_path()), "tdo_exports"))


def data_dir(*parts):
    """A cache folder, created if missing."""
    p = os.path.join(_base(), *parts)
    os.makedirs(p, exist_ok=True)
    return p


def out_file(name):
    """Full path for a built workbook."""
    return os.path.join(data_dir("out"), name)


# ---------------------------------------------------------------- the window

SHOP_TZ = "America/Los_Angeles"


def window():
    """(start, end) ISO dates for this run.

    Rolling, so every run reaches the latest day without anyone editing a
    constant. It ends on the last COMPLETE day in the shop's timezone, because
    a day still in progress keeps changing: orders are still being placed and
    refunds still being processed, so today's figures would not reconcile
    against Shopify's own screen an hour later. Set TDO_END=today to include
    the partial day anyway, or TDO_END=2026-11-29 to pin an exact window.
    """
    days = int(os.environ.get("TDO_DAYS") or 90)
    today = datetime.now(ZoneInfo(SHOP_TZ)).date()
    raw = (os.environ.get("TDO_END") or "yesterday").strip().lower()
    if raw == "yesterday":
        end = today - timedelta(days=1)
    elif raw == "today":
        end = today
    else:
        end = date.fromisoformat(raw)
    return (end - timedelta(days=days - 1)).isoformat(), end.isoformat()


START, END = window()
DAYS = int(os.environ.get("TDO_DAYS") or 90)
TAG = "%s_%s" % (START, END)


def cache_dir(*parts):
    """A cache folder for THIS window.

    The window is part of the path on purpose. These fetchers resume by page
    number, so a cache shared between windows would hand page 0 of yesterday's
    query to today's run and silently return the wrong days.
    """
    return data_dir(TAG, *parts)


def workbook(stem):
    """Output path for a workbook, named after the window it covers."""
    return out_file("%s_%dd_%s_to_%s.xlsx" % (stem, DAYS, START, END))


def banner(what):
    print("%s | window %s -> %s (%d days, %s)" % (what, START, END, DAYS, SHOP_TZ))
