"""
ShipStation OOS tagged shipments — scheduled sync service.
Fetches all NON-CANCELLED pages from /v2/shipments?tag=Out of Stock Item.
- No date cutoff — fetches full history
- Excludes cancelled shipments (98.5% of total, no operational value)
- Derives vendor from SKU prefix or item name (for numeric SKUs)
- Publish a complete snapshot in one short transaction, off the event loop
"""
from __future__ import annotations

import os
import re
import sqlite3
import asyncio
from datetime import datetime, timezone

import httpx

from config import settings

SHIPSTATION_API_KEY = settings.SHIPSTATION_API_KEY
SHIPSTATION_BASE = "https://api.shipstation.com/v2"
TAG_NAME = "Out of Stock Item"
EXCLUDE_STATUSES = {"cancelled"}
DB_PATH = None  # set by caller or defaults to app.db

# ---------------------------------------------------------------------------
# SKU prefix → Vendor mapping (verified from real 88 active OOS shipments)
# Longer prefixes must come first so they match before shorter ones
# ---------------------------------------------------------------------------
_PREFIX_MAP: list[tuple[str, str]] = [
    # Tadashi Shoji
    ("TSHAWI", "Tadashi Shoji"),
    ("TSHBOS", "Tadashi Shoji"),
    ("TSHCHU", "Tadashi Shoji"),
    ("TSHCIM", "Tadashi Shoji"),
    ("TSHCHR", "Tadashi Shoji"),
    ("TSHYV",  "Tadashi Shoji"),
    # Cinderella Divine / LaDivine (longer CD variants first)
    ("CDCC",   "Cinderella Divine / LaDivine"),
    ("CDCM",   "Cinderella Divine / LaDivine"),
    ("CDBD",   "Cinderella Divine / LaDivine"),
    ("CDKV",   "Cinderella Divine / LaDivine"),
    ("CDCJ",   "Cinderella Divine / LaDivine"),
    ("CDAB",   "Cinderella Divine / LaDivine"),
    ("CDJ",    "Cinderella Divine / LaDivine"),
    ("CDS",    "Cinderella Divine / LaDivine"),
    ("CDT",    "Cinderella Divine / LaDivine"),
    ("CDA",    "Cinderella Divine / LaDivine"),
    ("CD",     "Cinderella Divine / LaDivine"),
    # Flying Tomato
    ("FTID",   "Flying Tomato"),
    ("FTFD",   "Flying Tomato"),
    # Impression / Marina / Adrianna Papell (through IM distributor)
    ("IM-AP",  "Adrianna Papell"),
    ("IM-AD",  "Adrianna Papell"),
    ("IM-J",   "Impression Bridal"),
    ("IM",     "Impression / Marina"),
    # Nox Anabel
    ("NXJQ",   "Nox Anabel"),
    ("NXC",    "Nox Anabel"),
    ("NXE",    "Nox Anabel"),
    ("NXQ",    "Nox Anabel"),
    ("NXR",    "Nox Anabel"),
    ("NXK",    "Nox Anabel"),
    ("NXH",    "Nox Anabel"),
    ("NXD",    "Nox Anabel"),
    ("NXF",    "Nox Anabel"),
    ("NXT",    "Nox Anabel"),
    # Juliet
    ("JUJT",   "Juliet"),
    ("JU",     "Juliet"),
    # Jovani
    ("JVN",    "JVN by Jovani"),
    # May Queen
    ("MQRQ",   "May Queen"),
    ("MQLK",   "May Queen"),
    ("MQ",     "May Queen"),
    # Marsoni
    ("MV",     "Marsoni"),
    # Alex Evenings / R&M Richards / SL Fashions (D- prefix = drop-shipped)
    ("D-AE",   "Alex Evenings"),
    ("D-RM",   "R&M Richards"),
    ("D-SL",   "SL Fashions"),
    # SL Fashions direct
    ("SLSBR",  "SL Fashions"),
    ("SL",     "SL Fashions"),
    # R&M Richards direct
    ("RM",     "R&M Richards"),
    # Scala
    ("SCA",    "Scala"),
    ("SC",     "Scala"),
    # Adrianna Papell direct
    ("S-AP",   "Adrianna Papell"),
    ("NY-AP",  "Adrianna Papell"),
    ("AP",     "Adrianna Papell"),
    # Dylan & Davids
    ("DD",     "Dylan & Davids"),
    # Envious Couture
    ("EV",     "Envious Couture"),
    # Ellie Wilde
    ("EW",     "Ellie Wilde"),
    # Adora
    ("AD",     "Adora"),
    # Lara Dresses
    ("LD",     "Lara Dresses"),
    ("LS",     "Lara"),
    ("LSZ",    "Lara"),
    # Lenovia
    ("LN",     "Lenovia"),
    # Mori Lee Destination
    ("MDA",    "Mori Lee Destination"),
    ("MD",     "Mori Lee Destination"),
    # Portia and Scarlett
    ("PL",     "Portia and Scarlett"),
    ("PS",     "Portia and Scarlett"),
    # Colors / Camille La Vie
    ("CC",     "Colors by Camille La Vie"),
    ("CB",     "Colors by Camille"),
    ("CL",     "Colors"),
    # Alyce Paris
    ("ALT",    "Allure"),
    ("AR",     "Alyce Paris"),
    # Amarra
    ("AM",     "Amarra"),
    # Mon Cheri
    ("MTM",    "Montage by Mon Cheri"),
    # BeWicked
    ("BW",     "BeWicked"),
    # Laundry by Shelli Segal
    ("HT",     "Laundry by Shelli Segal"),
    # Accessories / misc
    ("DGDDK",  "Accessories"),
    ("GL",     "Glitter"),
    ("KY",     "Kyle & Deena"),
    ("EG",     "Eleni and Chris"),
    ("MA",     "Mary's Bridal"),
    ("AX",     "Alexia Designs"),
    ("G",      "Glow"),
    ("B",      "Blush by Alexia"),
    ("NR",     "NR"),
    ("AM",     "Amarra"),
]

