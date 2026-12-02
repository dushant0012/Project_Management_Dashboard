"""
Google Sheets service — reads/writes via Google Sheets API v4.
Supports service account JSON (preferred) or OAuth2 (credentials.json + token.json).

Thread-safety + resilience notes
--------------------------------
googleapiclient's default transport (httplib2) is NOT thread-safe. FastAPI
serves sync endpoints from a threadpool, so a single shared service object
gets its sockets corrupted under concurrent requests — that's the classic
"'NoneType' object has no attribute 'close'" / "[WinError 10054] connection
forcibly closed" pair. We therefore:

  1. cache *credentials* globally (safe), but build one service PER THREAD
     (threading.local), each with its own HTTP connection pool;
  2. give every HTTP call a hard socket timeout (no more requests hanging
     until the frontend gives up);
  3. retry transient failures with exponential backoff (num_retries);
  4. offer read_sheet_cached(): a short-TTL in-process cache that also
     serves stale data when Google errors out, so dashboards keep working.
"""
import hashlib
import json
import os
import re
import threading
import time
from pathlib import Path
from pathlib import Path
from typing import Optional
from googleapiclient.discovery import build

from config import settings

SCOPES = [
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/drive"
]

# Hard socket timeout for every single Google API call (seconds).
# Sized so the WORST CASE total (attempts × timeout + one rebuilt-connection
# retry) always finishes well before the frontend's 120s request limit:
#   first try:  (NUM_RETRIES+1) × 20s = 60s
#   rebuilt:    2 × 20s              = 40s   → ≤100s total
HTTP_TIMEOUT = 20
# Automatic retries with exponential backoff on transient errors (5xx, socket)
NUM_RETRIES = 2
# Retries allowed on the second (rebuilt-connection) attempt
REBUILD_RETRIES = 1

_credentials = None
_credentials_lock = threading.Lock()
_thread_local = threading.local()


def _token_has_required_scopes(token_path: Path) -> bool:
    try:
        with open(token_path) as f:
            data = json.load(f)
    except Exception:
        return True

    token_scopes = set(data.get("scopes") or [])
    required_scopes = set(SCOPES)
    return not token_scopes or required_scopes.issubset(token_scopes)


def _get_credentials():
    """Load Google credentials once (thread-safe, cached globally)."""
    global _credentials
    if _credentials is not None:
        return _credentials

    with _credentials_lock:
        if _credentials is not None:
            return _credentials
        _credentials = _load_credentials()
        return _credentials


