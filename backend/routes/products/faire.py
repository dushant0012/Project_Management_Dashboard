# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

def _import_faire_service():
    try:
        from faire_service import FaireService, normalize_sku
        return FaireService, normalize_sku
    except Exception:
        from backend.faire_service import FaireService, normalize_sku
        return FaireService, normalize_sku


def _faire_im_access_token() -> str | None:
    token = os.getenv("FAIRE_IM_ACCESS_TOKEN") or os.getenv("FAIRE_IM_API_KEY") or os.getenv("FAIRE_IM_TOKEN")
    if token:
        return token
    for env_path in (_backend_dir() / ".env", _backend_dir().parent / ".env"):
        if not env_path.exists():
            continue
        try:
            for line in env_path.read_text(encoding="utf-8").splitlines():
                key, sep, value = line.partition("=")
                if sep and key.strip() in {"FAIRE_IM_ACCESS_TOKEN", "FAIRE_IM_API_KEY", "FAIRE_IM_TOKEN"}:
                    token = value.strip().strip('"').strip("'")
                    if token:
                        os.environ["FAIRE_IM_ACCESS_TOKEN"] = token
                        return token
        except Exception:
            continue
    return None


def _faire_im_service(FaireService):
    token = _faire_im_access_token()
    if not token:
        raise ValueError("Faire IM access token is required. Set FAIRE_IM_ACCESS_TOKEN.")
    return FaireService(access_token=token)

def _legacy_faire_card(style_number: str) -> dict | None:
    legacy = cache_get(f"card:{style_number}:faire")
    if isinstance(legacy, dict) and legacy.get("variants"):
        legacy["store_name"] = "faire"
        legacy["store_status"] = legacy.get("store_status") or "active"
        legacy["store_product_id"] = legacy.get("store_product_id") or "faire"
        return legacy
    return None


def _faire_variants_by_sku(service) -> dict:
    now = time.time()
    cached = _FAIRE_VARIANTS_CACHE.get("variants")
    if cached is not None and now - float(_FAIRE_VARIANTS_CACHE.get("loaded_at") or 0) < _FAIRE_VARIANTS_TTL:
        return cached

    redis_cached = cache_get("faire:variants_by_sku:v1")
    if isinstance(redis_cached, dict):
        _FAIRE_VARIANTS_CACHE["variants"] = redis_cached
        _FAIRE_VARIANTS_CACHE["loaded_at"] = now
        return redis_cached

    variants = service.get_variants_by_sku()
    _FAIRE_VARIANTS_CACHE["variants"] = variants
    _FAIRE_VARIANTS_CACHE["loaded_at"] = now
    cache_set("faire:variants_by_sku:v1", variants, ttl=_FAIRE_VARIANTS_TTL)
    return variants


def _faire_sold_by_sku(service, days: int = 30) -> list[dict]:
    now = time.time()
    cache_key = f"faire:sold_by_sku:{days}d:v1"
    local = _FAIRE_SOLD_CACHE.get(cache_key)
    if local and now - float(local.get("loaded_at") or 0) < _FAIRE_SOLD_TTL:
        return local.get("sold") or []

    redis_cached = cache_get(cache_key)
    if isinstance(redis_cached, list):
        _FAIRE_SOLD_CACHE[cache_key] = {"loaded_at": now, "sold": redis_cached}
        return redis_cached

    created_at_min = (datetime.utcnow() - timedelta(days=days)).replace(microsecond=0).isoformat() + "Z"
    sold = service.get_total_sold_by_sku(created_at_min=created_at_min)
    _FAIRE_SOLD_CACHE[cache_key] = {"loaded_at": now, "sold": sold}
    cache_set(cache_key, sold, ttl=_FAIRE_SOLD_TTL)
    return sold


def _faire_daily_sold_for_style(style_number: str, days: int = 7) -> dict:
    cache_key = f"faire:daily_sold:{style_number}:{days}d:v1"
    cached = cache_get(cache_key)
    if cached:
        return cached

    end = datetime.utcnow().date()
    start = end - timedelta(days=days - 1)
    daily = {((start + timedelta(days=i)).isoformat()): 0 for i in range(days)}
    by_sku: dict[str, int] = {}
    style_key = str(style_number).strip().upper()

    try:
        FaireService, normalize_sku = _import_faire_service()
        service = FaireService()
        created_at_min = start.isoformat() + "T00:00:00Z"
        orders = service.get_orders(created_at_min=created_at_min)
        excluded_items = {"CANCELED"}

        for order in orders:
            date_key = str(order.get("created_at") or "")[:10]
            if date_key not in daily:
                continue
            for item in order.get("items", []):
                if str(item.get("state") or "").upper() in excluded_items:
                    continue
                sku = normalize_sku(item.get("sku"))
                if not sku.upper().startswith(style_key):
                    continue
                qty = _safe_int(item.get("quantity"), 0)
                daily[date_key] += qty
                by_sku[sku] = by_sku.get(sku, 0) + qty

        result = {
            "daily": [{"date": date, "sold": qty} for date, qty in sorted(daily.items())],
            "by_sku": by_sku,
            "source": "faire",
        }
    except Exception as exc:
        traceback.print_exc()
        result = {
            "daily": [{"date": date, "sold": qty} for date, qty in sorted(daily.items())],
            "by_sku": {},
            "source": "faire",
            "error": str(exc),
        }

    cache_set(cache_key, result, ttl=_FAIRE_SOLD_TTL)
    return result


def _empty_daily_returns(days: int) -> list[dict]:
    end = datetime.utcnow().date()
    start = end - timedelta(days=days - 1)
    return [
        {"date": (start + timedelta(days=i)).isoformat(), "returns": 0}
        for i in range(days)
    ]


def _row_value_ci(row, *names):
    if not row:
        return None
    keys = {str(k).lower(): k for k in row.keys()}
    for name in names:
        key = keys.get(str(name).lower())
        if key:
            return row[key]
    return None


def _safe_float(value, default=0.0) -> float:
    try:
        return float(value or 0)
    except Exception:
        return float(default)