# Numeric SKU → extract vendor from first 1-3 words of item name
_NUMERIC_BRANDS = [
    "Kos Couture", "Stella Couture", "Terani Couture", "MGNY", "Madeleine Gardner",
    "Jovani", "Sherri Hill", "Mac Duggal", "La Femme", "Faviana", "Ellie Wilde",
    "Amarra", "Tarik Ediz", "Tony Bowls", "Jasz Couture", "Vienna",
]


def _get_db() -> sqlite3.Connection:
    path = DB_PATH or settings.DB_PATH
    conn = sqlite3.connect(path, timeout=30)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=30000")
    except BaseException:
        conn.close()
        raise
    return conn
def extract_style(sku: str) -> str:
    sku = (sku or "").strip()
    if not sku:
        return ""
    if sku.startswith("#"):
        sku = sku.lstrip("#")
    if "#" in sku:
        sku = sku.split("#")[0]
    for char in ["-", " ", "_"]:
        if char in sku:
            parts = sku.split(char)
            return parts[0].strip()
    return sku


def get_vendor_from_db(sku: str, item_name: str = "") -> str:
    sku = (sku or "").strip()
    if not sku:
        return "Unknown"
        
    clean_sku = sku.lstrip("#")
    if "#" in clean_sku:
        clean_sku = clean_sku.split("#")[0]
        
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    db_data_path = os.path.join(base_dir, "data.db")
    
    if os.path.exists(db_data_path):
        try:
            conn = sqlite3.connect(db_data_path)
            conn.row_factory = sqlite3.Row
            cursor = conn.cursor()
            
            # 1. Exact match in products
            cursor.execute("SELECT vendor FROM products WHERE sku = ?", (sku,))
            row = cursor.fetchone()
            if row and row["vendor"]:
                conn.close()
                return row["vendor"]
                
            cursor.execute("SELECT vendor FROM products WHERE sku = ?", (clean_sku,))
            row = cursor.fetchone()
            if row and row["vendor"]:
                conn.close()
                return row["vendor"]
                
            # 2. Style match in dashboard
            style = extract_style(sku)
            if style:
                cursor.execute("SELECT vendor FROM dashboard WHERE LOWER(style) = LOWER(?)", (style,))
                row = cursor.fetchone()
                if row and row["vendor"]:
                    conn.close()
                    return row["vendor"]
                    
                # 3. Style prefix in products
                cursor.execute("SELECT vendor FROM products WHERE sku LIKE ?", (f"{style}%",))
                row = cursor.fetchone()
                if row and row["vendor"]:
                    conn.close()
                    return row["vendor"]
                    
            conn.close()
        except Exception as e:
            print(f"[OOSSync] Database vendor lookup failed: {e}")
            
    return "Unknown"


def sku_to_vendor(sku: str, item_name: str = "") -> str:
    """Derive vendor by querying data.db only (no prefix maps)."""
    return get_vendor_from_db(sku, item_name)