def _load_credentials():
    credentials = None

    # ── 1. Try service account first (best for servers / Hostinger) ──
    sa_json = settings.GOOGLE_SERVICE_ACCOUNT_JSON
    if sa_json:
        from google.oauth2 import service_account as sa_mod
        try:
            if sa_json.strip().startswith("{"):
                # Inline JSON string in env var
                info = json.loads(sa_json)
            else:
                # Path to a .json file
                sa_path = Path(sa_json)
                if sa_path.exists():
                    with open(sa_path) as f:
                        info = json.load(f)
                else:
                    info = None
                    print(f"[Sheets] Service account file not found: {sa_json}")

            if info:
                credentials = sa_mod.Credentials.from_service_account_info(info, scopes=SCOPES)
                print(f"[Sheets] Using service account: {info.get('client_email', '?')}")
        except Exception as e:
            print(f"[Sheets] Service account load failed: {e} - trying OAuth2 next")

    # ── 2. Fallback: OAuth2 (credentials.json + token.json) ──────
    if credentials is None:
        token_path = Path(settings.GOOGLE_SHEETS_TOKEN_JSON)
        creds_path = Path(settings.GOOGLE_CREDENTIALS_JSON)

        if token_path.exists():
            from google.oauth2.credentials import Credentials
            from google.auth.transport.requests import Request

            if not _token_has_required_scopes(token_path):
                print(f"[Sheets] Ignoring OAuth2 token with incompatible scopes: {token_path}")
            else:
                credentials = Credentials.from_authorized_user_file(str(token_path), SCOPES)

                # Refresh if expired
                if credentials and credentials.expired and credentials.refresh_token:
                    try:
                        credentials.refresh(Request())
                        with open(token_path, "w") as f:
                            f.write(credentials.to_json())
                    except Exception as e:
                        print(f"[Sheets] OAuth2 token refresh failed: {e}")
                        credentials = None

        # If no valid token but credentials.json exists, optionally run a
        # one-time local auth flow. Disabled by default so server startup and
        # background sync never hang waiting for browser authorization.
        if credentials is None and creds_path.exists():
            if not settings.GOOGLE_ALLOW_LOCAL_OAUTH:
                raise RuntimeError(
                    f"No valid Google Sheets OAuth token found at {token_path}. "
                    "Create one with GOOGLE_ALLOW_LOCAL_OAUTH=true in a local one-off run, "
                    "or configure GOOGLE_SERVICE_ACCOUNT_JSON."
                )

            from google_auth_oauthlib.flow import InstalledAppFlow

            flow = InstalledAppFlow.from_client_secrets_file(str(creds_path), SCOPES)
            credentials = flow.run_local_server(port=0)
            with open(token_path, "w") as f:
                f.write(credentials.to_json())

    if credentials is None:
        raise RuntimeError(
            "No Google credentials found.\n"
            "Option A: Set GOOGLE_SERVICE_ACCOUNT_JSON=path/to/service_account.json in .env\n"
            "Option B: Place credentials.json + sheets_token.json in the backend/ directory"
        )

    return credentials


def _get_service():
    """Return a Sheets API service bound to the CURRENT thread.

    Each thread gets its own service (and thus its own httplib2 connection
    pool with a socket timeout), which eliminates the cross-thread socket
    corruption behind "'NoneType' object has no attribute 'close'" and
    "[WinError 10054] connection forcibly closed" errors.
    """
    service = getattr(_thread_local, "service", None)
    if service is not None:
        return service

    credentials = _get_credentials()
    try:
        import httplib2
        import google_auth_httplib2
        authed_http = google_auth_httplib2.AuthorizedHttp(
            credentials, http=httplib2.Http(timeout=HTTP_TIMEOUT)
        )
        service = build("sheets", "v4", http=authed_http, cache_discovery=False)
    except ImportError:
        # Fallback: no explicit timeout transport available
        service = build("sheets", "v4", credentials=credentials, cache_discovery=False)

    _thread_local.service = service
    return service


def _reset_thread_service():
    """Drop this thread's service so the next call rebuilds a fresh connection."""
    _thread_local.service = None


def read_sheet(spreadsheet_id: str, range_name: str, *, value_render_option: str | None = None) -> list[list[str]]:
    """Read values from a sheet range. Returns list of rows (each row is list of strings)."""
    render_options = {"valueRenderOption": value_render_option} if value_render_option is not None else {}
    try:
        service = _get_service()
        result = service.spreadsheets().values().get(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            **render_options,
        ).execute(num_retries=NUM_RETRIES)
        return result.get("values", [])
    except Exception:
        # Connection may be broken (e.g. remote host closed it while idle).
        # Rebuild this thread's client once and retry before giving up.
        _reset_thread_service()
        service = _get_service()
        result = service.spreadsheets().values().get(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            **render_options,
        ).execute(num_retries=REBUILD_RETRIES)
        return result.get("values", [])


def read_sheet_formatted_cells(spreadsheet_id: str, range_name: str) -> list[list[dict]]:
    """Read the displayed text and hyperlink of each cell in a single range."""
    def fetch(retries: int):
        return _get_service().spreadsheets().get(
            spreadsheetId=spreadsheet_id,
            ranges=[range_name],
            fields="sheets(data(rowData(values(formattedValue,hyperlink))))",
        ).execute(num_retries=retries)

    try:
        result = fetch(NUM_RETRIES)
    except Exception:
        _reset_thread_service()
        result = fetch(REBUILD_RETRIES)
    return [row.get("values", []) for sheet in result.get("sheets", [])
            for grid in sheet.get("data", []) for row in grid.get("rowData", [])]


