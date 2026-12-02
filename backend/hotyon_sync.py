"""
Hotyon -> Shopify Theme Sync.

Sync mappings are read from app.db; API credentials are read from backend .env.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

import requests

from database import get_db


SYNC_CREDENTIAL_KEYS = [
    "SHOPIFY_SHOP",
    "SHOPIFY_THEME_ID",
    "SHOPIFY_SECTION_ID",
    "SHOPIFY_DYNAMIC_SECTION_ID",
    "SHOPIFY_API_VERSION",
    "HOTYON_TOP_N",
    "SHOPIFY_PRODUCT_TEMPLATE",
    "SHOPIFY_PRODUCT_SECTION_ID",
    "SHOPIFY_BLOG_TEMPLATE",
    "SHOPIFY_BLOG_SECTION_ID",
    "PRODUCT_BLOG_BLOCK_MAP",
    "PRODUCT_COLLECTION_BLOCK_MAP",
    "COLLECTION_BLOCK_MAP",
    "DYNAMIC_COLLECTION_BLOCK_MAP",
    "SYNC_MODE",
]

ENV_CREDENTIAL_KEYS = {
    "SHOPIFY_ADMIN_TOKEN",
    "SHOPIFY_CLIENT_ID",
    "SHOPIFY_CLIENT_SECRET",
    "HOTYON_API_KEY",
}

SECRET_KEYS: set[str] = set()

MAP_SETTING_KEYS = {
    "PRODUCT_BLOG_BLOCK_MAP", "PRODUCT_COLLECTION_BLOCK_MAP",
    "COLLECTION_BLOCK_MAP", "DYNAMIC_COLLECTION_BLOCK_MAP",
}
REQUIRED_SETTING_KEYS = {
    "SHOPIFY_SHOP", "SHOPIFY_THEME_ID", "SHOPIFY_SECTION_ID",
    "SHOPIFY_API_VERSION", "HOTYON_TOP_N", "SYNC_MODE", "COLLECTION_BLOCK_MAP",
}


@dataclass
class HotyonSyncConfig:
    shop: str
    admin_token: str
    theme_id: str
    client_id: str
    client_secret: str
    api_version: str
    api_key: str
    section_id: str
    dynamic_section_id: str
    product_template: str
    product_section_id: str
    blog_template: str
    blog_section_id: str
    top_n: int
    mode: str
    product_collection_block_map: dict[str, str]
    product_blog_block_map: dict[str, str]
    collection_block_map: dict[str, str]
    dynamic_collection_block_map: dict[str, str]


CONFIG: HotyonSyncConfig | None = None


def ensure_hotyon_sync_tables() -> None:
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS hotyon_sync_credentials (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                is_secret INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_by TEXT
            );
            CREATE TABLE IF NOT EXISTS hotyon_sync_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mode TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at TEXT DEFAULT CURRENT_TIMESTAMP,
                finished_at TEXT,
                duration_ms INTEGER,
                message TEXT,
                stdout TEXT,
                stderr TEXT,
                triggered_by TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_hotyon_sync_runs_started
                ON hotyon_sync_runs(started_at DESC);
            """
        )
        conn.execute(
            "DELETE FROM hotyon_sync_credentials WHERE key IN ({})".format(
                ",".join("?" for _ in ENV_CREDENTIAL_KEYS)
            ),
            tuple(ENV_CREDENTIAL_KEYS),
        )
        conn.commit()


def _parse_map(raw: str) -> dict[str, str]:
    """Accept JSON mappings and existing comma-separated id:block mappings."""
    value = str(raw or "").strip()
    if not value:
        return {}
    if value.startswith(("{", "[")):
        try:
            pairs = json.loads(value, object_pairs_hook=lambda items: items)
        except json.JSONDecodeError as exc:
            raise ValueError("Use a JSON object mapping collection IDs to block IDs.") from exc
        if not value.startswith("{"):
            raise ValueError("Mappings must be a JSON object, not an array.")
    else:
        pairs = []
        for entry in value.split(","):
            if ":" not in entry:
                raise ValueError("Use a JSON object or comma-separated collection_id:block_id pairs.")
            pairs.append(entry.split(":", 1))
    result: dict[str, str] = {}
    for collection_id, block_id in pairs:
        if not isinstance(collection_id, str) or not isinstance(block_id, str):
            raise ValueError("Mapping IDs and block IDs must be text values.")
        collection_id, block_id = collection_id.strip(), block_id.strip()
        if not collection_id or not block_id:
            raise ValueError("Mapping IDs and block IDs cannot be empty.")
        if collection_id in result:
            raise ValueError(f"Duplicate collection ID in mapping: {collection_id}")
        result[collection_id] = block_id
    return result