def _dashboard_style_row(style_number: str):
    style = str(style_number or "").strip()
    if not style:
        return None
    try:
        conn = _get_data_db()
        cols = {
            str(r["name"]).lower()
            for r in conn.execute("PRAGMA table_info(dashboard)").fetchall()
        }
        style_col = "style" if "style" in cols else ("style_number" if "style_number" in cols else None)
        if not style_col:
            conn.close()
            return None

        candidates = [style]
        try:
            n = float(style)
            candidates.append(str(int(n)))
            candidates.append(f"{int(n)}.0")
        except Exception:
            pass
        candidates = list(dict.fromkeys([c for c in candidates if c]))
        placeholders = ",".join(["?"] * len(candidates))
        row = conn.execute(
            f"SELECT * FROM dashboard WHERE CAST({style_col} AS TEXT) IN ({placeholders}) LIMIT 1",
            tuple(candidates),
        ).fetchone()
        conn.close()
        return row
    except Exception:
        return None


def _style_candidates(style_number: str) -> list[str]:
    style = str(style_number or "").strip()
    if not style:
        return []
    candidates = [style]
    try:
        n = float(style)
        candidates.append(str(int(n)))
        candidates.append(f"{int(n)}.0")
    except Exception:
        pass
    return list(dict.fromkeys([c for c in candidates if c]))


def _style_image_url_from_data_db(style_number: str) -> str:
    """Resolve a production-sheet style thumbnail from data.db.

    Production-sheet tasks may store a plain style like "1144", while data.db
    can store vendor-prefixed styles/SKUs such as "NXB1144". Prefer exact
    dashboard rows, then prefix/suffix matches, then product rows.
    """
    candidates = _style_candidates(style_number)
    if not candidates:
        return ""

    conn = None
    try:
        conn = _get_data_db()
        dashboard_cols = {
            str(r["name"]).lower()
            for r in conn.execute("PRAGMA table_info(dashboard)").fetchall()
        }
        style_col = "style" if "style" in dashboard_cols else ("style_number" if "style_number" in dashboard_cols else None)

        if style_col:
            placeholders = ",".join(["?"] * len(candidates))
            row = conn.execute(
                f"""
                SELECT image_url
                FROM dashboard
                WHERE CAST({style_col} AS TEXT) IN ({placeholders})
                  AND COALESCE(image_url, '') != ''
                ORDER BY
                  CASE
                    WHEN UPPER(COALESCE(vendor, '')) = 'THE DRESS OUTLET' THEN 0
                    WHEN UPPER(COALESCE(vendor, '')) = 'MASTER PRODUCTS' THEN 1
                    ELSE 2
                  END,
                  id ASC
                LIMIT 1
                """,
                tuple(candidates),
            ).fetchone()
            if row and row["image_url"]:
                return str(row["image_url"]).strip()

            for candidate in candidates:
                row = conn.execute(
                    f"""
                    SELECT image_url
                    FROM dashboard
                    WHERE UPPER(CAST({style_col} AS TEXT)) LIKE UPPER(?)
                      AND COALESCE(image_url, '') != ''
                    ORDER BY
                      ABS(LENGTH(CAST({style_col} AS TEXT)) - LENGTH(?)) ASC,
                      CASE
                        WHEN UPPER(COALESCE(vendor, '')) = 'THE DRESS OUTLET' THEN 0
                        WHEN UPPER(COALESCE(vendor, '')) = 'MASTER PRODUCTS' THEN 1
                        ELSE 2
                      END,
                      id ASC
                    LIMIT 1
                    """,
                    (f"%{candidate}", candidate),
                ).fetchone()
                if row and row["image_url"]:
                    return str(row["image_url"]).strip()

        has_products = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'products'"
        ).fetchone()
        if has_products:
            for candidate in candidates:
                row = conn.execute(
                    """
                    SELECT image_url
                    FROM products
                    WHERE COALESCE(image_url, '') != ''
                      AND (
                        UPPER(COALESCE(sku, '')) = UPPER(?)
                        OR UPPER(COALESCE(sku, '')) LIKE UPPER(?)
                        OR UPPER(COALESCE(sku, '')) LIKE UPPER(?)
                        OR UPPER(COALESCE(title, '')) LIKE UPPER(?)
                        OR UPPER(COALESCE(handle, '')) LIKE UPPER(?)
                      )
                    ORDER BY
                      CASE
                        WHEN UPPER(COALESCE(sku, '')) = UPPER(?) THEN 0
                        WHEN UPPER(COALESCE(sku, '')) LIKE UPPER(?) THEN 1
                        WHEN UPPER(COALESCE(sku, '')) LIKE UPPER(?) THEN 2
                        ELSE 3
                      END,
                      CASE WHEN UPPER(COALESCE(store_name, '')) = 'TDO' THEN 0 ELSE 1 END,
                      id ASC
                    LIMIT 1
                    """,
                    (
                        candidate,
                        f"{candidate}-%",
                        f"%{candidate}-%",
                        f"%{candidate}%",
                        f"%{candidate}%",
                        candidate,
                        f"{candidate}-%",
                        f"%{candidate}-%",
                    ),
                ).fetchone()
                if row and row["image_url"]:
                    return str(row["image_url"]).strip()

        return ""
    except Exception as exc:
        print(f"[Products] Style image lookup failed for {style_number}: {exc}")
        return ""
    finally:
        if conn is not None:
            conn.close()



def _dashboard_style_row_for_store(style_number: str, store: str = "tdo", vendor: str | None = None):
    style = str(style_number or "").strip()
    store = str(store or "tdo").strip().lower()
    if not style:
        return None
    try:
        conn = _get_data_db()
        rows = conn.execute("SELECT * FROM dashboard WHERE style = ?", (style,)).fetchall()
        conn.close()
    except Exception:
        return None

    if not rows:
        return None

    vendor_key = str(vendor or "").strip().lower()
    is_faire_store = store == "faire" or store in DB_DRAWER_SOURCES
    if vendor_key and not (is_faire_store and vendor_key == "master products"):
        vendor_rows = [
            row for row in rows
            if str(row["vendor"] or "").strip().lower() == vendor_key
        ]
        if vendor_rows:
            rows = vendor_rows

    def has_value(row, key: str) -> bool:
        try:
            value = row[key]
        except Exception:
            return False
        return value is not None and str(value).strip() not in {"", "none", "None"}

    if is_faire_store:
        product_key = f"{store}_product_id"
        sku_key = f"{store}_sku"
        link_key = f"{store}_store_link"
        status_key = f"{store}_status"
        for row in rows:
            if has_value(row, sku_key) and str(row[status_key] or "").strip().lower() in ("active", "published"):
                return row
        for row in rows:
            if has_value(row, sku_key):
                return row
        for row in rows:
            if (has_value(row, product_key) or has_value(row, link_key)) and str(row[status_key] or "").strip().lower() in ("active", "published"):
                return row
        for row in rows:
            if has_value(row, product_key) or has_value(row, link_key):
                return row
        for row in rows:
            if has_value(row, status_key):
                return row
        return rows[0]

    product_key = f"{store}_product_id"
    status_key = f"{store}_status"
    for row in rows:
        if has_value(row, product_key):
            return row
    for row in rows:
        if has_value(row, status_key):
            return row
    return rows[0]