# ── Short-TTL read cache with stale-on-error fallback ──────────────
# { cache_key: (values, fresh_until, stored_at) }
_read_cache: dict[str, tuple[list[list[str]], float, float]] = {}
_read_cache_lock = threading.Lock()
_refreshing: set[str] = set()              # keys with a background refresh in flight
_inflight: dict[str, dict] = {}            # one Google read shared by every waiter
_cache_generation: dict[str, int] = {}     # bumped by invalidate_read_cache
DEFAULT_READ_TTL = 60          # serve cached data for up to 60s
STALE_MAX_AGE = 60 * 60 * 6    # on Google errors, serve stale up to 6h old
_DISK_CACHE = Path(__file__).resolve().parent.parent / ".cache" / "sheets"


def _disk_key_ok(spreadsheet_id: str) -> bool:
    """Real sheet ids are long. Tests use short ids and must not read leftover files."""
    # A saved copy predating an edit must not repopulate an invalidated cache.
    return len(spreadsheet_id) >= 20 and _cache_generation.get(spreadsheet_id, 0) == 0


def _disk_path(key: str) -> Path:
    return _DISK_CACHE / f"{hashlib.sha256(key.encode()).hexdigest()}.json"


def _load_disk(key: str) -> list[list[str]] | None:
    try:
        payload = json.loads(_disk_path(key).read_text(encoding="utf-8"))
    except Exception:
        return None
    values = payload.get("values") if isinstance(payload, dict) else None
    return values if isinstance(values, list) else None


def _save_disk(key: str, values: list[list[str]]) -> None:
    try:
        path = _disk_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"values": values}), encoding="utf-8")
        tmp.replace(path)
    except Exception as exc:
        print(f"[Sheets] Could not persist {key}: {exc}")


def read_sheet_cached(
    spreadsheet_id: str,
    range_name: str,
    ttl: int = DEFAULT_READ_TTL,
    force_refresh: bool = False,
) -> list[list[str]]:
    """read_sheet() with an in-process TTL cache.

    - Fresh cache hit  → returned instantly (no Google round-trip).
    - Expired hit      → the cached copy is returned instantly and ONE background
                         thread re-reads Google (stale-while-revalidate). A Google
                         read takes 5-15s; making the next visitor wait for it is
                         what made dashboards "randomly" slow every few minutes.
    - Disk hit        → last saved copy is returned instantly (a new browser has
                         no local cache, and a restarted process has no memory
                         cache) and Google is re-read in the background.
    - Miss / forced    → fetched from Google synchronously. Waiters share that read.
    - Google API error → stale cached copy served (up to STALE_MAX_AGE)
                         so a flaky connection never blanks the dashboard.
    """
    key = f"{spreadsheet_id}::{range_name}"
    now = time.monotonic()
    entry = None

    if not force_refresh:
        with _read_cache_lock:
            entry = _read_cache.get(key)
            if entry and now >= entry[1] and (now - entry[2]) < STALE_MAX_AGE and key not in _refreshing:
                _refreshing.add(key)
                threading.Thread(target=_refresh_in_background, args=(spreadsheet_id, range_name, ttl, key),
                                 daemon=True).start()
        if entry and (now < entry[1] or (now - entry[2]) < STALE_MAX_AGE):
            return entry[0]
        if _disk_key_ok(spreadsheet_id):
            disk = _load_disk(key)
            if disk is not None:
                with _read_cache_lock:
                    _read_cache[key] = (disk, now + ttl, now)
                    if key not in _refreshing:
                        _refreshing.add(key)
                        threading.Thread(target=_refresh_in_background, args=(spreadsheet_id, range_name, ttl, key),
                                         daemon=True).start()
                return disk

    return _fetch_and_store(spreadsheet_id, range_name, ttl, key)


