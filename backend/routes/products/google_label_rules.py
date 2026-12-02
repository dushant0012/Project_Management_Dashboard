# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

# ── Google Label Rules: manual sync ─────────────────────────────
# Applies the Stage Rules saved on the Products > Custom Label > Google Label
# Rules tab to the styles a user selected, and to nothing else.
#
# Per store, per product: read the live Shopify custom label, run the enabled
# stages top to bottom (a stage fires when the product has its filter tag and
# the current value is one of its allowed values), push the result if it
# changed, then write the primary store's value to data.db. Each store is judged
# on its own live value, so a store that drifted is corrected rather than
# overwritten with another store's state.

_GOOGLE_LABEL_RULES_KEY = "products.google_label_rules"
_GOOGLE_LABEL_BLANK = "__blank__"
_GOOGLE_LABEL_RULE_KEYS = ("custom_label_0", "custom_label_1", "custom_label_2", "custom_label_3", "custom_label_4")
# data.db keeps one value per style: the first of these stores the product is on.
_GOOGLE_LABEL_RULE_STORES = ("tdo", "wdo", "kos", "im")
_GOOGLE_LABEL_RULE_MAX_STYLES = 50


class GoogleLabelRuleSync(BaseModel):
    key: str = "custom_label_0"
    style_numbers: list[str]
    stores: Optional[list[str]] = None
    # The stage rows ticked on the rules table. Only these stages run.
    stage_ids: list[str]