def _publish_oos_snapshot(rows: list[tuple], synced_at: str) -> int:
    """Readers keep the previous snapshot until every replacement row commits."""
    conn = _get_db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM shipstation_oos_shipments")
        conn.executemany(
            """INSERT OR REPLACE INTO shipstation_oos_shipments
                (shipment_id, shipment_number, shipment_status, ship_date, created_at,
                 customer_name, customer_email, item_name, item_sku, item_qty,
                 unit_price, tags, store_id, service_code, vendor, imported_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            rows,
        )
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()

    # Publish cache metadata only after a successful database commit. Redis
    # calls also stay on this worker rather than blocking the event loop.
    try:
        from redis_cache import cache_set, cache_delete_pattern
        cache_set("oos_last_synced", synced_at)
        cache_delete_pattern("copilot:tool:get_oos*")
        cache_delete_pattern("copilot:tool:business_summary*")
    except Exception:
        pass
    return len(rows)


_RATE_LIMIT_RETRIES = 4


async def _get_rate_limited(client: httpx.AsyncClient, url: str, **kwargs) -> httpx.Response:
    """GET that waits out ShipStation 429s. Any failed fetch aborts the whole
    snapshot, and this sync makes one detail call per shipment, so without the
    wait a single rate-limit reply would fail every run."""
    for attempt in range(_RATE_LIMIT_RETRIES + 1):
        response = await client.get(url, **kwargs)
        if response.status_code != 429 or attempt == _RATE_LIMIT_RETRIES:
            return response
        try:
            wait = float(response.headers.get("Retry-After") or 0)
        except ValueError:
            wait = 0
        await asyncio.sleep(min(max(wait, 2 ** attempt), 60))
    return response


async def sync_oos_shipments() -> dict:
    """Fetch all non-cancelled ShipStation OOS tagged shipments and replace local data."""
    print("[OOSSync] Starting full non-cancelled OOS sync...")

    # Phase 1 — collect all non-cancelled from paginated list (no date cutoff)
    non_cancelled: list[dict] = []
    page = 1
    async with httpx.AsyncClient(timeout=30) as client:
        while True:
            r = await _get_rate_limited(
                client,
                f"{SHIPSTATION_BASE}/shipments",
                params={"tag": TAG_NAME, "page": page, "pageSize": 500},
                headers={"API-Key": SHIPSTATION_API_KEY},
                timeout=30,
            )
            if r.status_code != 200:
                raise RuntimeError(f"OOS shipment fetch failed on page {page}: HTTP {r.status_code}")
            data = r.json()
            if not isinstance(data, dict) or not isinstance(data.get("shipments"), list):
                raise ValueError(f"Invalid OOS shipment response on page {page}")
            ships = data["shipments"]
            for s in ships:
                if s.get("shipment_status") not in EXCLUDE_STATUSES:
                    non_cancelled.append(s)
            total = data.get("total", 0)
            print(f"[OOSSync] Page {page}: {len(ships)} total, {len(non_cancelled)} non-cancelled (API total={total})")
            if len(ships) < 500:
                break
            page += 1

    print(f"[OOSSync] Non-cancelled shipments to process: {len(non_cancelled)}")

    # Phase 2 — fetch detail for each and build rows
    synced_at = datetime.now(timezone.utc).isoformat()
    rows_to_insert: list[tuple] = []

    async with httpx.AsyncClient(timeout=20) as client:
        for s in non_cancelled:
            sid = s["shipment_id"]
            rd = await _get_rate_limited(
                client,
                f"{SHIPSTATION_BASE}/shipments/{sid}",
                headers={"API-Key": SHIPSTATION_API_KEY},
                timeout=15,
            )
            if rd.status_code == 404:
                # Deleted between the listing and this call: it no longer
                # exists, so leaving it out of the snapshot is the truth.
                print(f"[OOSSync] Shipment {sid} no longer exists; skipped")
                continue
            if rd.status_code != 200:
                raise RuntimeError(f"OOS shipment detail fetch failed for {sid}: HTTP {rd.status_code}")
            detail = rd.json()
            if not isinstance(detail, dict) or not isinstance(detail.get("items"), list):
                raise ValueError(f"Invalid OOS shipment detail for {sid}")
            ship_to = detail.get("ship_to", {})
            tags_list = detail.get("tags", [])
            tag_names = "; ".join(t.get("name", "") for t in tags_list)
            service_code = detail.get("service_code", "")

            for item in detail.get("items", []):
                sku = (item.get("sku") or "").strip()
                if not sku:
                    continue
                item_name = item.get("name", "")
                up = item.get("unit_price", {})
                price = up.get("amount", 0) if isinstance(up, dict) else (up or 0)
                vendor = await asyncio.to_thread(sku_to_vendor, sku, item_name)

                rows_to_insert.append((
                    sid,
                    detail.get("shipment_number"),
                    detail.get("shipment_status"),
                    detail.get("ship_date"),
                    detail.get("created_at"),
                    ship_to.get("name", ""),
                    ship_to.get("email", ""),
                    item_name,
                    sku,
                    item.get("quantity", 0),
                    price,
                    tag_names,
                    detail.get("store_id"),
                    service_code,
                    vendor,
                    synced_at,
                ))

    # Phase 3 - acquire the write lock and publish the entire snapshot on a worker.
    inserted = await asyncio.to_thread(_publish_oos_snapshot, rows_to_insert, synced_at)

    print(f"[OOSSync] Done — {len(non_cancelled)} shipments, {inserted} item rows synced")
    return {"shipments": len(non_cancelled), "items": inserted, "synced_at": synced_at}