def _fetch_and_store(spreadsheet_id: str, range_name: str, ttl: int, key: str) -> list[list[str]]:
    with _read_cache_lock:
        flight = _inflight.get(key)
        generation = _cache_generation.get(spreadsheet_id, 0)
        if flight is not None and flight["generation"] != generation:
            flight = None
        if flight is not None:
            owner = False
        else:
            flight = {"event": threading.Event(), "values": None, "error": None,
                      "generation": generation}
            _inflight[key] = flight
            owner = True
    if not owner:
        flight["event"].wait(120)
        if flight["values"] is not None:
            return flight["values"]
        if flight["error"] is not None:
            raise flight["error"]
        raise RuntimeError(f"Sheet read failed for {range_name}")

    started = time.monotonic()
    try:
        values = read_sheet(spreadsheet_id, range_name)
    except Exception as exc:
        with _read_cache_lock:
            entry = _read_cache.get(key)
        if entry and (started - entry[2]) < STALE_MAX_AGE:
            print(f"[Sheets] Serving stale cache for {range_name} after fetch error")
            flight["values"] = entry[0]
            return entry[0]
        disk = _load_disk(key) if _disk_key_ok(spreadsheet_id) else None
        if disk is not None:
            print(f"[Sheets] Serving saved copy for {range_name} after fetch error")
            flight["values"] = disk
            return disk
        flight["error"] = exc
        raise
    else:
        with _read_cache_lock:
            # A write invalidated this spreadsheet while we were reading: our values may
            # predate it, so do not cache them (the caller still gets them once).
            if _cache_generation.get(spreadsheet_id, 0) == generation:
                _read_cache[key] = (values, started + ttl, started)
                persist = True
            else:
                persist = False
        if persist and _disk_key_ok(spreadsheet_id):
            _save_disk(key, values)
        flight["values"] = values
        return values
    finally:
        flight["event"].set()
        with _read_cache_lock:
            if _inflight.get(key) is flight:
                _inflight.pop(key, None)


def _refresh_in_background(spreadsheet_id: str, range_name: str, ttl: int, key: str) -> None:
    try:
        _fetch_and_store(spreadsheet_id, range_name, ttl, key)
    except Exception as exc:
        print(f"[Sheets] Background refresh failed for {range_name}: {exc}")
    finally:
        with _read_cache_lock:
            _refreshing.discard(key)


def invalidate_read_cache(spreadsheet_id: str):
    """Drop all cached ranges for a spreadsheet (call after writes)."""
    prefix = f"{spreadsheet_id}::"
    with _read_cache_lock:
        _cache_generation[spreadsheet_id] = _cache_generation.get(spreadsheet_id, 0) + 1
        for k in [k for k in _read_cache if k.startswith(prefix)]:
            _read_cache.pop(k, None)


def read_sheet_as_dicts(spreadsheet_id: str, sheet_name: str) -> tuple[list[str], list[dict]]:
    """Read a sheet tab and return (headers, rows_as_dicts)."""
    raw = read_sheet(spreadsheet_id, sheet_name)
    if len(raw) < 2:
        return [], []
    headers = raw[0]
    rows = []
    for row in raw[1:]:
        d = {}
        for i, h in enumerate(headers):
            d[h] = row[i] if i < len(row) else ""
        rows.append(d)
    return headers, rows


