# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")




from services.gmc_status_summary import _new_gmc_bucket, _gmc_approval_status, _gmc_bucket_from_statuses, _product_id_from_gmc_id, has_gmc_errors


def _extract_shopify_product_id(value) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    product_id = extract_product_id(text)
    if product_id:
        return str(product_id)
    match = re.search(r"/products/(\d{6,})", text)
    return match.group(1) if match else ""


def _norm_key(value: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").strip().lower())


def _load_faire_listing_statuses() -> dict[str, str]:
    """Map style number -> Faire listing status from the Listing overview sheet."""
    now = time.time()
    cached = _FAIRE_LISTING_STATUS_CACHE.get("statuses") or {}
    if cached and now - float(_FAIRE_LISTING_STATUS_CACHE.get("loaded_at") or 0) < 10 * 60:
        return cached

    statuses: dict[str, str] = {}
    try:
        rows = read_sheet(
            settings.LISTING_OVERVIEW_SHEET_ID,
            f"'{settings.LISTING_OVERVIEW_TODAY_TAB}'!A1:Z1000",
        )
        clean_rows = [[str(cell or "").strip() for cell in row] for row in rows if any(str(cell or "").strip() for cell in row)]
        if not clean_rows:
            return {}

        headers = clean_rows[0]
        header_keys = [_norm_key(h) for h in headers]
        style_idx = next(
            (
                i for i, key in enumerate(header_keys)
                if key in {"style", "styleno", "stylenumber", "style#", "styleid"}
                or ("style" in key and "status" not in key)
            ),
            None,
        )
        status_idx = next((i for i, key in enumerate(header_keys) if key == "status" or key.endswith("status")), None)
        if style_idx is None or status_idx is None:
            return {}

        for row in clean_rows[1:]:
            style = row[style_idx].strip() if style_idx < len(row) else ""
            status = row[status_idx].strip() if status_idx < len(row) else ""
            if not style or not status:
                continue
            lowered = status.lower()
            if "unpublish" in lowered:
                statuses[style.upper()] = "Unpublished"
            elif "publish" in lowered or lowered == "active":
                statuses[style.upper()] = "Published"
            else:
                statuses[style.upper()] = status
    except Exception as exc:
        print(f"[Products] Faire listing status load failed: {exc}")

    _FAIRE_LISTING_STATUS_CACHE.update({"loaded_at": now, "statuses": statuses})
    return statuses





def _split_gmc_values(value) -> list[str]:
    if value is None:
        return []
    return [part.strip() for part in str(value).split("|") if part and part.strip()]





def _merge_gmc_summaries(summaries: list[dict]) -> dict:
    if not summaries:
        return {}

    merged = _new_gmc_bucket()
    issue_details = {}
    for summary in summaries:
        for issue in summary.get("gmc_issue_details", []) or []:
            key = tuple(issue.get(field) for field in ("code", "description", "detail", "severity"))
            previous = issue_details.get(key, {})
            issue_details[key] = {**issue, "countries": sorted(set(
                (previous.get("countries") or []) + (issue.get("countries") or [])
            ))}
        for key in (
            "gmc_issue_count",
            "gmc_error_count",
            "gmc_warning_count",
            "gmc_info_count",
            "gmc_affected_variants",
            "gmc_status_rows",
            "gmc_shopping_approved_count",
            "gmc_shopping_disapproved_count",
            "gmc_shopping_pending_count",
            "gmc_shopping_unknown_count",
            "gmc_local_disapproved_count",
        ):
            merged[key] += int(summary.get(key, 0) or 0)
        for item in summary.get("gmc_top_codes", []) or []:
            code = item.get("code")
            if code:
                merged["codes"][code] = merged["codes"].get(code, 0) + int(item.get("count", 0) or 0)
        for item in summary.get("gmc_top_issues", []) or []:
            description = item.get("description")
            if description:
                merged["descriptions"][description] = merged["descriptions"].get(description, 0) + int(item.get("count", 0) or 0)

    merged["gmc_snapshot_partial"] = any(summary.get("gmc_snapshot_partial") for summary in summaries)
    merged["gmc_approval_status"] = _gmc_approval_status(merged)
    merged["gmc_top_codes"] = [
        {"code": code, "count": count}
        for code, count in sorted(merged.pop("codes").items(), key=lambda item: item[1], reverse=True)[:5]
    ]
    merged["gmc_top_issues"] = [
        {"description": description, "count": count}
        for description, count in sorted(merged.pop("descriptions").items(), key=lambda item: item[1], reverse=True)[:5]
    ]
    merged["gmc_issue_details"] = list(issue_details.values())
    return merged


def _gmc_summaries_for_row(row, gmc_issues_by_product: dict[str, dict]) -> list[dict]:
    seen: set[str] = set()
    summaries: list[dict] = []
    row_keys = {key.lower(): key for key in row.keys()}

    def add_product_id(product_id) -> None:
        product_id = str(product_id or "").strip()
        if not product_id or product_id in seen:
            return
        seen.add(product_id)
        summary = gmc_issues_by_product.get(product_id)
        if summary:
            summaries.append(summary)

    for store in ("tdo", "wdo", "kos", "im"):
        product_id_key = row_keys.get(f"{store}_product_id")
        if product_id_key:
            add_product_id(row[product_id_key])

        for suffix in ("admin_link", "store_link"):
            link_key = row_keys.get(f"{store}_{suffix}")
            if not link_key:
                continue
            add_product_id(_extract_shopify_product_id(row[link_key] or ""))

    return summaries


def _extract_tdo_product_ids_from_rows(rows) -> set[str]:
    product_ids: set[str] = set()
    for row in rows:
        row_keys = {key.lower(): key for key in row.keys()}
        for key_name in ("tdo_product_id", "tdo_admin_link", "tdo_store_link"):
            key = row_keys.get(key_name)
            if not key:
                continue
            product_id = _extract_shopify_product_id(row[key])
            if product_id:
                product_ids.add(product_id)
    return product_ids





def _gmc_extractor():
    from errorsheet.gmc_backend_updated import GMCErrorExtractor

    merchant_id = os.getenv("GMC_MERCHANT_ID", "7415956").strip()
    token_path = str(_backend_dir() / "errorsheet" / "token.json")
    return GMCErrorExtractor(merchant_id).authenticate_with_token(token_path)


def _ad_nabu_credentials():
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials

    token_path = _backend_dir() / "errorsheet" / "token.json"
    if not token_path.exists():
        raise RuntimeError(f"GMC token not found at {token_path}")

    creds = Credentials.from_authorized_user_file(
        str(token_path),
        ["https://www.googleapis.com/auth/content"],
    )
    if creds and creds.expired and creds.refresh_token:
        creds.refresh(Request())
        token_path.write_text(creds.to_json(), encoding="utf-8")
    if not creds or not creds.valid:
        raise RuntimeError("GMC token is invalid. Run errorsheet/generate_gmc_token.py.")
    return creds


def _ad_nabu_custom_attr(product: dict, name: str) -> str:
    target = name.strip().lower()
    for item in product.get("customAttributes", []) or []:
        if str(item.get("name") or "").strip().lower() == target:
            return str(item.get("value") or "").strip()
    return ""


def _ad_nabu_parse_date(value: str):
    if not value:
        return None
    text = str(value).strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except Exception:
        return None


def _ad_nabu_field_value(product: dict, keys: tuple[str, ...]):
    for key in keys:
        if key in product and product.get(key) is not None:
            return product.get(key)
    return None


def _ad_nabu_row(product: dict) -> dict:
    fields = {}
    for label, keys in AD_NABU_FIELDS:
        value = _ad_nabu_field_value(product, keys)
        fields[label] = value

    updated_at = _ad_nabu_custom_attr(product, "updated at")
    return {
        "date": updated_at,
        "fields": fields,
    }


def _fetch_ad_nabu_rows(days: int, max_pages: int, batch_size: int = 100, batch_delay_ms: int = 200) -> dict:
    from googleapiclient.discovery import build

    merchant_id = os.getenv("GMC_MERCHANT_ID", "7415956").strip()
    service = build("content", "v2.1", credentials=_ad_nabu_credentials())
    cutoff = datetime.now(timezone.utc) - timedelta(days=max(1, days))
    request = service.products().list(merchantId=merchant_id, maxResults=batch_size)
    rows = []
    scanned = 0
    pages = 0

    while request is not None and pages < max_pages:
        response = request.execute()
        pages += 1
        products = response.get("resources", []) or []
        scanned += len(products)
        for product in products:
            updated_at = _ad_nabu_custom_attr(product, "updated at")
            parsed_updated_at = _ad_nabu_parse_date(updated_at)
            if parsed_updated_at and parsed_updated_at < cutoff:
                continue
            if not parsed_updated_at and days:
                continue
            rows.append(_ad_nabu_row(product))
        request = service.products().list_next(request, response)
        if request is not None and batch_delay_ms > 0:
            time.sleep(batch_delay_ms / 1000)

    return {
        "merchant_id": merchant_id,
        "days": days,
        "date_source": "customAttributes.updated at",
        "scanned": scanned,
        "pages_scanned": pages,
        "rows": rows,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }


def _ad_nabu_cached_rows(days: int, max_pages: int, force: bool = False, batch_size: int = 100, batch_delay_ms: int = 200) -> dict:
    cache_key = f"products:ad_nabu:v2:{days}:{max_pages}:{batch_size}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            cached["cache"] = {"hit": True, "key": cache_key}
            return cached

    payload = _fetch_ad_nabu_rows(days=days, max_pages=max_pages, batch_size=batch_size, batch_delay_ms=batch_delay_ms)
    cache_set(cache_key, payload, ttl=15 * 60)
    payload["cache"] = {"hit": False, "key": cache_key}
    return payload


def _ad_nabu_stream_events(days: int, max_pages: int, force: bool = False, batch_size: int = 100, batch_delay_ms: int = 200):
    import json as _json
    from googleapiclient.discovery import build

    cache_key = f"products:ad_nabu:v2:{days}:{max_pages}:{batch_size}"
    if not force:
        cached = cache_get(cache_key)
        if cached:
            rows = cached.get("rows", []) or []
            yield f"data: {_json.dumps({'type': 'meta', **{k: cached.get(k) for k in ('merchant_id', 'days', 'date_source', 'scanned', 'pages_scanned', 'fetched_at')}, 'cache': {'hit': True, 'key': cache_key}, 'fields': [label for label, _keys in AD_NABU_FIELDS], 'total': len(rows)}, default=str)}\n\n"
            for start in range(0, len(rows), 50):
                yield f"data: {_json.dumps({'type': 'rows', 'rows': rows[start:start + 50], 'loaded': min(start + 50, len(rows)), 'total': len(rows)}, default=str)}\n\n"
            yield f"data: {_json.dumps({'type': 'done', 'total': len(rows), 'cache': {'hit': True, 'key': cache_key}}, default=str)}\n\n"
            return

    merchant_id = os.getenv("GMC_MERCHANT_ID", "7415956").strip()
    service = build("content", "v2.1", credentials=_ad_nabu_credentials())
    cutoff = datetime.now(timezone.utc) - timedelta(days=max(1, days))
    request = service.products().list(merchantId=merchant_id, maxResults=batch_size)
    rows = []
    scanned = 0
    pages = 0
    started_at = datetime.now(timezone.utc).isoformat()

    yield f"data: {_json.dumps({'type': 'meta', 'merchant_id': merchant_id, 'days': days, 'date_source': 'customAttributes.updated at', 'scanned': 0, 'pages_scanned': 0, 'fetched_at': started_at, 'cache': {'hit': False, 'key': cache_key}, 'fields': [label for label, _keys in AD_NABU_FIELDS], 'total': 0}, default=str)}\n\n"

    while request is not None and pages < max_pages:
        response = request.execute()
        pages += 1
        products = response.get("resources", []) or []
        scanned += len(products)
        chunk = []
        for product in products:
            updated_at = _ad_nabu_custom_attr(product, "updated at")
            parsed_updated_at = _ad_nabu_parse_date(updated_at)
            if parsed_updated_at and parsed_updated_at < cutoff:
                continue
            if not parsed_updated_at and days:
                continue
            row = _ad_nabu_row(product)
            rows.append(row)
            chunk.append(row)

        yield f"data: {_json.dumps({'type': 'rows', 'rows': chunk, 'loaded': len(rows), 'scanned': scanned, 'pages_scanned': pages}, default=str)}\n\n"
        request = service.products().list_next(request, response)
        if request is not None and batch_delay_ms > 0:
            time.sleep(batch_delay_ms / 1000)

    payload = {
        "merchant_id": merchant_id,
        "days": days,
        "date_source": "customAttributes.updated at",
        "scanned": scanned,
        "pages_scanned": pages,
        "rows": rows,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }
    cache_set(cache_key, payload, ttl=15 * 60)
    yield f"data: {_json.dumps({'type': 'done', 'total': len(rows), 'scanned': scanned, 'pages_scanned': pages, 'fetched_at': payload['fetched_at'], 'cache': {'hit': False, 'key': cache_key}}, default=str)}\n\n"


def _load_targeted_gmc_issue_summary_for_rows(rows, country=None) -> dict[str, dict]:
    """Read saved GMC summaries; page requests never call Google."""
    from services.gmc_snapshot_sync import read_summaries
    return read_summaries(_extract_tdo_product_ids_from_rows(rows), country)


def _load_gmc_product_details(product_id: str, refresh: bool = False, country=None) -> dict:
    """Refresh reloads the DB snapshot only; the scheduler owns external sync."""
    if not re.fullmatch(r"\d+", product_id):
        raise HTTPException(status_code=400, detail="A valid Shopify product ID is required.")
    from services.gmc_snapshot_sync import read_product_details
    details = read_product_details(product_id, country) if country else read_product_details(product_id)
    if details is None:
        raise HTTPException(status_code=404, detail="No saved GMC data yet. The background sync runs every 12 hours; reload after the first sync completes.")
    return details


def _load_gmc_tdo_issue_summary(country=None) -> dict[str, dict]:
    """Use the same published DB snapshot for the column and approval filters."""
    from services.gmc_snapshot_sync import read_summaries
    return read_summaries(country=country)


def _set_sync_status(**updates):
    with _SYNC_STATUS_LOCK:
        _SYNC_STATUS.update(updates)


def _get_sync_status() -> dict:
    with _SYNC_STATUS_LOCK:
        return dict(_SYNC_STATUS)


def _get_product_cache_age() -> dict:
    try:
        with get_db() as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS count,
                    MAX(cached_at) AS cached_at,
                    CAST((julianday('now') - julianday(MAX(cached_at))) * 86400 AS INTEGER) AS age_seconds
                  FROM product_cache
                """
            ).fetchone()
        count = int(row["count"] or 0)
        cached_at = row["cached_at"]
        age_seconds = row["age_seconds"] if cached_at else None
        return {"count": count, "cached_at": cached_at, "age_seconds": age_seconds}
    except Exception as exc:
        print(f"[Sync] Could not inspect product_cache freshness: {exc}")
        return {"count": 0, "cached_at": None, "age_seconds": None}


def _is_product_cache_fresh(max_age_seconds: int = _AUTO_SYNC_MAX_CACHE_AGE) -> bool:
    age = _get_product_cache_age()
    return (
        age["count"] > 0
        and age["age_seconds"] is not None
        and int(age["age_seconds"]) < max_age_seconds
    )


def _product_sync_values(row: sqlite3.Row) -> tuple | None:
    style = row["style"]
    if not style:
        return None

    admin_link = row["tdo_admin_link"] or row["wdo_admin_link"] or row["kos_admin_link"] or row["im_admin_link"] or ""
    product_url = row["tdo_store_link"] or row["wdo_store_link"] or row["kos_store_link"] or row["im_store_link"] or ""

    return (
        style,
        product_url,
        admin_link,
        row["created_at"] or "",
        row["vendor"] or "",
        row["pageviews_30d"] or 0,
        row["units_sold_30d"] or 0,
        "",
        None,
        None,
        row["tags"] or "",
        "",
        "",
        "",
        "",
        row["notes"] or "",
        "",
        "",
        "",
    )


_PRODUCT_SYNC_SQL = """
    INSERT INTO product_cache
        (style_number, product_url, admin_link, date_created,
         vendor, page_views_90d, units_sold_90d, views_per_unit,
         conversion_rate, return_rate_90d, current_target_tags,
         other_tags, anomalies, suggested_tag_action,
         frank_approval, listing_notes, blog_sync_status,
         monitoring_status, last_updated, cached_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(style_number) DO UPDATE SET
        product_url=excluded.product_url,
        admin_link=excluded.admin_link,
        date_created=excluded.date_created,
        vendor=excluded.vendor,
        page_views_90d=excluded.page_views_90d,
        units_sold_90d=excluded.units_sold_90d,
        views_per_unit=excluded.views_per_unit,
        conversion_rate=excluded.conversion_rate,
        return_rate_90d=excluded.return_rate_90d,
        current_target_tags=excluded.current_target_tags,
        other_tags=excluded.other_tags,
        anomalies=excluded.anomalies,
        suggested_tag_action=excluded.suggested_tag_action,
        frank_approval=excluded.frank_approval,
        listing_notes=excluded.listing_notes,
        blog_sync_status=excluded.blog_sync_status,
        monitoring_status=excluded.monitoring_status,
        last_updated=excluded.last_updated,
        cached_at=datetime('now')
"""


def _run_product_sync():
    if not _SYNC_LOCK.acquire(blocking=False):
        return

    _set_sync_status(
        status="running",
        started_at=datetime.utcnow().isoformat() + "Z",
        finished_at=None,
        synced=0,
        total=0,
        error=None,
    )

    try:
        data_conn = _get_data_db()
        rows = data_conn.execute("SELECT * FROM dashboard WHERE TRIM(style) NOT LIKE '#%'").fetchall()
        data_conn.close()
        print(f"[Sync] data.db returned {len(rows)} dashboard rows")
    except Exception as e:
        traceback.print_exc()
        _set_sync_status(
            status="failed",
            finished_at=datetime.utcnow().isoformat() + "Z",
            error=f"data.db read failed: {e}",
        )
        _SYNC_LOCK.release()
        return

    try:
        values = [v for v in (_product_sync_values(row) for row in rows) if v is not None]
        total = len(values)
        synced = 0
        _set_sync_status(total=total)

        with get_db() as conn:
            for i in range(0, total, _SYNC_BATCH_SIZE):
                batch = values[i:i + _SYNC_BATCH_SIZE]
                conn.executemany(_PRODUCT_SYNC_SQL, batch)
                synced += len(batch)
                _set_sync_status(synced=synced)

        cache_delete_pattern("products:*")
        cache_delete("product_stats")
        cache_delete("product_vendors")

        print(f"[Sync] Synced {synced} products from data.db to product_cache")
        _set_sync_status(
            status="completed",
            finished_at=datetime.utcnow().isoformat() + "Z",
            synced=synced,
            total=total,
            error=None,
        )
    except Exception as e:
        traceback.print_exc()
        _set_sync_status(
            status="failed",
            finished_at=datetime.utcnow().isoformat() + "Z",
            error=str(e),
        )
    finally:
        _SYNC_LOCK.release()