def _dashboard_merged_store_maps(style_number: str) -> tuple[dict, dict]:
    status_map = {store: "none" for store in STORE_NAMES}
    product_id_map = {store: None for store in STORE_NAMES}
    status_map["faire"] = "none"
    product_id_map["faire"] = None
    for source in DB_DRAWER_SOURCES:
        status_map[source] = "none"
        product_id_map[source] = None

    style = str(style_number or "").strip()
    if not style:
        return status_map, product_id_map

    def has_value(value) -> bool:
        return value is not None and str(value).strip() not in {"", "none", "None"}

    try:
        conn = _get_data_db()
        rows = conn.execute("SELECT * FROM dashboard WHERE style = ?", (style,)).fetchall()
        conn.close()
    except Exception:
        return status_map, product_id_map

    for row in rows:
        for store in STORE_NAMES:
            pid = row[f"{store}_product_id"]
            status = row[f"{store}_status"] or "none"
            if product_id_map[store] is None and has_value(pid):
                product_id_map[store] = pid
            if status_map[store] == "none" and has_value(status):
                status_map[store] = status

        faire_pid = row["faire_product_id"] if "faire_product_id" in row.keys() else None
        faire_link = row["faire_store_link"] if "faire_store_link" in row.keys() else None
        faire_status = row["faire_status"] if "faire_status" in row.keys() else None
        if product_id_map["faire"] is None and (has_value(faire_pid) or has_value(faire_link)):
            product_id_map["faire"] = faire_pid or "faire"
        if status_map["faire"] == "none" and (has_value(faire_status) or has_value(faire_pid) or has_value(faire_link)):
            status_map["faire"] = faire_status or "active"

        for source in DB_DRAWER_SOURCES:
            source_pid = row[f"{source}_product_id"] if f"{source}_product_id" in row.keys() else None
            source_link = row[f"{source}_store_link"] if f"{source}_store_link" in row.keys() else None
            source_status = row[f"{source}_status"] if f"{source}_status" in row.keys() else None
            if product_id_map[source] is None and (has_value(source_pid) or has_value(source_link)):
                product_id_map[source] = source_pid or source
            if status_map[source] == "none" and (has_value(source_status) or has_value(source_pid) or has_value(source_link)):
                status_map[source] = source_status or "active"

    return status_map, product_id_map

def _return_rate_for_style(style_number: str, days: int) -> float:
    preferred = "return_rate_30d"
    if days >= 90:
        preferred = "return_rate_90d"
    elif days >= 60:
        preferred = "return_rate_60d"

    dash_row = _dashboard_style_row(style_number)
    if dash_row:
        if days >= 90:
            rate = _row_value_ci(dash_row, "return_rate_90d", "returns_rate_90d")
            if _safe_float(rate) > 0:
                return _safe_float(rate)
        elif days >= 60:
            rate = _row_value_ci(dash_row, "return_rate_60d", "returns_rate_60d", "return_rate_90d")
            if _safe_float(rate) > 0:
                return _safe_float(rate)
        else:
            rate = _row_value_ci(dash_row, "return_rate_30d", "returns_rate_30d", "return_rate_90d")
            if _safe_float(rate) > 0:
                return _safe_float(rate)

        if days >= 90:
            ret = _row_value_ci(dash_row, "returns_90d", "units_returned_90d", "refunds_90d")
            sold = _row_value_ci(dash_row, "units_sold_90d", "sold_90d")
        elif days >= 60:
            ret = _row_value_ci(dash_row, "returns_60d", "units_returned_60d", "refunds_60d")
            sold = _row_value_ci(dash_row, "units_sold_60d", "sold_60d")
        else:
            ret = _row_value_ci(dash_row, "returns_30d", "units_returned_30d", "refunds_30d", "return_count_30d")
            sold = _row_value_ci(dash_row, "units_sold_30d", "sold_30d")
        ret_n = _safe_float(ret)
        sold_n = _safe_float(sold)
        if sold_n > 0 and ret_n > 0:
            return (ret_n / sold_n) * 100.0

    with get_db() as conn:
        cols = {
            str(r["name"]).lower()
            for r in conn.execute("PRAGMA table_info(product_cache)").fetchall()
        }
        rate_candidates = [
            preferred,
            "return_rate_30d",
            "return_rate_60d",
            "return_rate_90d",
            "returns_rate_30d",
            "returns_rate_60d",
            "returns_rate_90d",
        ]
        available_rate_cols = [c for c in rate_candidates if c.lower() in cols]

        if available_rate_cols:
            select_expr = ", ".join([f"{c} AS {c}" for c in available_rate_cols])
            row = conn.execute(
                f"SELECT {select_expr} FROM product_cache WHERE style_number = ?",
                (style_number,),
            ).fetchone()
            if row:
                for c in available_rate_cols:
                    val = _safe_float(row[c])
                    if val > 0:
                        return val

        # Fallback: derive % from count/sold if only raw counters exist.
        returns_col = None
        sold_col = None
        if days >= 90:
            for c in ("returns_90d", "units_returned_90d", "refunds_90d"):
                if c.lower() in cols:
                    returns_col = c
                    break
            for c in ("units_sold_90d", "sold_90d"):
                if c.lower() in cols:
                    sold_col = c
                    break
        elif days >= 60:
            for c in ("returns_60d", "units_returned_60d", "refunds_60d"):
                if c.lower() in cols:
                    returns_col = c
                    break
            for c in ("units_sold_60d", "sold_60d"):
                if c.lower() in cols:
                    sold_col = c
                    break
        else:
            for c in ("returns_30d", "units_returned_30d", "refunds_30d", "return_count_30d"):
                if c.lower() in cols:
                    returns_col = c
                    break
            for c in ("units_sold_30d", "sold_30d"):
                if c.lower() in cols:
                    sold_col = c
                    break

        if not returns_col or not sold_col:
            return 0.0

        row = conn.execute(
            f"SELECT {returns_col} AS ret, {sold_col} AS sold FROM product_cache WHERE style_number = ?",
            (style_number,),
        ).fetchone()
        if not row:
            return 0.0

        try:
            ret = _safe_float(row["ret"])
            sold = _safe_float(row["sold"])
            if sold <= 0:
                return 0.0
            return (ret / sold) * 100.0
        except Exception:
            return 0.0