def write_sheet(
    spreadsheet_id: str,
    range_name: str,
    values: list[list[str]],
    value_input_option: str = "USER_ENTERED",
):
    """Write values to a sheet range.

    ``USER_ENTERED`` remains the default for backwards compatibility. Callers
    accepting arbitrary user-authored text can opt into ``RAW`` so values that
    begin with ``=`` are stored as text instead of being evaluated as formulas.
    """
    body = {"range": range_name, "majorDimension": "ROWS", "values": values}
    try:
        service = _get_service()
        service.spreadsheets().values().update(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            valueInputOption=value_input_option,
            body=body,
        ).execute(num_retries=NUM_RETRIES)
    except Exception:
        _reset_thread_service()
        service = _get_service()
        service.spreadsheets().values().update(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            valueInputOption=value_input_option,
            body=body,
        ).execute(num_retries=REBUILD_RETRIES)
    # Writes change sheet content — drop cached reads so the next
    # fetch reflects the update immediately.
    invalidate_read_cache(spreadsheet_id)


def append_sheet_rows(
    spreadsheet_id: str,
    range_name: str,
    values: list[list[str]],
    value_input_option: str = "USER_ENTERED",
    retry_on_error: bool = True,
) -> dict:
    """Append rows after the range's current logical table.

    INSERT_ROWS lets Sheets choose and return the final row positions while
    preserving existing content. The default input mode remains compatible with
    write_sheet; callers handling arbitrary text can opt into RAW.
    """
    if not values:
        return {}

    body = {"majorDimension": "ROWS", "values": values}
    try:
        service = _get_service()
        result = service.spreadsheets().values().append(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            valueInputOption=value_input_option,
            insertDataOption="INSERT_ROWS",
            body=body,
        ).execute(num_retries=NUM_RETRIES if retry_on_error else 0)
    except Exception:
        if not retry_on_error:
            raise
        _reset_thread_service()
        service = _get_service()
        result = service.spreadsheets().values().append(
            spreadsheetId=spreadsheet_id,
            range=range_name,
            valueInputOption=value_input_option,
            insertDataOption="INSERT_ROWS",
            body=body,
        ).execute(num_retries=REBUILD_RETRIES)

    invalidate_read_cache(spreadsheet_id)
    return result


def add_sheet_tab(spreadsheet_id: str, title: str) -> Optional[int]:
    """Create a new worksheet/tab in a spreadsheet. Returns the new sheetId."""
    service = _get_service()
    body = {"requests": [{"addSheet": {"properties": {"title": title}}}]}
    resp = service.spreadsheets().batchUpdate(
        spreadsheetId=spreadsheet_id, body=body
    ).execute(num_retries=NUM_RETRIES)
    # New tab changes spreadsheet metadata — drop caches
    _sheets_metadata_cache.pop(spreadsheet_id, None)
    invalidate_read_cache(spreadsheet_id)
    try:
        return resp["replies"][0]["addSheet"]["properties"]["sheetId"]
    except Exception:
        return None


def batch_update(spreadsheet_id: str, requests: list, *, retry_on_error: bool = True):
    """Run arbitrary spreadsheets.batchUpdate requests (formatting, filters…)."""
    service = _get_service()
    service.spreadsheets().batchUpdate(
        spreadsheetId=spreadsheet_id, body={"requests": requests}
    ).execute(num_retries=NUM_RETRIES if retry_on_error else 0)
    invalidate_read_cache(spreadsheet_id)


def parse_num(val: Optional[str]) -> Optional[float]:
    if not val or val.strip() in ("", "N/A", "-", "--"):
        return None
    cleaned = re.sub(r"[%,]", "", val.strip())
    try:
        return float(cleaned)
    except ValueError:
        return None


def parse_int(val: Optional[str]) -> Optional[int]:
    n = parse_num(val)
    return int(n) if n is not None else None


VENDOR_PREFIX_MAP = {
    "CD": "Cinderella Divine",
    "CC": "Cinderella Couture",
    "JU": "Juliet",
    "MO": "Morilee",
    "LA": "Lara",
    "CH": "Chic",
    "EL": "Elizabeth",
    "GL": "Glitter",
    "DQ": "DQ",
}


def extract_vendor(style: str) -> str:
    prefix = re.sub(r"[^a-zA-Z]", "", style)[:2].upper()
    return VENDOR_PREFIX_MAP.get(prefix, "Other")


