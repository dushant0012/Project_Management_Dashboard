"""PDP PROCESS images by SKU for Designer → Images → Sheet Data.

The sheet's column A holds the SKU and one column (``DESIGNER_PDP_IMAGE_COLUMN``)
holds Drive smart chips pointing at images or folders of images. A search for a
SKU returns every image behind that row's chips, at any folder depth.

Design
------
* Read with the server's service account, so no sheet connection or personal
  Google login is needed.
* The sheet index (SKUs + chip links, three API calls) refreshes in the
  background; requests are served from the last good copy (stale-while-revalidate).
* Each row's images are resolved once, keyed by a fingerprint of its links, and
  persisted in ``designer_pdp_rows`` so a restart does not re-walk Drive.
* Concurrent searches for the same row share one resolution (single-flight).
* A background warmer resolves every row after start-up, so first searches are
  answered from cache; a foreground search resolves anything still missing.
* Only files discovered here can be served, never arbitrary Drive IDs.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor, wait
from dataclasses import dataclass

import requests
from googleapiclient.errors import HttpError

from config import settings
from database import get_db
from services.google_drive_service import get_drive_service, get_file_bytes
from services.sheets import _get_service, _reset_thread_service

log = logging.getLogger(__name__)

DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder"
MAX_IMAGES_PER_LINK = 300
MAX_FOLDERS_PER_LINK = 500
SEARCH_WAIT_SECONDS = 25.0
THUMB_CACHE_BYTES = 48 * 1024 * 1024
_DRIVE_ID_RE = re.compile(r"(?:/d/|id=|/folders/)([a-zA-Z0-9_-]{20,})")
SHEETS_READ_RETRIES = 2
SHEETS_RETRY_BACKOFF_SECONDS = 1.0


# ── Pure helpers ─────────────────────────────────────────────────────────────

def normalize(text: object) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip().lower()


def is_real_image(name: str) -> bool:
    """macOS copies leave "._name" resource files next to real images; skip them."""
    return not str(name or "").startswith("._")


def find_image_column(header_row: list[object]) -> int | None:
    """Exact configured header first; otherwise one sharing its first two words."""
    target = normalize(settings.DESIGNER_PDP_IMAGE_COLUMN)
    headers = [normalize(value) for value in header_row]
    if target in headers:
        return headers.index(target)
    stem = " ".join(target.split()[:2])
    return next((index for index, header in enumerate(headers) if stem and header.startswith(stem)), None)


def column_letter(index: int) -> str:
    n, out = index + 1, ""
    while n:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def chip_links(cell: dict) -> tuple[tuple[str, str], ...]:
    """(Drive file id, mime type) for every Drive link in a cell: chips, hyperlinks, rich text."""
    found: list[tuple[str, str]] = []

    def add(url: object, mime: object = "") -> None:
        match = _DRIVE_ID_RE.search(str(url or ""))
        if match and all(existing[0] != match.group(1) for existing in found):
            found.append((match.group(1), str(mime or "")))

    add(cell.get("hyperlink"))
    for run in cell.get("chipRuns") or []:
        rich = (run.get("chip") or {}).get("richLinkProperties") or {}
        add(rich.get("uri"), rich.get("mimeType"))
    for run in cell.get("textFormatRuns") or []:
        add(((run.get("format") or {}).get("link") or {}).get("uri"))
    return tuple(found)


# ── Drive traversal ──────────────────────────────────────────────────────────

@dataclass(frozen=True)
class PdpImage:
    file_id: str
    name: str
    thumbnail_link: str = ""


def _folder_children(folder_id: str) -> list[dict]:
    """Images and subfolders directly inside one folder (all pages).

    One parent per query on purpose: an OR of several parents returns nothing
    for files shared with the service account.
    """
    drive = get_drive_service()  # thread-local client
    items: list[dict] = []
    page_token = None
    while True:
        listing = drive.files().list(
            q=f"'{folder_id}' in parents and trashed = false and (mimeType contains 'image/' or mimeType = '{DRIVE_FOLDER_MIME}')",
            fields="nextPageToken,files(id,name,mimeType,thumbnailLink)", orderBy="folder,name", pageSize=1000,
            pageToken=page_token, supportsAllDrives=True, includeItemsFromAllDrives=True,
        ).execute()
        items.extend(listing.get("files", []))
        page_token = listing.get("nextPageToken")
        if not page_token:
            return items


def folder_images(folder_id: str, pool: ThreadPoolExecutor) -> list[PdpImage]:
    """Every image under a folder at any depth, level by level, bounded and loop-safe."""
    images: list[PdpImage] = []
    visited, level = {folder_id}, [folder_id]
    while level and len(visited) <= MAX_FOLDERS_PER_LINK:
        next_level: list[str] = []
        for items in pool.map(_folder_children, level):
            for item in items:
                if item.get("mimeType") == DRIVE_FOLDER_MIME:
                    if item["id"] not in visited:
                        visited.add(item["id"])
                        next_level.append(item["id"])
                elif is_real_image(item.get("name") or ""):
                    images.append(PdpImage(item["id"], item.get("name") or item["id"], item.get("thumbnailLink") or ""))
                    if len(images) >= MAX_IMAGES_PER_LINK:
                        return images
        level = next_level
    return images


def link_images(file_id: str, mime: str, pool: ThreadPoolExecutor) -> list[PdpImage]:
    """An image link gives that image; a folder link gives everything under it."""
    try:
        if not mime:
            meta = get_drive_service().files().get(
                fileId=file_id, fields="id,name,mimeType,thumbnailLink", supportsAllDrives=True,
            ).execute()
            mime = str(meta.get("mimeType") or "")
            if mime.startswith("image/"):
                name = meta.get("name") or file_id
                return [PdpImage(file_id, name, meta.get("thumbnailLink") or "")] if is_real_image(name) else []
        if mime.startswith("image/"):
            return [PdpImage(file_id, file_id)]
        if mime == DRIVE_FOLDER_MIME:
            return folder_images(file_id, pool)
    except HttpError as exc:
        log.info("PDP: Drive link %s skipped: %s", file_id, exc)
    return []


# ── Index ────────────────────────────────────────────────────────────────────

@dataclass
class _Row:
    number: int
    sku: str
    key: str
    links: tuple[tuple[str, str], ...]
    fingerprint: str
    images: tuple[PdpImage, ...] | None = None
    resolved_at: float = 0.0


class PdpImageIndex:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._reload_lock = threading.Lock()
        self._rows: dict[int, _Row] = {}
        self._files: dict[str, PdpImage] = {}
        self._inflight: dict[int, Future] = {}
        self._loaded_at = 0.0
        self._title = settings.DESIGNER_PDP_SHEET_TAB
        self._rows_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="pdp-row")
        self._drive_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="pdp-drive")
        self._thumbs: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
        self._thumb_bytes = 0
        self._warmer: threading.Thread | None = None
        self._stopping = threading.Event()

    # schema / persistence
    @staticmethod
    def ensure_schema() -> None:
        with get_db(write=True) as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS designer_pdp_rows (
                    row_number INTEGER PRIMARY KEY,
                    fingerprint TEXT NOT NULL,
                    images TEXT NOT NULL,
                    resolved_at REAL NOT NULL
                )
            """)

    def _load_persisted(self) -> dict[int, tuple[str, tuple[PdpImage, ...], float]]:
        try:
            with get_db() as conn:
                rows = conn.execute("SELECT row_number, fingerprint, images, resolved_at FROM designer_pdp_rows").fetchall()
        except Exception:  # table missing on a partial deploy: fall back to live resolution
            return {}
        return {
            int(r["row_number"]): (r["fingerprint"], tuple(PdpImage(**image) for image in json.loads(r["images"])), float(r["resolved_at"]))
            for r in rows
        }

    @staticmethod
    def _persist(row: _Row) -> None:
        payload = json.dumps([image.__dict__ for image in row.images or ()], separators=(",", ":"))
        with get_db(write=True) as conn:
            conn.execute(
                """INSERT INTO designer_pdp_rows (row_number, fingerprint, images, resolved_at) VALUES (?, ?, ?, ?)
                   ON CONFLICT(row_number) DO UPDATE SET fingerprint = excluded.fingerprint,
                       images = excluded.images, resolved_at = excluded.resolved_at""",
                (row.number, row.fingerprint, payload, row.resolved_at),
            )

    # sheet
    @staticmethod
    def _execute_sheet_request(request):
        """Execute a Sheets request, rebuilding the client after transport errors.

        Google occasionally closes an idle TLS connection with an unexpected EOF.
        The generated client then keeps the broken httplib2 connection unless it
        is rebuilt, so retrying the same request object alone is not sufficient.
        """
        for attempt in range(SHEETS_READ_RETRIES + 1):
            try:
                return request().execute(num_retries=1)
            except HttpError as exc:
                status = int(getattr(exc.resp, "status", 0) or 0)
                if status not in (429,) and status < 500:
                    raise
                if attempt >= SHEETS_READ_RETRIES:
                    raise
            except Exception:
                if attempt >= SHEETS_READ_RETRIES:
                    raise
            _reset_thread_service()
            time.sleep(SHEETS_RETRY_BACKOFF_SECONDS * (2 ** attempt))
        raise RuntimeError("Sheets request failed after retries")

    def _read_sheet(self) -> None:
        """Three API calls: tab title, SKUs (column A), chip metadata of the image column."""
        sheet_id = settings.DESIGNER_PDP_SHEET_ID
        meta = self._execute_sheet_request(
            lambda: _get_service().spreadsheets().get(
                spreadsheetId=sheet_id, fields="sheets(properties(sheetId,title))"
            )
        )
        title = next((s["properties"]["title"] for s in meta.get("sheets", [])
                      if str(s["properties"].get("sheetId")) == str(settings.DESIGNER_PDP_SHEET_GID)), settings.DESIGNER_PDP_SHEET_TAB)
        batch = self._execute_sheet_request(
            lambda: _get_service().spreadsheets().values().batchGet(
                spreadsheetId=sheet_id,
                ranges=[f"'{title}'!1:1", f"'{title}'!A:A"],
            )
        )
        header_values, sku_values = (block.get("values", []) for block in batch.get("valueRanges", [{}, {}]))
        column = find_image_column(header_values[0] if header_values else [])
        if column is None:
            raise RuntimeError(f"Column '{settings.DESIGNER_PDP_IMAGE_COLUMN}' was not found in {title}.")
        letter = column_letter(column)
        grid = self._execute_sheet_request(
            lambda: _get_service().spreadsheets().get(
                spreadsheetId=sheet_id,
                ranges=[f"'{title}'!{letter}2:{letter}"],
                includeGridData=True,
                fields="sheets(data(rowData(values(hyperlink,chipRuns(chip(richLinkProperties(uri,mimeType))),textFormatRuns(format(link))))))",
            )
        )
        cells = [((row.get("values") or [{}])[0]) for row in (((grid.get("sheets") or [{}])[0].get("data") or [{}])[0].get("rowData") or [])]

        persisted = self._load_persisted() if not self._rows else {}
        with self._lock:
            previous, rows = self._rows, {}
            for index, value in enumerate(sku_values[1:], start=2):
                sku = str(value[0]).strip() if value else ""
                if not sku:
                    continue
                links = chip_links(cells[index - 2]) if index - 2 < len(cells) else ()
                fingerprint = hashlib.sha1(repr(links).encode()).hexdigest()
                row = _Row(index, sku, normalize(sku), links, fingerprint)
                old = previous.get(index)
                if old and old.fingerprint == fingerprint:
                    row.images, row.resolved_at = old.images, old.resolved_at
                elif index in persisted and persisted[index][0] == fingerprint:
                    _, row.images, row.resolved_at = persisted[index]
                rows[index] = row
            self._rows, self._title, self._loaded_at = rows, title, time.time()
            self._files = {image.file_id: image for row in rows.values() for image in row.images or ()}

    def _ensure_sheet(self) -> None:
        """Block only when nothing is loaded; otherwise refresh in the background."""
        stale = time.time() - self._loaded_at > settings.DESIGNER_PDP_REFRESH_SECONDS
        if self._rows and not stale:
            return
        if self._rows:
            if self._reload_lock.acquire(blocking=False):
                threading.Thread(target=self._reload_released, name="pdp-sheet-refresh", daemon=True).start()
            return
        with self._reload_lock:
            if not self._rows:
                try:
                    self._read_sheet()
                except RuntimeError:
                    raise
                except Exception as exc:  # network / Google outage on a cold start
                    log.warning("PDP: sheet load failed: %s", exc)
                    raise RuntimeError("The PDP sheet is temporarily unavailable. Please try again in a moment.") from exc

    def _reload_released(self) -> None:
        try:
            self._read_sheet()
        except Exception:
            log.exception("PDP: sheet refresh failed; serving the previous copy")
        finally:
            self._reload_lock.release()

    # rows
    def _resolve(self, number: int) -> None:
        with self._lock:
            row = self._rows.get(number)
        if row is None:
            return
        images: list[PdpImage] = []
        seen: set[str] = set()
        for file_id, mime in row.links:
            for image in link_images(file_id, mime, self._drive_pool):
                if image.file_id not in seen:
                    seen.add(image.file_id)
                    images.append(image)
        with self._lock:
            current = self._rows.get(number)
            if current is None or current.fingerprint != row.fingerprint:
                return  # the sheet changed meanwhile; the next search resolves the new links
            current.images, current.resolved_at = tuple(images), time.time()
            self._files.update({image.file_id: image for image in images})
        self._persist(current)

    def _schedule(self, number: int) -> Future:
        """Single-flight: one resolution per row, shared by every caller."""
        with self._lock:
            future = self._inflight.get(number)
            if future is None:
                future = self._rows_pool.submit(self._resolve, number)
                self._inflight[number] = future
                future.add_done_callback(lambda _f, n=number: self._inflight.pop(n, None))
            return future

    def _needs_resolution(self, row: _Row) -> bool:
        return row.images is None or time.time() - row.resolved_at > settings.DESIGNER_PDP_IMAGE_TTL_SECONDS

    # public API
    def search(self, text: str, limit: int) -> list[dict]:
        needle = normalize(text)
        if len(needle) < 2:
            return []
        self._ensure_sheet()
        with self._lock:
            ranked = sorted(
                (row for row in self._rows.values() if needle in row.key),
                key=lambda row: (0 if row.key == needle else 1 if row.key.startswith(needle) else 2, row.number),
            )[:limit]
        missing = [self._schedule(row.number) for row in ranked if row.images is None]
        for row in ranked:  # expired but present: answer now, refresh in the background
            if row.images is not None and self._needs_resolution(row):
                self._schedule(row.number)
        if missing:
            wait(missing, timeout=SEARCH_WAIT_SECONDS)
        with self._lock:
            return [
                {"fileId": image.file_id, "name": image.name, "sku": row.sku, "rowNumber": row.number, "sheetName": self._title}
                for row in (self._rows.get(r.number, r) for r in ranked) for image in row.images or ()
            ]

    def image(self, file_id: str) -> PdpImage | None:
        """Loads the index first, so images keep working right after a restart."""
        try:
            self._ensure_sheet()
        except RuntimeError:
            pass  # sheet unavailable: fall back to what is already known
        with self._lock:
            return self._files.get(file_id)

    def thumbnail(self, image: PdpImage) -> tuple[bytes, str]:
        """~600px preview from Drive's thumbnail link, LRU-cached; full image as a fallback."""
        with self._lock:
            cached = self._thumbs.get(image.file_id)
            if cached:
                self._thumbs.move_to_end(image.file_id)
                return cached
        link = image.thumbnail_link
        for attempt in range(2):
            if link:
                try:
                    response = requests.get(re.sub(r"=s\d+$", "=s600", link), timeout=20)
                    if response.ok:
                        result = (response.content, response.headers.get("content-type", "image/jpeg"))
                        self._remember_thumb(image.file_id, result)
                        return result
                except requests.RequestException:
                    pass
            if attempt == 0:  # links expire; ask Drive for a fresh one once
                try:
                    link = str(get_drive_service().files().get(
                        fileId=image.file_id, fields="thumbnailLink", supportsAllDrives=True,
                    ).execute().get("thumbnailLink") or "")
                except HttpError:
                    link = ""
        return self.content(image)

    def _remember_thumb(self, file_id: str, value: tuple[bytes, str]) -> None:
        with self._lock:
            self._thumbs[file_id] = value
            self._thumb_bytes += len(value[0])
            while self._thumb_bytes > THUMB_CACHE_BYTES and self._thumbs:
                _, (old, _mime) = self._thumbs.popitem(last=False)
                self._thumb_bytes -= len(old)

    @staticmethod
    def content(image: PdpImage) -> tuple[bytes, str]:
        return get_file_bytes(image.file_id, service=get_drive_service())

    # warm-up
    def start_warmer(self) -> None:
        """Load the sheet and resolve every row in the background, then keep it fresh."""
        if not settings.DESIGNER_PDP_SHEET_ID or self._warmer is not None:
            return
        self._warmer = threading.Thread(target=self._warm_forever, name="pdp-warmer", daemon=True)
        self._warmer.start()

    def stop(self) -> None:
        """Called on shutdown: stop the warmer and drop queued work so the process exits promptly."""
        self._stopping.set()
        self._rows_pool.shutdown(wait=False, cancel_futures=True)
        self._drive_pool.shutdown(wait=False, cancel_futures=True)

    def _warm_forever(self) -> None:
        while not self._stopping.is_set():
            try:
                with self._reload_lock:
                    self._read_sheet()
                with self._lock:
                    due = [row.number for row in self._rows.values() if self._needs_resolution(row)]
                for start in range(0, len(due), 4):  # gentle on Drive quota
                    if self._stopping.is_set():
                        return
                    wait([self._schedule(number) for number in due[start:start + 4]])
                log.info("PDP: index warm (%d rows, %d rows refreshed)", len(self._rows), len(due))
            except RuntimeError as exc:
                if "shutdown" in str(exc):
                    return  # interpreter or worker pools are stopping
                log.exception("PDP: warm-up pass failed")
            except Exception:
                log.exception("PDP: warm-up pass failed")
            self._stopping.wait(settings.DESIGNER_PDP_REFRESH_SECONDS)


pdp_index = PdpImageIndex()