def validate_setting_values(values: dict[str, str]) -> dict[str, dict[str, str]]:
    """Validate stored mappings for both Settings saves and sync execution."""
    missing = sorted(key for key in REQUIRED_SETTING_KEYS if not values.get(key, "").strip())
    if missing:
        raise ValueError(f"Missing required Hotyon sync setting(s): {', '.join(missing)}")
    try:
        top_n = int(values["HOTYON_TOP_N"])
    except ValueError as exc:
        raise ValueError("HOTYON_TOP_N must be a whole number greater than 0.") from exc
    if top_n < 1:
        raise ValueError("HOTYON_TOP_N must be a whole number greater than 0.")
    if values["SYNC_MODE"].strip().lower() not in {"dryrun", "update"}:
        raise ValueError("SYNC_MODE must be dryrun or update.")
    mappings = {}
    for key in sorted(MAP_SETTING_KEYS):
        try:
            mappings[key] = _parse_map(values.get(key, ""))
        except ValueError as exc:
            raise ValueError(f"{key}: {exc}") from exc
    if not mappings["COLLECTION_BLOCK_MAP"]:
        raise ValueError("COLLECTION_BLOCK_MAP must contain at least one mapping.")
    if mappings["PRODUCT_BLOG_BLOCK_MAP"] and not values.get("SHOPIFY_BLOG_SECTION_ID", "").strip():
        raise ValueError("SHOPIFY_BLOG_SECTION_ID is required when PRODUCT_BLOG_BLOCK_MAP is set.")
    if mappings["DYNAMIC_COLLECTION_BLOCK_MAP"] and not values.get("SHOPIFY_DYNAMIC_SECTION_ID", "").strip():
        raise ValueError("SHOPIFY_DYNAMIC_SECTION_ID is required when DYNAMIC_COLLECTION_BLOCK_MAP is set.")
    return mappings


def _load_credential_values() -> dict[str, str]:
    ensure_hotyon_sync_tables()
    with get_db() as conn:
        rows = conn.execute(
            "SELECT key, value FROM hotyon_sync_credentials WHERE key IN ({})".format(
                ",".join("?" for _ in SYNC_CREDENTIAL_KEYS)
            ),
            SYNC_CREDENTIAL_KEYS,
        ).fetchall()
    return {str(row["key"]): str(row["value"] or "") for row in rows}


def load_config_from_db(mode: str | None = None) -> HotyonSyncConfig:
    values = _load_credential_values()
    if mode is not None:
        values["SYNC_MODE"] = mode
    mappings = validate_setting_values(values)
    top_n = int(values["HOTYON_TOP_N"])

    cfg = HotyonSyncConfig(
        shop=values.get("SHOPIFY_SHOP", "").strip(),
        admin_token=os.getenv("SHOPIFY_ADMIN_TOKEN", "").strip(),
        theme_id=values.get("SHOPIFY_THEME_ID", "").strip(),
        client_id=os.getenv("SHOPIFY_CLIENT_ID", "").strip(),
        client_secret=os.getenv("SHOPIFY_CLIENT_SECRET", "").strip(),
        api_version=(values.get("SHOPIFY_API_VERSION", "2024-10") or "2024-10").strip(),
        api_key=os.getenv("HOTYON_API_KEY", "").strip(),
        section_id=values.get("SHOPIFY_SECTION_ID", "").strip(),
        dynamic_section_id=values.get("SHOPIFY_DYNAMIC_SECTION_ID", "").strip(),
        product_template=values.get("SHOPIFY_PRODUCT_TEMPLATE", "").strip(),
        product_section_id=values.get("SHOPIFY_PRODUCT_SECTION_ID", "").strip(),
        blog_template=(values.get("SHOPIFY_BLOG_TEMPLATE", "templates/article.json") or "templates/article.json").strip(),
        blog_section_id=values.get("SHOPIFY_BLOG_SECTION_ID", "").strip(),
        top_n=top_n,
        mode=(mode or values.get("SYNC_MODE", "update") or "update").strip().lower(),
        product_collection_block_map=mappings["PRODUCT_COLLECTION_BLOCK_MAP"],
        product_blog_block_map=mappings["PRODUCT_BLOG_BLOCK_MAP"],
        collection_block_map=mappings["COLLECTION_BLOCK_MAP"],
        dynamic_collection_block_map=mappings["DYNAMIC_COLLECTION_BLOCK_MAP"],
    )
    validate_config(cfg)
    return cfg