# In-process cache for spreadsheet sheets metadata: { spreadsheet_id: (sheets_list, expires_at) }
_sheets_metadata_cache: dict[str, tuple[list[dict], float]] = {}
_METADATA_TTL = 300  # 5 minutes


def get_spreadsheet_sheets_metadata(spreadsheet_id: str, force_refresh: bool = False) -> list[dict]:
    """Fetch sheet properties/metadata list for a spreadsheet (cached for 5 mins)."""
    now = time.monotonic()
    cached = _sheets_metadata_cache.get(spreadsheet_id)
    if cached and not force_refresh and now < cached[1]:
        return cached[0]

    try:
        service = _get_service()
        spreadsheet = service.spreadsheets().get(spreadsheetId=spreadsheet_id).execute(num_retries=NUM_RETRIES)
        sheets = spreadsheet.get("sheets", [])
        _sheets_metadata_cache[spreadsheet_id] = (sheets, now + _METADATA_TTL)
        return sheets
    except Exception as e:
        print(f"[Sheets] Failed to get spreadsheet metadata: {e}")
        if cached:
            return cached[0]
        return []


_validation_cache: dict[str, tuple[dict[int, dict], float]] = {}
_validation_cache_lock = threading.Lock()
_VALIDATION_TTL = 300  # 5 minutes


def get_data_validations(
    spreadsheet_id: str,
    range_a1: str,
    *,
    force_refresh: bool = False,
) -> dict[int, dict]:
    """Per-column data-validation rules for a small slice of a tab.

    Returns ``{column_offset: {"type": str, "values": [str, ...]}}`` where the
    offset is relative to the first column of ``range_a1``.

    Only the handful of rows in ``range_a1`` are requested. Reading one rule per
    column is a question about the *columns*, so pulling grid data for the whole
    tab to answer it would download every cell in the sheet to look at a dozen.
    Rules are read per row because a tab can carry a rule on some rows and not
    others; the first row that has one for a column wins.

    Cached for 5 minutes, matching the metadata cache: validation lists are
    edited by hand every so often, not per request.
    """
    key = f"{spreadsheet_id}::{range_a1}"
    now = time.monotonic()
    if not force_refresh:
        with _validation_cache_lock:
            cached = _validation_cache.get(key)
            if cached and now < cached[1]:
                return cached[0]

    rules: dict[int, dict] = {}
    try:
        service = _get_service()
        response = (
            service.spreadsheets()
            .get(
                spreadsheetId=spreadsheet_id,
                ranges=[range_a1],
                includeGridData=True,
                # Without this field mask the call returns every cell's full
                # format block, which is orders of magnitude more payload.
                fields="sheets/data/rowData/values/dataValidation",
            )
            .execute(num_retries=NUM_RETRIES)
        )
        for sheet in response.get("sheets", []):
            for data in sheet.get("data", []):
                for row in data.get("rowData", []):
                    for offset, cell in enumerate(row.get("values", [])):
                        if offset in rules:
                            continue
                        condition = (cell.get("dataValidation") or {}).get("condition") or {}
                        rule_type = condition.get("type")
                        if not rule_type:
                            continue
                        rules[offset] = {
                            "type": rule_type,
                            "values": [
                                str(item.get("userEnteredValue", "")).strip()
                                for item in condition.get("values", [])
                                if str(item.get("userEnteredValue", "")).strip()
                            ],
                        }
    except Exception as e:
        print(f"[Sheets] Failed to read data validations for {range_a1}: {e}")
        with _validation_cache_lock:
            cached = _validation_cache.get(key)
        # Stale rules beat no rules: losing them would silently turn every
        # dropdown in the caller back into plain text.
        return cached[0] if cached else {}

    with _validation_cache_lock:
        _validation_cache[key] = (rules, now + _VALIDATION_TTL)
    return rules