def _estimate_daily_returns_from_sold(style_number: str, days: int) -> dict:
    def _window_columns() -> tuple[list[str], list[str]]:
        if days >= 90:
            return (
                ["returns_90d", "units_returned_90d", "refunds_90d", "return_count_90d"],
                ["units_sold_90d", "sold_90d"],
            )
        if days >= 60:
            return (
                ["returns_60d", "units_returned_60d", "refunds_60d", "return_count_60d"],
                ["units_sold_60d", "sold_60d"],
            )
        return (
            ["returns_30d", "units_returned_30d", "refunds_30d", "return_count_30d"],
            ["units_sold_30d", "sold_30d"],
        )

    def _db_window_totals() -> tuple[float, float]:
        dash_row = _dashboard_style_row(style_number)
        if dash_row:
            ret_candidates, sold_candidates = _window_columns()
            ret = _safe_float(_row_value_ci(dash_row, *ret_candidates))
            sold = _safe_float(_row_value_ci(dash_row, *sold_candidates))
            if ret > 0 or sold > 0:
                return ret, sold

        with get_db() as conn:
            cols = {
                str(r["name"]).lower()
                for r in conn.execute("PRAGMA table_info(product_cache)").fetchall()
            }
            ret_candidates, sold_candidates = _window_columns()
            ret_col = next((c for c in ret_candidates if c.lower() in cols), None)
            sold_col = next((c for c in sold_candidates if c.lower() in cols), None)
            if not ret_col and not sold_col:
                return 0.0, 0.0

            select_parts = []
            if ret_col:
                select_parts.append(f"{ret_col} AS ret")
            if sold_col:
                select_parts.append(f"{sold_col} AS sold")
            row = conn.execute(
                f"SELECT {', '.join(select_parts)} FROM product_cache WHERE style_number = ?",
                (style_number,),
            ).fetchone()
            if not row:
                return 0.0, 0.0
            ret = _safe_float(row["ret"] if "ret" in row.keys() else 0)
            sold = _safe_float(row["sold"] if "sold" in row.keys() else 0)
            return ret, sold

    try:
        from services.shopify_service import fetch_style_orders
        sold = fetch_style_orders(style_number, days).get("daily", []) or []
    except Exception:
        sold = []

    rate_pct = _return_rate_for_style(style_number, days)
    if not sold:
        sold = _empty_daily_returns(days)
        return {
            "daily": sold,
            "source": "estimated",
            "rate_pct": rate_pct,
        }

    daily = []
    sold_total = 0
    for row in sold:
        qty = int(row.get("sold") or 0)
        sold_total += qty
        est = round((qty * rate_pct) / 100.0, 2) if rate_pct > 0 else 0
        daily.append({"date": row.get("date"), "returns": est})

    # If live sold lookup returns zeros, fallback to DB counters so chart is still meaningful.
    if sold_total <= 0 and daily:
        returns_total, sold_total_db = _db_window_totals()
        if returns_total <= 0 and sold_total_db > 0 and rate_pct > 0:
            returns_total = (sold_total_db * rate_pct) / 100.0
        if returns_total > 0:
            rounded_total = max(int(round(returns_total)), 1)
            base = rounded_total // len(daily)
            remainder = rounded_total % len(daily)
            for idx, row in enumerate(daily):
                row["returns"] = base + (1 if idx < remainder else 0)

    return {
        "daily": daily,
        "source": "estimated",
        "rate_pct": rate_pct,
    }


def _redo_rows(payload: dict) -> list[dict]:
    if not isinstance(payload, dict):
        return []
    for key in ("returns", "orders", "data", "results", "items"):
        value = payload.get(key)
        if isinstance(value, list):
            return value
        if isinstance(value, dict):
            nested = value.get("items")
            if isinstance(nested, list):
                return nested
    return []


def _redo_date_key(row: dict) -> str:
    for key in ("created_at", "createdAt", "updated_at", "updatedAt", "processed_at", "processedAt", "returned_at", "return_date"):
        raw = str(row.get(key) or "").strip()
        if raw:
            return raw[:10]
    return ""


def _redo_item_qty(item: dict) -> float:
    for key in ("quantity", "qty", "returned_quantity", "return_quantity", "units_returned", "count"):
        val = item.get(key)
        if val is None:
            continue
        try:
            return float(val)
        except Exception:
            continue
    return 1.0


def _redo_item_matches_style(item: dict, style_upper: str) -> bool:
    def _norm_style(value: str) -> str:
        v = str(value or "").strip().upper()
        if v.startswith("DD"):
            v = v[2:]
        return v

    def _candidate_values(obj: dict) -> list[str]:
        values: list[str] = []
        for key in ("sku", "style", "style_number", "styleNumber", "product_sku", "productSku", "product_style_number"):
            values.append(str(obj.get(key) or ""))
        for key in ("product_name", "productName", "productTitle", "name", "title", "variantSku", "variant_sku"):
            values.append(str(obj.get(key) or ""))
        product = obj.get("product") if isinstance(obj.get("product"), dict) else {}
        variant = obj.get("variant") if isinstance(obj.get("variant"), dict) else {}
        for source in (product, variant):
            for key in ("sku", "name", "title", "externalId", "external_id", "id"):
                values.append(str(source.get(key) or ""))
        return values

    target = _norm_style(style_upper)
    for raw in _candidate_values(item):
        value = _norm_style(raw)
        if value and (value.startswith(target) or f"-{target}" in value or target in value):
            return True
    return False