def _load_google_label_stages(key: str, stage_ids: Optional[set[str]] = None) -> list[dict]:
    """Enabled, complete stages for one label column, in their saved order,
    limited to `stage_ids` when given."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT label_value FROM shared_labels WHERE label_key = ?", (_GOOGLE_LABEL_RULES_KEY,)
        ).fetchone()
    if not row:
        return []
    try:
        rules = json.loads(row["label_value"]) or {}
    except Exception:
        return []
    stages = rules.get(key) if isinstance(rules, dict) else None
    out = []
    for stage in stages if isinstance(stages, list) else []:
        if not isinstance(stage, dict) or stage.get("enabled") is False:
            continue
        if stage_ids is not None and str(stage.get("id") or "") not in stage_ids:
            continue
        tag = str(stage.get("filterTag") or "").strip()
        value = str(stage.get("labelValue") or "").strip()
        if not tag or not value:
            continue
        allowed = [str(a) for a in (stage.get("allowed") or []) if str(a)]
        out.append({"name": str(stage.get("name") or value), "tag": tag, "value": value, "allowed": allowed})
    return out


def _apply_google_label_stages(tags: set[str], current: str, stages: list[dict]) -> tuple[str, Optional[dict]]:
    """Run stages in order. Returns the resulting value and the stage that set or
    confirmed it (None when the product has a stage tag but no stage allowed it)."""
    value = current
    matched = None
    for stage in stages:
        if stage["tag"].lower() not in tags:
            continue
        if value == stage["value"]:
            matched = stage
            continue
        if any(
            (a == _GOOGLE_LABEL_BLANK and value == "") or (a != _GOOGLE_LABEL_BLANK and a.strip().lower() == value.lower())
            for a in stage["allowed"]
        ):
            value = stage["value"]
            matched = stage
    return value, matched


def _push_google_label_rule_value(style: str, store: str, admin_link: str, payload: dict) -> None:
    """Push one label, retrying once on a stale product id (404), like the manual push."""
    from services.shopify_service import update_custom_google_label

    push = lambda pid, p: update_custom_google_label(store, pid, p["label"], p.get("key") or "custom_label_0")
    try:
        _push_and_log(style, admin_link, "custom_google_label_update", payload, push)
    except HTTPException as exc:
        if exc.status_code != 502 or "404" not in str(exc.detail):
            raise
        refreshed = _recover_store_admin_link_by_style(style, store, admin_link)
        if not refreshed or refreshed == admin_link:
            raise
        _push_and_log(style, refreshed, "custom_google_label_update", {**payload, "recoveredFromStaleProductId": True}, push)


def _pick_label_rule_dashboard_row(rows: list) -> Optional[dict]:
    """The catalogue row the push popup shows: Master Products, not the Dress Outlet copy."""
    if not rows:
        return None
    hidden = {"THE DRESS OUTLET", "KOS COUTURE"}

    def vendor_of(row) -> str:
        raw = row.get("vendor") if isinstance(row, dict) else row["vendor"]
        return str(raw or "").strip().upper()

    def id_of(row):
        raw = row.get("id") if isinstance(row, dict) else row["id"]
        return raw or 0

    def rank(row):
        vendor = vendor_of(row)
        if vendor == "MASTER PRODUCTS":
            group = 0
        elif vendor in hidden:
            group = 2
        else:
            group = 1
        return (group, id_of(row))

    chosen = min(rows, key=rank)
    return dict(chosen)


def _save_google_label_rule_values(values: dict[str, str], key: str) -> None:
    """Write synced labels to data.db. Labels 1-4 get their column on first use;
    the product list already reads google_shopping_label_N when it exists."""
    if not values:
        return
    column = _google_shopping_label_column(key)
    with sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(dashboard)").fetchall()}
        if column not in columns:
            conn.execute(f"ALTER TABLE dashboard ADD COLUMN {column} TEXT")
        conn.executemany(
            f"UPDATE dashboard SET {column} = ? WHERE style = ?",
            [(label, style) for style, label in values.items()],
        )
        conn.commit()


def _sync_style_google_label(style: str, key: str, stores: list[str], stages: list[dict], actor: dict) -> dict:
    result = {"style_number": style, "status": "skipped", "reason": "", "label": None, "stores": []}
    try:
        conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=30.0)
        try:
            conn.row_factory = sqlite3.Row
            rows = [dict(row) for row in conn.execute("SELECT * FROM dashboard WHERE style = ?", (style,)).fetchall()]
        finally:
            conn.close()
    except Exception as exc:
        return {**result, "status": "failed", "reason": f"Could not read data.db: {exc}"}
    row = _pick_label_rule_dashboard_row(rows)
    if not row:
        return {**result, "status": "failed", "reason": "Style not found in data.db"}

    tags = {t.strip().lower() for t in str(row.get("tags") or "").split(",") if t.strip()}
    if not any(stage["tag"].lower() in tags for stage in stages):
        return {**result, "reason": "No stage filter tag on this product"}

    targets = [(s, str(row.get(f"{s}_admin_link") or "")) for s in stores]
    targets = [(s, link) for s, link in targets if link]
    if not targets:
        return {**result, "reason": "Not connected to the selected stores"}

    changed = failed = False
    mirrored = None
    saw_update = False
    for store, admin_link in targets:
        outcome = {"store": store, "status": "", "from": "", "to": "", "stage": "", "message": ""}
        live = _live_google_custom_label(store, extract_product_id(admin_link), key)
        if live.get("error"):
            outcome.update(status="failed", message=f"Could not read live label: {live['error']}")
            failed = True
            result["stores"].append(outcome)
            continue
        current = str(live.get("label") or "").strip()
        value, stage = _apply_google_label_stages(tags, current, stages)
        outcome.update({"from": current, "to": value, "stage": (stage or {}).get("name", "")})
        if stage is None:
            outcome.update(status="not_allowed", message="Current value is not allowed by any matching stage")
        elif value == current:
            outcome["status"] = "already_correct"
        else:
            payload = {
                "label": value, "key": key, "store": store, "source": "google_label_rules",
                "stage": stage["name"], "previous_label": current, **actor,
            }
            try:
                _push_google_label_rule_value(style, store, admin_link, payload)
                outcome["status"] = "updated"
                changed = True
            except HTTPException as exc:
                outcome.update(status="failed", message=str(exc.detail))
                failed = True
            except Exception as exc:
                outcome.update(status="failed", message=str(exc))
                failed = True
        result["stores"].append(outcome)
        # Mirror a value this rule actually accepted. A rejected current value
        # (often another label column) must not be written into this column.
        if outcome["status"] == "updated":
            mirrored = value
            saw_update = True
        elif outcome["status"] == "already_correct" and not saw_update and mirrored is None:
            mirrored = current

    result["label"] = mirrored
    if failed:
        result["status"] = "failed"
        result["reason"] = "; ".join(f"{STORE_LABELS.get(o['store'], o['store'])}: {o['message']}" for o in result["stores"] if o["status"] == "failed")
    elif changed:
        result["status"] = "updated"
    else:
        statuses = {o["status"] for o in result["stores"]}
        result["reason"] = "Already correct" if statuses == {"already_correct"} else "Current value not allowed"
    return result


@router.post("/google-label-rules/sync")
async def sync_google_label_rules(data: GoogleLabelRuleSync, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_all"))):
    if user["role"] != "admin" and not (
        check_section_access(user, "products", need_sub_edit_push_edit_google_label=True)
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to push custom Google labels. Requires Products Google Label Edit access.")
    key = (data.key or "").strip()
    if key not in _GOOGLE_LABEL_RULE_KEYS:
        raise HTTPException(status_code=400, detail="Invalid Google custom label key")
    styles = list(dict.fromkeys(str(s).strip() for s in data.style_numbers if str(s).strip()))
    if not styles:
        raise HTTPException(status_code=400, detail="Select at least one product")
    if len(styles) > _GOOGLE_LABEL_RULE_MAX_STYLES:
        raise HTTPException(status_code=400, detail=f"Sync at most {_GOOGLE_LABEL_RULE_MAX_STYLES} products per request")
    requested = [str(s).strip().lower() for s in (data.stores or _GOOGLE_LABEL_RULE_STORES)]
    stores = [s for s in _GOOGLE_LABEL_RULE_STORES if s in requested]
    if not stores:
        raise HTTPException(status_code=400, detail="Select at least one store")
    stage_ids = {str(s).strip() for s in data.stage_ids if str(s).strip()}
    if not stage_ids:
        raise HTTPException(status_code=400, detail="Select at least one stage rule")
    stages = _load_google_label_stages(key, stage_ids)
    if not stages:
        raise HTTPException(status_code=400, detail="The selected stage rules are not saved or not enabled")
    actor = _push_history_actor(user)

    def run() -> list[dict]:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda s: _sync_style_google_label(s, key, stores, stages, actor), styles))
        db_values = {r["style_number"]: r["label"] for r in results if r["label"] is not None}
        try:
            _save_google_label_rule_values(db_values, key)
        except Exception as exc:
            print(f"[GoogleLabelRules] Could not save {key} to data.db: {exc}")
            for r in results:
                if r["style_number"] in db_values and r["status"] != "failed":
                    r["db_error"] = str(exc)
        return results

    results = await run_in_threadpool(run)
    cache_delete_pattern("products:*")
    cache_delete("product_google_labels")
    for style in styles:
        cache_delete_pattern(f"card:{style}:*")
    summary = {status: sum(1 for r in results if r["status"] == status) for status in ("updated", "skipped", "failed")}
    return {"key": key, "stores": stores, "summary": summary, "results": results}