def get_sheet_id_by_title(spreadsheet_id: str, title: str) -> Optional[int]:
    """Resolve a sheet title (tab name) to its sheetId (gid)."""
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id)
    for sheet in sheets:
        props = sheet.get("properties", {})
        if props.get("title") == title:
            return props.get("sheetId")
    return None


def get_sheet_title_by_gid(spreadsheet_id: str, gid: int) -> Optional[str]:
    """Resolve a GID (sheetId) to its sheet title (tab name)."""
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id)
    for sheet in sheets:
        properties = sheet.get("properties", {})
        if properties.get("sheetId") == gid:
            return properties.get("title")
    return None


def get_sheet_titles(spreadsheet_id: str, force_refresh: bool = False) -> list[str]:
    """Return all worksheet/tab titles for a spreadsheet."""
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=force_refresh)
    return [
        sheet.get("properties", {}).get("title", "")
        for sheet in sheets
        if sheet.get("properties", {}).get("title")
    ]


def read_sheet_ranges(spreadsheet_id: str, ranges: list[str], *, value_render_option: str | None = None) -> dict[str, list[list]]:
    """Read several A1 ranges in one Sheets API batch request.

    value_render_option="UNFORMATTED_VALUE" returns real dates as serial numbers,
    which keeps them apart from dates a bot typed as text.
    """
    if not ranges:
        return {}
    options = {"valueRenderOption": value_render_option} if value_render_option is not None else {}
    try:
        response = _get_service().spreadsheets().values().batchGet(
            spreadsheetId=spreadsheet_id, ranges=ranges, **options,
        ).execute(num_retries=NUM_RETRIES)
    except Exception:
        # Same recovery as read_sheet(): an idle connection may have been dropped.
        _reset_thread_service()
        response = _get_service().spreadsheets().values().batchGet(
            spreadsheetId=spreadsheet_id, ranges=ranges, **options,
        ).execute(num_retries=REBUILD_RETRIES)
    value_ranges = response.get("valueRanges", [])
    return {
        requested: (value_ranges[index].get("values", []) if index < len(value_ranges) else [])
        for index, requested in enumerate(ranges)
    }


def _get_drive_service():
    credentials = _get_credentials()
    try:
        import httplib2
        import google_auth_httplib2
        authed_http = google_auth_httplib2.AuthorizedHttp(
            credentials, http=httplib2.Http(timeout=HTTP_TIMEOUT)
        )
        return build("drive", "v3", http=authed_http, cache_discovery=False)
    except ImportError:
        return build("drive", "v3", credentials=credentials, cache_discovery=False)