def _redo_row_return_qty_for_style(row: dict, style_upper: str) -> float:
    total = 0.0
    item_keys = ("line_items", "lineItems", "items", "order_items", "orderItems", "products")
    items = []
    for key in item_keys:
        value = row.get(key)
        if isinstance(value, list):
            items = value
            break
    if not items:
        items = [row]

    for item in items:
        if not isinstance(item, dict):
            continue
        if _redo_item_matches_style(item, style_upper):
            total += _redo_item_qty(item)
    return total


def _redo_daily_returns_for_style(style_number: str, days: int) -> dict:
    token = settings.REDO_API or os.getenv("REDO_API_TOKEN") or os.getenv("API_TOKEN")
    store_id = settings.REDO_STORE_ID or os.getenv("REDO_STORE_ID") or os.getenv("STORE_ID")
    if not token or not store_id:
        return {"daily": _empty_daily_returns(days), "source": "redo", "error": "missing_redo_credentials"}

    base_url = (settings.REDO_BASE_URL or os.getenv("REDO_API_BASE_URL") or "https://api.getredo.com/v2.2").rstrip("/")
    end = datetime.utcnow().date()
    start = end - timedelta(days=days - 1)
    min_date = start.isoformat()
    daily = {((start + timedelta(days=i)).isoformat()): 0.0 for i in range(days)}
    style_upper = str(style_number or "").strip().upper()

    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    cursor = None
    pages = 0

    try:
        while pages < 12:
            pages += 1
            params = {"limit": 200, "updated_at_min": f"{min_date}T00:00:00Z"}
            if cursor:
                headers["X-Page-Continue"] = cursor
            response = requests.get(
                f"{base_url}/stores/{store_id}/returns",
                headers=headers,
                params=params,
                timeout=10,
            )
            response.raise_for_status()
            payload = response.json() if response.content else {}
            rows = _redo_rows(payload)
            if not rows:
                break

            for row in rows:
                if not isinstance(row, dict):
                    continue
                date_key = _redo_date_key(row)
                if date_key not in daily:
                    continue
                daily[date_key] += _redo_row_return_qty_for_style(row, style_upper)

            next_cursor = response.headers.get("X-Page-Next") or response.headers.get("x-page-next") or payload.get("cursor") or payload.get("next_cursor") or payload.get("nextCursor")
            if not next_cursor:
                break
            cursor = str(next_cursor)
    except Exception as exc:
        return {"daily": [{"date": k, "returns": round(v, 2)} for k, v in sorted(daily.items())], "source": "redo", "error": str(exc)}

    return {"daily": [{"date": k, "returns": round(v, 2)} for k, v in sorted(daily.items())], "source": "redo"}


def _faire_matches_style(service, normalize_sku, style_number: str) -> list[dict]:
    variants_by_sku = _faire_variants_by_sku(service)
    matched = []
    style_key = str(style_number).strip().upper()
    for variant in (variants_by_sku or {}).values():
        raw_sku = str(variant.get("raw_sku") or variant.get("sku") or "")
        display_sku = str(variant.get("display_sku") or normalize_sku(raw_sku) or raw_sku)
        if not raw_sku and not display_sku:
            continue
        if display_sku.upper().startswith(style_key) or raw_sku.upper().startswith(style_key):
            matched.append({**variant, "raw_sku": raw_sku, "display_sku": display_sku})
    return matched


def _faire_im_products_for_style(service, style_number: str) -> tuple[list[dict], list[str]]:
    data_conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0)
    data_conn.row_factory = sqlite3.Row
    try:
        columns = {row[1] for row in data_conn.execute("PRAGMA table_info(dashboard)").fetchall()}
        if "faire_im_sku" not in columns:
            return [], []
        rows = data_conn.execute(
            """
            SELECT DISTINCT faire_im_sku, faire_im_product_id
              FROM dashboard
             WHERE style = ?
               AND (COALESCE(TRIM(faire_im_sku), '') != '' OR COALESCE(TRIM(faire_im_product_id), '') != '')
            """,
            (style_number,),
        ).fetchall()
    finally:
        data_conn.close()

    db_skus = [str(row["faire_im_sku"] or "").strip() for row in rows if str(row["faire_im_sku"] or "").strip()]
    product_ids = list(dict.fromkeys(str(row["faire_im_product_id"] or "").strip() for row in rows if str(row["faire_im_product_id"] or "").strip()))
    products: list[dict] = []
    for product_id in product_ids:
        try:
            product = service._get(f"products/{product_id}")
            if isinstance(product, dict):
                products.append(product)
        except Exception as exc:
            print(f"[Faire IM] Product lookup failed for {product_id}: {exc}")

    return products, db_skus


def _faire_im_variant_ids_for_style(service, normalize_sku, style_number: str) -> tuple[list[str], list[str]]:
    products, db_skus = _faire_im_products_for_style(service, style_number)
    if not products:
        return [], db_skus

    target_skus = {sku.upper() for sku in db_skus}
    target_skus.update(str(normalize_sku(sku) or "").upper() for sku in db_skus)
    target_skus.discard("")

    matching_product_ids: set[str] = set()
    for product in products:
        product_id = str(product.get("id") or "").strip()
        product_variants = product.get("variants", []) or []
        if not target_skus and product_id:
            matching_product_ids.add(product_id)
            continue
        for variant in product_variants:
            raw_sku = str(variant.get("sku") or "").strip()
            display_sku = str(normalize_sku(raw_sku) or raw_sku).strip()
            if raw_sku.upper() in target_skus or display_sku.upper() in target_skus:
                if product_id:
                    matching_product_ids.add(product_id)
                break

    variant_ids: list[str] = []
    for product in products:
        product_id = str(product.get("id") or "").strip()
        if matching_product_ids and product_id not in matching_product_ids:
            continue
        for variant in product.get("variants", []) or []:
            variant_id = variant.get("id") or variant.get("product_variant_id")
            if variant_id:
                variant_ids.append(str(variant_id))

    return list(dict.fromkeys(variant_ids)), db_skus