def validate_config(cfg: HotyonSyncConfig) -> None:
    missing_db: list[str] = []
    missing_env: list[str] = []
    if not cfg.shop:
        missing_db.append("SHOPIFY_SHOP")
    if not cfg.admin_token:
        missing_env.append("SHOPIFY_ADMIN_TOKEN")
    if not cfg.theme_id:
        missing_db.append("SHOPIFY_THEME_ID")
    if not cfg.api_key:
        missing_env.append("HOTYON_API_KEY")
    if not cfg.section_id:
        missing_db.append("SHOPIFY_SECTION_ID")
    if not cfg.collection_block_map:
        missing_db.append("COLLECTION_BLOCK_MAP")
    if cfg.product_blog_block_map and not cfg.blog_template:
        missing_db.append("SHOPIFY_BLOG_TEMPLATE")
    if cfg.product_blog_block_map and not cfg.blog_section_id:
        missing_db.append("SHOPIFY_BLOG_SECTION_ID")
    if cfg.dynamic_collection_block_map and not cfg.dynamic_section_id:
        missing_db.append("SHOPIFY_DYNAMIC_SECTION_ID")
    if missing_env or missing_db:
        parts = []
        if missing_env:
            parts.append(f"backend .env: {', '.join(missing_env)}")
        if missing_db:
            parts.append(f"app.db Hotyon settings: {', '.join(missing_db)}")
        raise RuntimeError("Missing Hotyon sync configuration in " + "; ".join(parts))
    if cfg.mode not in {"dryrun", "update"}:
        raise RuntimeError("Invalid Hotyon sync mode. Use 'dryrun' or 'update'.")


def set_config(cfg: HotyonSyncConfig) -> None:
    global CONFIG
    CONFIG = cfg


def _cfg() -> HotyonSyncConfig:
    if CONFIG is None:
        raise RuntimeError("Hotyon sync config has not been loaded")
    return CONFIG