def get_sheet_permissions(spreadsheet_id: str) -> dict:
    """Fetch permissions and service account edit access for the given spreadsheet using Drive API v3.

    Returns a dict:
      {
        "permissions": [{"id": "permId", "email": "user@example.com", "role": "viewer" | "editor" | "owner"}],
        "service_account_email": "tdo-ops@email-agent-491107.iam.gserviceaccount.com",
        "has_edit_access": bool,
        "service_account_role": "editor" | "viewer" | "none",
        "error": str | None
      }
    """
    credentials = _get_credentials()
    sa_email = getattr(credentials, "service_account_email", None) or "tdo-ops@email-agent-491107.iam.gserviceaccount.com"
    target_sa = sa_email.lower().strip()

    drive_service = _get_drive_service()

    try:
        results = drive_service.permissions().list(
            fileId=spreadsheet_id,
            fields="permissions(id,emailAddress,role,type)",
            supportsAllDrives=True
        ).execute(num_retries=NUM_RETRIES)
    except Exception as e:
        print(f"[Sheets] Service account permission check failed for {spreadsheet_id}: {e}")
        return {
            "permissions": [],
            "service_account_email": sa_email,
            "has_edit_access": False,
            "service_account_role": "none",
            "error": f"The service account does not have access to this Google Sheet. Please grant Editor access to {sa_email}."
        }

    permissions = []
    sa_status = "not_added"
    sa_has_edit_access = False

    for perm in results.get("permissions", []):
        perm_id = perm.get("id")
        email = perm.get("emailAddress", "")
        role = perm.get("role", "")

        norm_email = email.lower().strip() if email else ""

        # Explicit service account email check (ignoring general link access)
        if norm_email == target_sa:
            if role in ["owner", "writer"]:
                sa_status = "editor"
                sa_has_edit_access = True
            elif role in ["reader", "commenter"]:
                sa_status = "viewer_only"
                sa_has_edit_access = False

        if email and role:
            our_role = "viewer"
            if role in ["owner"]:
                our_role = "owner"
            elif role in ["writer"]:
                our_role = "editor"
            elif role in ["reader", "commenter"]:
                our_role = "viewer"
            permissions.append({
                "id": perm_id,
                "email": email,
                "role": our_role
            })

    if sa_status == "not_added":
        error_msg = f"Service account email ({sa_email}) is not added to this Google Sheet. Please share the sheet with Editor access."
    elif sa_status == "viewer_only":
        error_msg = f"Service account ({sa_email}) currently has Viewer access only. Please change permission to Editor in Google Sheets."
    else:
        error_msg = None

    return {
        "permissions": permissions,
        "service_account_email": sa_email,
        "has_edit_access": sa_has_edit_access,
        "service_account_role": sa_status,
        "sa_status": sa_status,
        "error": error_msg
    }


def add_sheet_permission(spreadsheet_id: str, email: str, role: str) -> dict:
    """Add a new user permission to a Google Sheet via Drive API."""
    drive_service = _get_drive_service()
    drive_role = "writer" if role == "editor" else "reader"
    body = {
        "type": "user",
        "role": drive_role,
        "emailAddress": email.strip().lower(),
    }
    perm = drive_service.permissions().create(
        fileId=spreadsheet_id,
        body=body,
        fields="id,emailAddress,role",
        supportsAllDrives=True,
        sendNotificationEmail=False,
    ).execute(num_retries=NUM_RETRIES)
    return perm


def update_sheet_permission(spreadsheet_id: str, permission_id: str, role: str) -> dict:
    """Update existing user role on a Google Sheet via Drive API."""
    drive_service = _get_drive_service()
    drive_role = "writer" if role == "editor" else "reader"
    body = {"role": drive_role}
    perm = drive_service.permissions().update(
        fileId=spreadsheet_id,
        permissionId=permission_id,
        body=body,
        fields="id,emailAddress,role",
        supportsAllDrives=True,
    ).execute(num_retries=NUM_RETRIES)
    return perm


def remove_sheet_permission(spreadsheet_id: str, permission_id: str) -> bool:
    """Remove a user permission from a Google Sheet via Drive API."""
    drive_service = _get_drive_service()
    drive_service.permissions().delete(
        fileId=spreadsheet_id,
        permissionId=permission_id,
        supportsAllDrives=True,
    ).execute(num_retries=NUM_RETRIES)
    return True


def batch_write_cells(
    spreadsheet_id: str,
    updates: list[dict],
    value_input_option: str = "USER_ENTERED",
    retry_on_error: bool = True,
):
    """Write multiple ranges in a single batch request."""
    body = {"valueInputOption": value_input_option, "data": updates}
    try:
        service = _get_service()
        service.spreadsheets().values().batchUpdate(
            spreadsheetId=spreadsheet_id,
            body=body,
        ).execute(num_retries=NUM_RETRIES if retry_on_error else 0)
    except Exception:
        if not retry_on_error:
            raise
        _reset_thread_service()
        service = _get_service()
        service.spreadsheets().values().batchUpdate(
            spreadsheetId=spreadsheet_id,
            body=body,
        ).execute(num_retries=REBUILD_RETRIES)
    invalidate_read_cache(spreadsheet_id)