def _faire_variants_for_db(variants: list[dict], normalize_sku) -> list[dict]:
    """Faire variants in the Shopify-variant shape `_save_live_store_inventory` stores.

    `price` is Faire's own wholesale price, so the Sync tab compares like with like.
    Stock is the `available_quantity` Faire already returns on each variant; the
    separate by-skus inventory endpoint rejects a whole batch when any SKU is
    shared by two variants, and costs one call per 50 SKUs. A variant Faire sent
    no quantity for is untracked (NULL), never "0 left".
    """
    rows = []
    for variant in variants:
        variant_id = variant.get("id") or variant.get("product_variant_id")
        raw_sku = str(variant.get("sku") or "").strip()
        if not variant_id or not raw_sku:
            continue
        display_sku = str(normalize_sku(raw_sku) or raw_sku)
        wholesale = _faire_wholesale_price(variant)
        quantity = variant.get("available_quantity")
        rows.append({
            "id": str(variant_id),
            "sku": display_sku,
            "title": variant.get("name") or variant.get("title") or display_sku,
            "option1": variant.get("color") or variant.get("option1") or _faire_option_value(variant, "Color"),
            "option2": variant.get("size") or variant.get("option2") or _faire_option_value(variant, "Size"),
            "price": f"{wholesale:.2f}" if wholesale is not None else "",
            "inventory_management": "faire" if quantity is not None else "",
            "inventory_quantity": _safe_int(quantity),
            "faire_product_id": str(variant.get("product_id") or ""),
            "raw_sku": raw_sku,
        })
    return rows


def _faire_style_for_sku(display_sku: str, styles: dict[str, str], longest_first: list[str] | None = None) -> str | None:
    """Dashboard style a Faire SKU belongs to: `STYLE-COLOR-SIZE`, else the longest style prefix."""
    parts = display_sku.rsplit("-", 2)
    head = (parts[0] if len(parts) >= 2 else display_sku).upper()
    if head in styles:
        return styles[head]
    sku = display_sku.upper()
    for key in (longest_first if longest_first is not None else sorted(styles, key=len, reverse=True)):
        if sku.startswith(key):
            return styles[key]
    return None


_faire_sync_lock = threading.Lock()


def _faire_im_dashboard_maps(conn: sqlite3.Connection) -> tuple[dict[str, str], dict[str, str]]:
    """Dashboard's own Faire IM links: faire_im_product_id -> style, faire_im_sku -> style.

    Faire IM SKUs do not have to start with the style number, so the drawer finds
    them through these columns; the Sync tab has to do the same.
    """
    columns = {r[1] for r in conn.execute("PRAGMA table_info(dashboard)").fetchall()}
    by_product: dict[str, str] = {}
    by_sku: dict[str, str] = {}
    if "faire_im_product_id" in columns:
        for style, pid in conn.execute("SELECT style, faire_im_product_id FROM dashboard WHERE COALESCE(TRIM(faire_im_product_id), '') != ''"):
            by_product.setdefault(str(pid).strip(), str(style).strip())
    if "faire_im_sku" in columns:
        for style, sku in conn.execute("SELECT style, faire_im_sku FROM dashboard WHERE COALESCE(TRIM(faire_im_sku), '') != ''"):
            by_sku.setdefault(str(sku).strip().upper(), str(style).strip())
    return by_product, by_sku


def _faire_style_for_row(row: dict, styles: dict[str, str], longest_first: list[str],
                         by_product: dict[str, str], by_sku: dict[str, str]) -> str | None:
    return (
        by_product.get(row.get("faire_product_id") or "")
        or by_sku.get(str(row.get("raw_sku") or "").upper())
        or by_sku.get(str(row.get("sku") or "").upper())
        or _faire_style_for_sku(row["sku"], styles, longest_first)
    )


def sync_faire_inventory() -> dict:
    """Store Faire / Faire IM variant price + stock in product_variants so the Sync tab can match them to TDO.

    A store is only reconciled after its whole API read succeeded, so a Faire
    outage leaves the last known data in place instead of emptying it.
    """
    if not _faire_sync_lock.acquire(blocking=False):
        return {"skipped": "A Faire inventory sync is already running"}
    try:
        return _sync_faire_inventory_locked()
    finally:
        _faire_sync_lock.release()


def _sync_faire_inventory_locked() -> dict:
    FaireService, normalize_sku = _import_faire_service()
    data_conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0)
    try:
        styles = {str(r[0]).strip().upper(): str(r[0]).strip() for r in data_conn.execute("SELECT DISTINCT style FROM dashboard") if r[0]}
        im_by_product, im_by_sku = _faire_im_dashboard_maps(data_conn)
    finally:
        data_conn.close()

    longest_first = sorted(styles, key=len, reverse=True)
    checked_at = datetime.now(timezone.utc).isoformat()
    report: dict[str, dict] = {}
    for store in _FAIRE_STORES:
        try:
            service = _faire_im_service(FaireService) if store == "faire_im" else FaireService()
            variants = [
                {**v, "product_id": v.get("product_id") or product.get("id")}
                for product in service.get_products() for v in product.get("variants", []) or []
            ]
            by_product, by_sku = (im_by_product, im_by_sku) if store == "faire_im" else ({}, {})
            rows = _faire_variants_for_db(variants, normalize_sku)
            by_style: dict[str, list[dict]] = {}
            for row in rows:
                style = _faire_style_for_row(row, styles, longest_first, by_product, by_sku)
                if style:
                    by_style.setdefault(style, []).append(row)
            with background_sync_context(), get_db() as conn:
                for style, style_rows in by_style.items():
                    _save_live_store_inventory(conn, store, f"{store}:{style}", style_rows, checked_at)
                if by_style:
                    keep = [f"{store}:{style}" for style in by_style]
                    conn.execute(
                        f"DELETE FROM product_variants WHERE LOWER(store_name) = ? AND product_id NOT IN ({','.join('?' * len(keep))})",
                        [store, *keep],
                    )
                conn.commit()
            matched = sum(len(v) for v in by_style.values())
            report[store] = {"styles": len(by_style), "variants": matched, "unmatched": len(rows) - matched}
        except Exception as exc:
            print(f"[Faire] Inventory sync failed for {store}: {exc}")
            report[store] = {"error": str(exc)}
    cache_delete_pattern("products:*")
    return report


