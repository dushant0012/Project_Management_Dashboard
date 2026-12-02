"""Resolve Pic Bank storefront links from exact style matches in the product catalog."""
from contextlib import closing
import logging
import sqlite3
from urllib.parse import urlsplit

STORE_LINK_COLUMNS = {
    "TDO": "tdo_store_link", "WDO": "wdo_store_link",
    "KOS": "kos_store_link", "IM": "im_store_link",
}
logger = logging.getLogger(__name__)


def _safe_store_url(value) -> str:
    url = str(value or "").strip()
    try:
        parsed = urlsplit(url)
        if parsed.scheme in {"http", "https"} and parsed.hostname and not parsed.username and not parsed.password:
            return url
    except ValueError:
        pass
    return ""


def read_style_store_links(conn: sqlite3.Connection, style_numbers: list[str]) -> dict[str, list[dict]]:
    keys = sorted({number.strip().upper() for number in style_numbers if number.strip()})
    if not keys:
        return {}
    columns = {row[1] for row in conn.execute("PRAGMA table_info(dashboard)")}
    available = {store: column for store, column in STORE_LINK_COLUMNS.items() if column in columns}
    if "style" not in columns or not available:
        return {}
    found: dict[str, dict[str, str]] = {}
    for start in range(0, len(keys), 500):
        batch = keys[start:start + 500]
        rows = conn.execute(
            f"SELECT style,{','.join(available.values())} FROM dashboard "
            f"WHERE UPPER(TRIM(style)) IN ({','.join('?' for _ in batch)})", batch,
        )
        for row in rows:
            links = found.setdefault(str(row[0]).strip().upper(), {})
            for store, raw_url in zip(available, row[1:]):
                url = _safe_store_url(raw_url)
                if not url:
                    continue
                previous = links.get(store)
                # Synced rows can contain both Shopify and public storefront domains.
                if not previous or (urlsplit(previous).hostname.endswith(".myshopify.com")
                                    and not urlsplit(url).hostname.endswith(".myshopify.com")):
                    links[store] = url
    return {key: [{"store": store, "url": links[store]} for store in STORE_LINK_COLUMNS if store in links]
            for key, links in found.items()}


def load_style_store_links(style_numbers: list[str]) -> dict[str, list[dict]]:
    if not style_numbers:
        return {}
    from services.product_data_db import open_product_data_db
    try:
        with closing(open_product_data_db()) as conn:
            return read_style_store_links(conn, style_numbers)
    except (RuntimeError, sqlite3.Error):
        logger.warning("Pic Bank store links unavailable from the product catalog", exc_info=True)
        return {}