def _save_credential_to_db(key: str, value: str, updated_by: str = "hotyon_sync") -> None:
    ensure_hotyon_sync_tables()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO hotyon_sync_credentials (key, value, is_secret, updated_at, updated_by)
            VALUES (?, ?, ?, datetime('now'), ?)
            ON CONFLICT(key) DO UPDATE SET
                value=excluded.value,
                is_secret=excluded.is_secret,
                updated_at=datetime('now'),
                updated_by=excluded.updated_by
            """,
            (key, value, 1 if key in SECRET_KEYS else 0, updated_by),
        )
        conn.commit()


def _refresh_shopify_token() -> str | None:
    cfg = _cfg()
    if not cfg.client_id or not cfg.client_secret:
        print("[TokenRefresh] Cannot refresh: SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET not set in backend .env")
        return None

    url = f"https://{cfg.shop}/admin/oauth/access_token"
    payload = {
        "client_id": cfg.client_id,
        "client_secret": cfg.client_secret,
        "grant_type": "client_credentials",
    }

    try:
        resp = requests.post(url, json=payload, timeout=15)
        if resp.status_code == 200:
            token = resp.json().get("access_token")
            if token:
                print("[TokenRefresh] New token obtained")
                return token
        print(f"[TokenRefresh] Refresh failed: HTTP {resp.status_code}: {resp.text}")
    except requests.RequestException as exc:
        print(f"[TokenRefresh] Request error: {exc}")
    return None


def _use_refreshed_token(new_token: str) -> None:
    cfg = _cfg()
    cfg.admin_token = new_token
    print("[TokenRefresh] Token refreshed for this sync run; backend .env was not modified")


def _ensure_valid_token() -> None:
    cfg = _cfg()
    print(f"[TokenRefresh] Validating token for {cfg.shop}...")
    url = f"https://{cfg.shop}/admin/api/{cfg.api_version}/shop.json"
    headers = {
        "X-Shopify-Access-Token": cfg.admin_token,
        "Content-Type": "application/json",
    }

    try:
        resp = requests.get(url, headers=headers, timeout=10)
        if resp.status_code == 200:
            print("[TokenRefresh] Token is valid")
            return
        if resp.status_code in (401, 403):
            print(f"[TokenRefresh] Token expired/invalid (HTTP {resp.status_code}); refreshing...")
            new_token = _refresh_shopify_token()
            if new_token:
                _use_refreshed_token(new_token)
                return
            raise RuntimeError("Token refresh failed; cannot proceed")
        print(f"[TokenRefresh] Unexpected HTTP {resp.status_code}; proceeding anyway")
    except requests.RequestException as exc:
        print(f"[TokenRefresh] Connection error: {exc}; proceeding with current token")


def _headers() -> dict[str, str]:
    cfg = _cfg()
    return {
        "X-Shopify-Access-Token": cfg.admin_token,
        "Content-Type": "application/json",
    }


def _asset_url() -> str:
    cfg = _cfg()
    return f"https://{cfg.shop}/admin/api/{cfg.api_version}/themes/{cfg.theme_id}/assets.json"


def fetch_hotyon_handles(collection_id: str) -> list[str]:
    cfg = _cfg()
    search_url = (
        "https://svc-20-usf.hotyon.com/search"
        f"?q=&apiKey={cfg.api_key}&collection={collection_id}&skip=0&take={cfg.top_n}"
    )
    resp = requests.get(search_url, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    items = data["data"]["items"]
    return [item["urlName"] for item in items[: cfg.top_n]]


def load_template(template_name: str = "templates/index.json") -> dict[str, Any]:
    resp = requests.get(
        _asset_url(),
        headers=_headers(),
        params={"asset[key]": template_name},
        timeout=30,
    )
    resp.raise_for_status()
    data = resp.json()
    return json.loads(data["asset"]["value"])


def save_template(template_json: dict[str, Any], template_name: str = "templates/index.json") -> None:
    payload = {
        "asset": {
            "key": template_name,
            "value": json.dumps(template_json, indent=2),
        }
    }
    resp = requests.put(_asset_url(), headers=_headers(), json=payload, timeout=60)
    print(f"\nTemplate: {template_name}")
    print("Shopify Response:", resp.status_code)
    print(resp.text)
    resp.raise_for_status()


def merge_dedupe_priority(new_handles: list[str], existing_products: list[str]) -> list[str]:
    seen: set[str] = set()
    final: list[str] = []
    for handle in new_handles:
        if handle not in seen:
            final.append(handle)
            seen.add(handle)
    for handle in existing_products:
        if handle not in seen:
            final.append(handle)
            seen.add(handle)
    return final


def list_product_sections() -> None:
    cfg = _cfg()
    product_json = load_template(cfg.product_template)
    print("\n=== PRODUCT TEMPLATE SECTIONS ===\n")
    for key in product_json["sections"]:
        print(key)


def product_sections_to_sync() -> list[tuple[str, dict[str, str]]]:
    cfg = _cfg()
    sections: list[tuple[str, dict[str, str]]] = []
    if cfg.product_section_id and cfg.product_collection_block_map:
        sections.append((cfg.product_section_id, cfg.product_collection_block_map))
    return sections


def blog_sections_to_sync() -> list[tuple[str, dict[str, str]]]:
    cfg = _cfg()
    sections: list[tuple[str, dict[str, str]]] = []
    if cfg.blog_section_id and cfg.product_blog_block_map:
        sections.append((cfg.blog_section_id, cfg.product_blog_block_map))
    return sections


def dry_run_all() -> None:
    cfg = _cfg()
    print("\n========= DRY RUN =========\n")
    templates_to_process: list[tuple[str, dict[str, Any], list[tuple[str, dict[str, str]]]]] = [
        ("templates/index.json", load_template("templates/index.json"), [(cfg.section_id, cfg.collection_block_map)])
    ]

    product_sections = product_sections_to_sync()
    if cfg.product_template and product_sections:
        templates_to_process.append((cfg.product_template, load_template(cfg.product_template), product_sections))

    blog_sections = blog_sections_to_sync()
    if cfg.blog_template and blog_sections:
        templates_to_process.append((cfg.blog_template, load_template(cfg.blog_template), blog_sections))

    for template_name, template_json, sections_to_dry_run in templates_to_process:
        print(f"\n===== TEMPLATE: {template_name} =====")
        for section_id, block_map in sections_to_dry_run:
            if section_id not in template_json["sections"]:
                print(f"\nSection not found: {section_id}")
                print(f"Template checked: {template_name}")
                continue

            section = template_json["sections"][section_id]
            for collection_id, block_id in block_map.items():
                print(f"\n--- Section: {section_id} | Collection: {collection_id} ---")
                print(f"Block: {block_id}")
                try:
                    if block_id not in section["blocks"]:
                        print("Block not found")
                        continue
                    block = section["blocks"][block_id]
                    if "products" not in block["settings"]:
                        print("Not a product-list block")
                        continue
                    current_products = block["settings"]["products"]
                    new_handles = fetch_hotyon_handles(collection_id)
                    final_products = merge_dedupe_priority(new_handles, current_products)[: len(current_products)]
                    print("\nCURRENT:")
                    print(current_products)
                    print("\nHOTYON:")
                    print(new_handles)
                    print("\nFINAL (SIMULATED):")
                    print(final_products)
                except Exception as exc:
                    print("ERROR:", exc)
    print("\nNO CHANGES APPLIED\n")


def update_block(section_id: str, collection_id: str, block_id: str, working_copy: dict[str, Any]) -> None:
    section = working_copy["sections"][section_id]
    if block_id not in section["blocks"]:
        raise RuntimeError(f"Block {block_id} not found")
    block = section["blocks"][block_id]
    if "products" not in block["settings"]:
        raise RuntimeError(f"Block {block_id} invalid structure")

    current_products = block["settings"]["products"]
    new_handles = fetch_hotyon_handles(collection_id)
    final_products = merge_dedupe_priority(new_handles, current_products)[: len(current_products)]

    if final_products == current_products:
        print(f"No change for section {section_id}, collection {collection_id}")
        return

    print(f"\nUpdating Section: {section_id} Block: {block_id}")
    print("OLD:", current_products)
    print("NEW:", final_products)
    block["settings"]["products"] = final_products


def update_all() -> None:
    cfg = _cfg()
    print("\n========= UPDATE START =========\n")

    index_json = load_template("templates/index.json")
    index_working_copy = copy.deepcopy(index_json)
    for collection_id, block_id in cfg.collection_block_map.items():
        update_block(cfg.section_id, collection_id, block_id, index_working_copy)
    save_template(index_working_copy, "templates/index.json")

    product_sections = product_sections_to_sync()
    if cfg.product_template and product_sections:
        product_json = load_template(cfg.product_template)
        product_working_copy = copy.deepcopy(product_json)
        for section_id, block_map in product_sections:
            for collection_id, block_id in block_map.items():
                update_block(section_id, collection_id, block_id, product_working_copy)
        save_template(product_working_copy, cfg.product_template)

    blog_sections = blog_sections_to_sync()
    if cfg.blog_template and blog_sections:
        blog_json = load_template(cfg.blog_template)
        blog_working_copy = copy.deepcopy(blog_json)
        for section_id, block_map in blog_sections:
            for collection_id, block_id in block_map.items():
                update_block(section_id, collection_id, block_id, blog_working_copy)
        save_template(blog_working_copy, cfg.blog_template)

    print("\nALL TEMPLATES UPDATED SUCCESSFULLY\n")


def run_hotyon_sync(mode: str | None = None) -> dict[str, Any]:
    start = time.perf_counter()
    cfg = load_config_from_db(mode)
    set_config(cfg)

    print("=" * 64)
    print("  Hotyon -> Shopify Theme Sync")
    print("=" * 64)
    print(f"  Mode:        {cfg.mode}")
    print(f"  Shop:        {cfg.shop}")
    print(f"  Theme:       {cfg.theme_id}")
    print(f"  Section:     {cfg.section_id}")
    print(f"  Top N:       {cfg.top_n}")
    print(f"  Collections: {len(cfg.collection_block_map)}")
    print("=" * 64)

    _ensure_valid_token()
    if cfg.mode == "dryrun":
        dry_run_all()
    elif cfg.mode == "update":
        update_all()
    else:
        raise RuntimeError(f"Unknown mode: {cfg.mode}; use 'dryrun' or 'update'")

    duration_ms = int((time.perf_counter() - start) * 1000)
    return {
        "success": True,
        "mode": cfg.mode,
        "duration_ms": duration_ms,
        "finished_at": datetime.now(timezone.utc).isoformat(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Hotyon -> Shopify frontend sync")
    parser.add_argument("--mode", choices=["dryrun", "update"], default=None)
    args = parser.parse_args()
    run_hotyon_sync(args.mode)


if __name__ == "__main__":
    main()