@router.post("/faire/sync-inventory")
async def faire_sync_inventory(user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only admins can sync Faire inventory.")
    return {"ok": True, "stores": await run_in_threadpool(sync_faire_inventory)}


def _faire_availability(style_number: str) -> dict:
    cache_key = f"faire_available:v3:{style_number}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    result = {"status": "none", "product_id": None, "error": ""}
    try:
        FaireService, normalize_sku = _import_faire_service()
        service = FaireService()
        matched = _faire_matches_style(service, normalize_sku, style_number)
        if matched:
            result = {"status": "active", "product_id": "faire", "count": len(matched), "error": ""}
    except Exception as exc:
        legacy = _legacy_faire_card(style_number)
        if legacy:
            result = {"status": "active", "product_id": "faire", "error": ""}
        else:
            result = {"status": "unavailable", "product_id": None, "error": str(exc)}

    cache_set(cache_key, result, ttl=900)
    return result


def _faire_card_for_style(style_number: str, row: sqlite3.Row) -> dict:
    """Return Faire drawer data when the optional Faire service is available."""
    statuses = _base_store_statuses(row)
    product_ids = _base_store_product_ids(row)

    def row_value(name: str, default=None):
        return row[name] if name in row.keys() else default

    faire_pid = row_value("faire_product_id")
    faire_status = row_value("faire_status") or ("active" if faire_pid else "unavailable")
    faire_price = row_value("faire_price")
    faire_wholesale_price = row_value("faire_compare_at")
    faire_admin = row_value("faire_admin_link") or ""
    faire_link = row_value("faire_store_link") or ""

    base = {
        "style_number": row["style"],
        "vendor": row["vendor"],
        "admin_link": faire_admin,
        "product_url": faire_link,
        "date_created": row["created_at"],
        "published_at": None,
        "current_target_tags": row["tags"] or "",
        "listing_notes": row["notes"] or "",
        "image_url": row["image_url"] or "",
        "total_inventory": row["total_inventory"] or 0,
        "store_name": "faire",
        "store_product_id": faire_pid,
        "store_status": faire_status,
        "store_price": faire_price,
        "store_compare_at": faire_wholesale_price,
        "all_store_statuses": {**statuses, "faire": faire_status},
        "all_store_product_ids": {**product_ids, "faire": faire_pid},
        "variants": [],
        "images": [],
        "first_image_url": row["image_url"] or "",
        "image_count": 0,
        "colors": [],
        "size_grid": {"headers": [], "inventory": []},
        "total_stock": row["total_inventory"] or 0,
        "retail_price": faire_price,
        "wholesale_price": faire_wholesale_price,
        "tdo_active": bool(faire_pid or (faire_status not in ("none", "unavailable", None))),
        "faire_error": "",
    }

    try:
        FaireService, normalize_sku = _import_faire_service()
    except Exception as exc:
        base["faire_error"] = f"Faire service not available: {exc}"
        return base

    try:
        service = FaireService()
        matched_variants = _faire_matches_style(service, normalize_sku, style_number)
        sold_lookup = _faire_sold_lookup(_faire_sold_by_sku(service, days=30))

        matched = []
        raw_skus: list[str] = []
        for variant in matched_variants:
            raw_sku = str(variant.get("raw_sku") or "")
            display_sku = str(variant.get("display_sku") or raw_sku)
            raw_skus.append(raw_sku)
            price = _faire_price(variant)
            wholesale_price = _faire_wholesale_price(variant)
            color = variant.get("color") or variant.get("option1") or _faire_option_value(variant, "Color")
            size = variant.get("size") or variant.get("option2") or _faire_option_value(variant, "Size")
            matched.append({
                "variant_id": variant.get("id") or raw_sku or display_sku,
                "sku": display_sku,
                "raw_sku": raw_sku,
                "title": variant.get("name") or variant.get("title") or display_sku,
                "price": f"{price:.2f}" if price is not None else "",
                "wholesale_price": f"{wholesale_price:.2f}" if wholesale_price is not None else "",
                "inventory_quantity": 0,
                "color": color,
                "size": size,
                "option1": color,
                "option2": size,
                "store_name": "FAIRE",
                "sold_30d": sold_lookup.get(raw_sku.upper(), sold_lookup.get(display_sku.upper(), 0)),
            })

        inventory = service.get_inventory_by_skus(raw_skus[:50]) if raw_skus else {}
        for variant in matched:
            raw_sku = variant.get("raw_sku") or variant.get("sku") or ""
            display_sku = variant.get("sku") or raw_sku
            variant["inventory_quantity"] = _faire_inventory_quantity(inventory, raw_sku, display_sku, variant.get("inventory_quantity") or 0)

        prices = [_safe_float(v.get("price")) for v in matched]
        prices = [p for p in prices if p is not None]
        wholesale_prices = [_float_or_none(v.get("wholesale_price")) for v in matched]
        wholesale_prices = [p for p in wholesale_prices if p is not None]

        color_map: dict[str, dict] = {}
        size_map: dict[str, int] = {}
        for variant in matched:
            inventory_qty = _safe_int(variant.get("inventory_quantity"))
            color = variant.get("color") or ""
            size = variant.get("size") or ""
            if color:
                color_map.setdefault(color, {"name": color, "inventory": 0, "variants": 0})
                color_map[color]["inventory"] += inventory_qty
                color_map[color]["variants"] += 1
            if size:
                size_map[size] = size_map.get(size, 0) + inventory_qty

        from services.variant_sync import sort_sizes
        sorted_sizes = sort_sizes(list(size_map.keys()))

        base.update({
            "store_status": "active" if matched else "none",
            "store_product_id": "faire" if matched else None,
            "all_store_statuses": {**statuses, "faire": "active" if matched else "none"},
            "all_store_product_ids": {**product_ids, "faire": "faire" if matched else None},
            "variants": matched,
            "colors": sorted(color_map.values(), key=lambda x: x["inventory"], reverse=True),
            "size_grid": {"headers": sorted_sizes, "inventory": [size_map.get(s, 0) for s in sorted_sizes]},
            "total_stock": sum(_safe_int(v.get("inventory_quantity")) for v in matched),
            "retail_price": min(prices) if prices else None,
            "wholesale_price": min(wholesale_prices) if wholesale_prices else faire_wholesale_price,
            "tdo_active": bool(matched),
            "faire_error": "",
        })
    except Exception as exc:
        traceback.print_exc()
        base["faire_error"] = f"Faire API error: {exc}"

    return base

def _faire_im_variants_for_style(service, normalize_sku, style_number: str) -> tuple[list[dict], list[str]]:
    variant_ids, db_skus = _faire_im_variant_ids_for_style(service, normalize_sku, style_number)
    if not variant_ids:
        return [], db_skus
    wanted_ids = set(variant_ids)
    products, _ = _faire_im_products_for_style(service, style_number)
    variants: list[dict] = []
    raw_skus: list[str] = []
    for product in products:
        for variant in product.get("variants", []) or []:
            variant_id = str(variant.get("id") or variant.get("product_variant_id") or "").strip()
            if variant_id not in wanted_ids:
                continue
            raw_sku = str(variant.get("sku") or "").strip()
            display_sku = str(normalize_sku(raw_sku) or raw_sku).strip()
            price = _faire_price(variant)
            wholesale_price = _faire_wholesale_price(variant)
            color = variant.get("color") or variant.get("option1") or _faire_option_value(variant, "Color")
            size = variant.get("size") or variant.get("option2") or _faire_option_value(variant, "Size")
            raw_skus.append(raw_sku)
            variants.append({
                "variant_id": variant_id,
                "sku": display_sku,
                "raw_sku": raw_sku,
                "title": variant.get("name") or variant.get("title") or display_sku,
                "price": f"{price:.2f}" if price is not None else "",
                "wholesale_price": f"{wholesale_price:.2f}" if wholesale_price is not None else "",
                "inventory_quantity": 0,
                "color": color,
                "size": size,
                "option1": color,
                "option2": size,
                "store_name": "FAIRE_IM",
                "sold_30d": 0,
            })
    inventory = service.get_inventory_by_skus(raw_skus[:50]) if raw_skus else {}
    for variant in variants:
        raw_sku = variant.get("raw_sku") or variant.get("sku") or ""
        display_sku = variant.get("sku") or raw_sku
        variant["inventory_quantity"] = _faire_inventory_quantity(inventory, raw_sku, display_sku, variant.get("inventory_quantity") or 0)
    return variants, db_skus

def _db_drawer_card_for_style(store: str, row: sqlite3.Row) -> dict:
    """Return read-only drawer data for non-Shopify DB-backed sources."""
    statuses = _base_store_statuses(row)
    product_ids = _base_store_product_ids(row)

    def row_value(name: str, default=None):
        return row[name] if name in row.keys() else default

    for source in DB_DRAWER_SOURCES:
        source_pid = row_value(f"{source}_product_id")
        source_link = row_value(f"{source}_store_link")
        source_status = row_value(f"{source}_status") or "none"
        statuses[source] = source_status
        product_ids[source] = source_pid or (source if source_link and str(source_link).strip() else None)

    store_product_id = row_value(f"{store}_product_id")
    store_link = row_value(f"{store}_store_link") or ""
    admin_link = row_value(f"{store}_admin_link") or ""
    store_status = row_value(f"{store}_status") or "none"
    store_price = row_value(f"{store}_price")
    store_compare_at = row_value(f"{store}_compare_at")
    if not store_product_id and store_link:
        store_product_id = store
    if (not store_status or str(store_status).strip().lower() == "none") and (store_product_id or store_link):
        store_status = "active"

    variants: list[dict] = []
    colors: list[dict] = []
    size_grid = {"headers": [], "inventory": []}
    total_stock = row["total_inventory"] or 0
    image_count = 0
    if store == "faire_im" and row_value("faire_im_sku"):
        try:
            FaireService, normalize_sku = _import_faire_service()
            service = _faire_im_service(FaireService)
            variants, _db_skus = _faire_im_variants_for_style(service, normalize_sku, str(row["style"]))
            color_map: dict[str, dict] = {}
            size_map: dict[str, int] = {}
            for variant in variants:
                inventory_qty = _safe_int(variant.get("inventory_quantity"))
                color = variant.get("color") or ""
                size = variant.get("size") or ""
                if color:
                    color_map.setdefault(color, {"name": color, "inventory": 0, "variants": 0})
                    color_map[color]["inventory"] += inventory_qty
                    color_map[color]["variants"] += 1
                if size:
                    size_map[size] = size_map.get(size, 0) + inventory_qty
            from services.variant_sync import sort_sizes
            sorted_sizes = sort_sizes(list(size_map.keys()))
            colors = sorted(color_map.values(), key=lambda x: x["inventory"], reverse=True)
            size_grid = {"headers": sorted_sizes, "inventory": [size_map.get(s, 0) for s in sorted_sizes]}
            total_stock = sum(_safe_int(v.get("inventory_quantity")) for v in variants)
            image_count = len({v.get("sku") for v in variants if v.get("sku")})
        except Exception as exc:
            print(f"[Faire IM] Could not load variants for {row['style']}: {exc}")

    return {
        "style_number": row["style"],
        "vendor": row["vendor"],
        "admin_link": admin_link,
        "product_url": store_link,
        "date_created": row["created_at"],
        "published_at": None,
        "current_target_tags": row["tags"] or "",
        "listing_notes": row["notes"] or "",
        "image_url": row["image_url"] or "",
        "total_inventory": row["total_inventory"] or 0,
        "store_name": store,
        "store_product_id": store_product_id,
        "store_status": store_status,
        "store_price": store_price,
        "store_compare_at": store_compare_at,
        "all_store_statuses": statuses,
        "all_store_product_ids": product_ids,
        "variants": variants,
        "images": [],
        "first_image_url": row["image_url"] or "",
        "image_count": image_count,
        "colors": colors,
        "size_grid": size_grid,
        "total_stock": total_stock,
        "retail_price": store_price,
        "wholesale_price": store_compare_at,
        "tdo_active": bool(store_product_id or store_link),
        "read_only_source": True,
    }

# â”€â”€ Product listing â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
