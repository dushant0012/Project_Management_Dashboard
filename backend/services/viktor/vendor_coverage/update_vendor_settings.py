# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def update_vendor_settings(vendor: str, version: int, values: dict[str, Any], actor: dict[str, Any]) -> dict[str, Any]:
    inventory_mode = str(values.get("inventory_mode") or "unknown")
    if inventory_mode not in INVENTORY_MODES:
        raise ValueError("Inventory mode must be unknown, snapshot, or delta")
    expected_days = values.get("expected_frequency_days")
    if expected_days is not None and (int(expected_days) < 1 or int(expected_days) > 365):
        raise ValueError("Expected frequency must be between 1 and 365 days")
    payload = (
        json.dumps(_json_list(values.get("aliases"))),
        int(expected_days) if expected_days is not None else None,
        inventory_mode,
        str(values.get("shopify_store") or "tdo").strip().casefold(),
        str(values.get("inventory_location_id") or "").strip() or None,
    )
    aliases = _json_list(values.get("aliases"))
    with get_db(write=True) as conn:
        current = conn.execute("SELECT * FROM vendor_settings WHERE LOWER(canonical_name)=LOWER(?)", (vendor,)).fetchone()
        if not current:
            if version not in {0, 1}:
                raise RuntimeError("Vendor settings changed; refresh and try again")
            conn.execute(
                """
                INSERT INTO vendor_settings(
                    canonical_name,aliases_json,expected_frequency_days,
                    inventory_mode,shopify_store,inventory_location_id
                ) VALUES (?,?,?,?,?,?)
                """,
                (vendor, *payload),
            )
        else:
            updated = conn.execute(
                """
                UPDATE vendor_settings SET aliases_json=?,expected_frequency_days=?,
                    inventory_mode=?,shopify_store=?,inventory_location_id=?,
                    version=version+1,updated_at=datetime('now')
                WHERE id=? AND version=?
                """,
                (*payload, current["id"], version),
            )
            if not updated.rowcount:
                raise RuntimeError("Vendor settings changed; refresh and try again")
        _event(conn, vendor=vendor, batch_id=None, event_type="settings_updated", message="Vendor matching and freshness settings updated", actor=actor)
        file_rows = conn.execute(
            """
            SELECT id,subject,original_name FROM vendor_source_files
            WHERE source_type='freshdesk' AND vendor_name=?
            """,
            (UNKNOWN_VENDOR,),
        ).fetchall()
        alias_tokens = {_normal(item) for item in aliases if _normal(item)} | {_normal(vendor)}
        for file_row in file_rows:
            text = _normal(f"{file_row['subject'] or ''} {file_row['original_name'] or ''}")
            if not any(token in text for token in alias_tokens if len(token) >= 4):
                continue
            conn.execute("UPDATE vendor_source_files SET vendor_name=?,updated_at=datetime('now') WHERE id=?", (vendor, file_row["id"]))
            conn.execute("UPDATE vendor_work_batches SET vendor_name=?,updated_at=datetime('now') WHERE source_file_id=?", (vendor, file_row["id"]))
            conn.execute(
                """
                UPDATE viktor_listing_queue_items SET vendor=?,updated_at=datetime('now')
                WHERE id IN (
                    SELECT c.queue_item_id FROM vendor_expected_changes c
                    JOIN vendor_work_batches b ON b.id=c.batch_id
                    WHERE b.source_file_id=? AND c.queue_item_id IS NOT NULL
                )
                """,
                (vendor, file_row["id"]),
            )
        if aliases:
            placeholders = ",".join("?" for _ in aliases)
            conn.execute(
                f"UPDATE vendor_work_batches SET vendor_name=?,updated_at=datetime('now') WHERE LOWER(vendor_name) IN ({placeholders})",
                (vendor, *(item.casefold() for item in aliases)),
            )
            conn.execute(
                f"UPDATE viktor_listing_queue_items SET vendor=?,updated_at=datetime('now') WHERE LOWER(vendor) IN ({placeholders})",
                (vendor, *(item.casefold() for item in aliases)),
            )
        conn.execute(
            """
            UPDATE vendor_expected_changes
            SET inventory_mode=?,shopify_store=?,inventory_location_id=?,
                issue_code=CASE
                    WHEN ?='unknown' AND change_type='inventory_update' AND issue_code IS NULL THEN 'inventory_mode_unknown'
                    WHEN ?<>'unknown' AND issue_code='inventory_mode_unknown' THEN NULL
                    ELSE issue_code
                END,
                issue_text=CASE
                    WHEN ?='unknown' AND change_type='inventory_update' AND issue_code IS NULL THEN 'Choose snapshot or delta inventory behavior for this vendor'
                    WHEN ?<>'unknown' AND issue_code='inventory_mode_unknown' THEN NULL
                    ELSE issue_text
                END,
                updated_at=datetime('now')
            WHERE batch_id IN (SELECT id FROM vendor_work_batches WHERE LOWER(vendor_name)=LOWER(?))
            """,
            (
                inventory_mode, payload[3], payload[4], inventory_mode, inventory_mode,
                inventory_mode, inventory_mode, vendor,
            ),
        )
        conn.execute(
            """
            UPDATE viktor_listing_queue_items
            SET validation_status=CASE WHEN EXISTS (
                    SELECT 1 FROM vendor_expected_changes c
                    WHERE c.queue_item_id=viktor_listing_queue_items.id AND c.issue_code IS NOT NULL
                ) THEN 'Needs review' ELSE 'Valid' END,
                updated_at=datetime('now')
            WHERE id IN (
                SELECT c.queue_item_id FROM vendor_expected_changes c
                JOIN vendor_work_batches b ON b.id=c.batch_id
                WHERE LOWER(b.vendor_name)=LOWER(?) AND c.queue_item_id IS NOT NULL
            )
            """,
            (vendor,),
        )
    refresh_batch_states()
    return get_vendor_detail(vendor)["settings"]


def batch_execution_input(batch_id: int) -> dict[str, Any]:
    batch = get_batch(batch_id, include_all_changes=True)
    if not batch:
        raise KeyError("Batch not found")
    if batch["approval_status"] != "approved" or batch["excluded"]:
        raise ValueError("Approve the batch before sending it to Viktor")
    changes = [
        change for change in batch["changes"]
        if change["approval_status"] == "approved" and change["verification_status"] != "verified"
    ]
    grouped: dict[int, list[dict[str, Any]]] = {}
    for change in changes:
        queue_item_id = int(change.get("queue_item_id") or 0)
        if queue_item_id:
            grouped.setdefault(queue_item_id, []).append(change)
    if not grouped:
        raise ValueError("This batch has no executable Listing Queue rows")
    action = {
        "inventory_update": "update_inventory",
        "new_style": "publish_listing",
        "new_color": "publish_listing",
        "listing_edit": "update_listing",
        "unknown": "review_question",
    }.get(batch["work_type"], "review_question")
    return {"batch": batch, "groups": grouped, "action_type": action}


def record_viktor_activities(batch_id: int, activities: dict[int, int], actor: dict[str, Any]) -> dict[str, Any]:
    with get_db(write=True) as conn:
        batch = conn.execute("SELECT * FROM vendor_work_batches WHERE id=?", (batch_id,)).fetchone()
        if not batch:
            raise KeyError("Batch not found")
        for queue_item_id, activity_id in activities.items():
            conn.execute(
                """
                UPDATE vendor_expected_changes
                SET viktor_activity_id=?,execution_status='running',updated_at=datetime('now')
                WHERE batch_id=? AND queue_item_id=? AND approval_status='approved'
                  AND verification_status<>'verified'
                """,
                (activity_id, batch_id, queue_item_id),
            )
        conn.execute(
            "UPDATE vendor_work_batches SET viktor_status='running',version=version+1,updated_at=datetime('now') WHERE id=?",
            (batch_id,),
        )
        _event(
            conn, vendor=str(batch["vendor_name"]), batch_id=batch_id, event_type="viktor_started",
            message=f"Sent {len(activities)} Listing Queue item(s) to Viktor", actor=actor,
            metadata={"activities": activities},
        )
    return get_batch(batch_id) or {}


def _live_variant(
    store: str, sku: str = "", style: str = "", color: str = "", size: str = "",
) -> tuple[dict[str, Any] | None, str | None]:
    """Return a live Shopify variant. Transport/API failures are distinct from not-found."""
    from services import shopify_service

    identifier = str(sku or style).strip()
    if not identifier:
        return None, None
    try:
        creds = shopify_service.get_creds_with_valid_token(store)
        api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
        url = f"https://{creds['shop_domain']}/admin/api/{api_version}/graphql.json"
        query = """
        query VendorCoverageVariant($q: String!) {
          productVariants(first: 50, query: $q) {
            nodes {
              id sku price inventoryQuantity selectedOptions { name value }
              inventoryItem {
                id
                inventoryLevels(first: 20) {
                  nodes { location { id name } quantities(names: ["available"]) { name quantity } }
                }
              }
              product {
                id title vendor status descriptionHtml
                media(first: 1) { nodes { id } }
                resourcePublications(first: 1, onlyPublished: true) { nodes { isPublished } }
              }
            }
          }
        }
        """
        response = requests.post(
            url,
            headers={"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"},
            json={"query": query, "variables": {"q": f"sku:'{sku}'" if sku else f"sku:{style}*"}},
            timeout=20,
        )
        if response.status_code == 429 or response.status_code >= 500:
            return None, f"Shopify temporarily unavailable ({response.status_code})"
        response.raise_for_status()
        body = response.json()
        if body.get("errors"):
            return None, f"Shopify GraphQL error: {body['errors'][0].get('message', 'unknown error')}"
        nodes = body.get("data", {}).get("productVariants", {}).get("nodes", [])
        if not nodes:
            return None, None
        if sku:
            matches = [item for item in nodes if str(item.get("sku") or "").strip().casefold() == sku.strip().casefold()]
            if not matches:
                return None, None
            node = dict(matches[0])
            node["__matching_product_ids"] = sorted({str((item.get("product") or {}).get("id") or "") for item in matches} - {""})
            return node, None
        wanted = {str(value).strip().casefold() for value in (color, size) if str(value).strip()}
        if wanted:
            matches = [
                item for item in nodes
                if wanted <= {str(option.get("value") or "").strip().casefold() for option in item.get("selectedOptions") or []}
            ]
            if not matches:
                return None, None
            node = dict(matches[0])
            node["__matching_product_ids"] = sorted({str((item.get("product") or {}).get("id") or "") for item in matches} - {""})
            return node, None
        node = dict(nodes[0])
        node["__matching_product_ids"] = sorted({str((item.get("product") or {}).get("id") or "") for item in nodes} - {""})
        return node, None
    except (requests.RequestException, KeyError, ValueError, RuntimeError) as exc:
        return None, str(exc)


def _location_quantity(node: dict[str, Any], location_id: str | None) -> int | None:
    if not location_id:
        value = node.get("inventoryQuantity")
        return int(value) if value is not None else None
    wanted = str(location_id).rstrip("/").split("/")[-1]
    levels = node.get("inventoryItem", {}).get("inventoryLevels", {}).get("nodes", [])
    for level in levels:
        candidate = str(level.get("location", {}).get("id") or "").rstrip("/").split("/")[-1]
        if candidate != wanted:
            continue
        quantity = next((item.get("quantity") for item in level.get("quantities", []) if item.get("name") == "available"), None)
        return int(quantity) if quantity is not None else None
    return None


def _expected_inventory(change: dict[str, Any]) -> int | None:
    expected = _quantity_for_size(change.get("expected_value"), change.get("size") or "")
    if expected is None:
        return None
    if change.get("inventory_mode") == "delta":
        current = _quantity_for_size(change.get("current_value"), change.get("size") or "")
        return current + expected if current is not None else None
    return expected


def _compare_change(change: dict[str, Any], node: dict[str, Any] | None, api_error: str | None) -> tuple[str, dict[str, Any], str | None]:
    if api_error:
        return "stale", {}, api_error
    if not node:
        return "missing", {"found": False}, "SKU or style was not found in live Shopify"
    product = node.get("product") or {}
    inventory_item = node.get("inventoryItem") or {}
    observed = {
        "found": True,
        "sku": node.get("sku"),
        "price": node.get("price"),
        "inventory_quantity": _location_quantity(node, change.get("inventory_location_id")),
        "product_id": str(product.get("id") or "").rstrip("/").split("/")[-1],
        "variant_id": str(node.get("id") or "").rstrip("/").split("/")[-1],
        "inventory_item_id": str(inventory_item.get("id") or "").rstrip("/").split("/")[-1],
        "title": product.get("title"),
        "vendor": product.get("vendor"),
        "status": product.get("status"),
        "published": any(
            item.get("isPublished")
            for item in (product.get("resourcePublications") or {}).get("nodes") or []
        ),
        "has_description": bool(str(product.get("descriptionHtml") or "").strip()),
        "description": product.get("descriptionHtml"),
        "has_images": bool(product.get("media", {}).get("nodes")),
        "options": {str(item.get("name") or "").casefold(): item.get("value") for item in node.get("selectedOptions") or []},
        "matching_product_ids": node.get("__matching_product_ids") or [str(product.get("id") or "")],
    }
    if len({value for value in observed["matching_product_ids"] if value}) > 1:
        return "ambiguous", observed, "Multiple Shopify products match this SKU or style"
    field = str(change.get("field_name") or "")
    expected = str(change.get("expected_value") or "").strip()
    passed = False
    if field == "inventory_quantity":
        expected_quantity = _expected_inventory(change)
        passed = expected_quantity is not None and observed["inventory_quantity"] == expected_quantity
    elif field == "price":
        try:
            passed = Decimal(str(observed["price"])) == Decimal(expected)
        except (InvalidOperation, TypeError):
            passed = False
    elif field == "description":
        passed = observed["has_description"] and (not expected or _normal(expected) in _normal(product.get("descriptionHtml")))
    elif field == "image":
        passed = observed["has_images"]
    elif field == "variant":
        color, size = str(change.get("color") or "").casefold(), str(change.get("size") or "").casefold()
        values = {str(value or "").casefold() for value in observed["options"].values()}
        passed = (
            (not color or color in values)
            and (not size or size in values)
            and len({value for value in observed["matching_product_ids"] if value}) == 1
        )
    elif field in {"product", "listing"}:
        passed = observed["found"] and bool(observed["title"])
        if change.get("change_type") == "new_style":
            expected_vendors = {_normal(value) for value in change.get("vendor_names") or [] if _normal(value)}
            passed = (
                passed
                and len({value for value in observed["matching_product_ids"] if value}) == 1
                and (not expected_vendors or _normal(observed["vendor"]) in expected_vendors)
                and str(observed["status"] or "").casefold() == "active"
                and observed["published"]
                and observed["has_images"]
                and bool(observed["price"])
            )
    error = None if passed else f"Live Shopify does not match expected {field}"
    return ("verified" if passed else "mismatch"), observed, error


def _current_shopify_value(change: dict[str, Any], observed: dict[str, Any]) -> str | None:
    field = str(change.get("field_name") or "")
    if field in {"inventory_quantity", "price", "description"}:
        value = observed.get(field)
    elif field == "image":
        value = "present" if observed.get("has_images") else "missing"
    elif field == "variant":
        value = observed.get("options")
    elif field in {"product", "listing"}:
        value = {key: observed.get(key) for key in ("title", "vendor", "status")}
    else:
        value = None
    if value is None:
        return None
    return json.dumps(value, default=str) if isinstance(value, (dict, list)) else str(value)


def _check_batch_shopify(
    batch_id: int,
    *,
    phase: str,
    actor: dict[str, Any] | None = None,
    cache: dict[tuple[str, str, str, str, str], tuple[dict[str, Any] | None, str | None]] | None = None,
) -> dict[str, Any]:
    batch = get_batch(batch_id, include_all_changes=True)
    if not batch:
        raise KeyError("Batch not found")
    if phase not in {"baseline", "final"}:
        raise ValueError("Shopify check phase must be baseline or final")
    if phase == "final" and (batch["approval_status"] != "approved" or batch["viktor_status"] != "completed"):
        raise ValueError("Final Shopify verification is available after approved Viktor work completes")
    vendor_names = [str(batch.get("vendor_name") or "")]
    try:
        with get_db() as conn:
            setting = conn.execute(
                "SELECT aliases_json FROM vendor_settings WHERE LOWER(canonical_name)=LOWER(?)",
                (batch.get("vendor_name"),),
            ).fetchone()
        if setting:
            vendor_names.extend(_json_list(setting["aliases_json"]))
    except sqlite3.Error:
        pass
    cache = cache if cache is not None else {}
    checked = 0
    for change in batch["changes"]:
        if change["approval_status"] == "excluded":
            continue
        sku = str(change.get("sku") or "").strip()
        style = str(change.get("style") or "").strip()
        color = str(change.get("color") or "").strip()
        size = str(change.get("size") or "").strip()
        if not sku and not style:
            result, observed, error = "mismatch", {}, "Cannot check Shopify without a SKU or style"
        else:
            cache_key = (str(change.get("shopify_store") or "tdo"), sku.casefold(), style.casefold(), color.casefold(), size.casefold())
            if cache_key not in cache:
                cache[cache_key] = _live_variant(cache_key[0], sku, style, color, size)
            node, api_error = cache[cache_key]
            compared_change = {**change, "vendor_names": vendor_names}
            if phase == "baseline" and node and change.get("inventory_mode") == "delta":
                compared_change["current_value"] = _location_quantity(node, change.get("inventory_location_id"))
            result, observed, error = _compare_change(compared_change, node, api_error)
        if result == "stale":
            previous = change.get("baseline_observed_value") if phase == "baseline" else change.get("observed_value")
            try:
                saved_observation = json.loads(previous or "{}")
            except (TypeError, json.JSONDecodeError):
                saved_observation = {}
            observed = saved_observation if isinstance(saved_observation, dict) else {}
        with get_db(write=True) as conn:
            conn.execute(
                """
                INSERT INTO vendor_verifications(
                    batch_id,expected_change_id,shopify_store,phase,result,expected_json,observed_json,error,checked_by
                ) VALUES (?,?,?,?,?,?,?,?,?)
                """,
                (
                    batch_id, change["id"], change.get("shopify_store") or "tdo", phase, result,
                    json.dumps({"field": change["field_name"], "value": change["expected_value"], "location_id": change.get("inventory_location_id")}),
                    json.dumps(observed, default=str), error, (actor or {}).get("id"),
                ),
            )
            if phase == "baseline":
                conn.execute(
                    """
                    UPDATE vendor_expected_changes
                    SET baseline_status=?,baseline_observed_value=?,baseline_error=?,baseline_checked_at=datetime('now'),
                        current_value=COALESCE(?,current_value),shopify_product_id=COALESCE(?,shopify_product_id),
                        shopify_variant_id=COALESCE(?,shopify_variant_id),
                        shopify_inventory_item_id=COALESCE(?,shopify_inventory_item_id),updated_at=datetime('now')
                    WHERE id=?
                    """,
                    (
                        result, json.dumps(observed, default=str), error, _current_shopify_value(change, observed),
                        observed.get("product_id"), observed.get("variant_id"), observed.get("inventory_item_id"), change["id"],
                    ),
                )
            else:
                conn.execute(
                    """
                    UPDATE vendor_expected_changes
                    SET verification_status=?,observed_value=?,shopify_product_id=COALESCE(?,shopify_product_id),
                        shopify_variant_id=COALESCE(?,shopify_variant_id),
                        shopify_inventory_item_id=COALESCE(?,shopify_inventory_item_id),updated_at=datetime('now')
                    WHERE id=?
                    """,
                    (
                        result, json.dumps(observed, default=str), observed.get("product_id"),
                        observed.get("variant_id"), observed.get("inventory_item_id"), change["id"],
                    ),
                )
            if phase == "final" and change.get("viktor_activity_id"):
                activity = conn.execute("SELECT status FROM viktor_product_activity WHERE id=?", (change["viktor_activity_id"],)).fetchone()
                if activity and activity["status"] == "completed":
                    conn.execute("UPDATE vendor_expected_changes SET execution_status='completed' WHERE id=?", (change["id"],))
        checked += 1
    refresh_batch_states(batch_id)
    final = get_batch(batch_id) or {}
    with get_db(write=True) as conn:
        _event(
            conn, vendor=str(final.get("vendor_name") or batch["vendor_name"]), batch_id=batch_id,
            event_type=f"shopify_{phase}", message=f"Checked {checked} expected change(s) against live Shopify ({phase})",
            actor=actor, metadata={"phase": phase, "verification_status": final.get("verification_status")},
        )
    return final


def check_batch_baseline(
    batch_id: int,
    actor: dict[str, Any] | None = None,
    cache: dict[tuple[str, str, str, str, str], tuple[dict[str, Any] | None, str | None]] | None = None,
) -> dict[str, Any]:
    return _check_batch_shopify(batch_id, phase="baseline", actor=actor, cache=cache)


def check_pending_baselines(
    limit: int = 20,
    *,
    vendor: str | None = None,
    source_file_ids: Iterable[int] | None = None,
) -> dict[str, Any]:
    filters = [
        "b.source_file_id IS NOT NULL", "b.excluded=0", "c.approval_status<>'excluded'",
        "c.baseline_status='not_checked'", "c.issue_code IS NULL", "c.change_type<>'unknown'",
    ]
    params: list[Any] = []
    if vendor:
        filters.append("LOWER(b.vendor_name)=LOWER(?)")
        params.append(vendor)
    file_ids = list(dict.fromkeys(int(value) for value in (source_file_ids or [])))
    if file_ids:
        filters.append(f"b.source_file_id IN ({','.join('?' for _ in file_ids)})")
        params.extend(file_ids)
    with get_db() as conn:
        ids = [int(row[0]) for row in conn.execute(
            f"""
            SELECT DISTINCT b.id FROM vendor_work_batches b
            JOIN vendor_expected_changes c ON c.batch_id=b.id
            WHERE {' AND '.join(filters)}
            ORDER BY b.updated_at LIMIT ?
            """,
            (*params, limit),
        ).fetchall()]
    checked = failed = 0
    errors: list[str] = []
    cache: dict[tuple[str, str, str, str, str], tuple[dict[str, Any] | None, str | None]] = {}
    for batch_id in ids:
        try:
            check_batch_baseline(batch_id, cache=cache)
            checked += 1
        except Exception as exc:
            failed += 1
            errors.append(f"Batch {batch_id}: {exc}")
            print(f"[VendorCoverage] Shopify baseline failed for batch {batch_id}: {exc}")
    return {"checked": checked, "failed": failed, "errors": errors}


def verify_batch(batch_id: int, actor: dict[str, Any] | None = None) -> dict[str, Any]:
    return _check_batch_shopify(batch_id, phase="final", actor=actor)


def verify_ready_batches(limit: int = 20) -> dict[str, int]:
    refresh_batch_states()
    with get_db() as conn:
        ids = [int(row[0]) for row in conn.execute(
            """
            SELECT id FROM vendor_work_batches
            WHERE source_file_id IS NOT NULL AND excluded=0 AND approval_status='approved' AND viktor_status='completed'
              AND verification_status<>'verified_live'
            ORDER BY updated_at LIMIT ?
            """,
            (limit,),
        ).fetchall()]
    verified, failed = 0, 0
    for batch_id in ids:
        try:
            verify_batch(batch_id)
            verified += 1
        except Exception as exc:
            failed += 1
            print(f"[VendorCoverage] Scheduled verification failed for batch {batch_id}: {exc}")
    return {"checked": verified, "failed": failed}


def reverify_from_shopify_webhook(store: str, topic: str, payload: dict[str, Any]) -> dict[str, int]:
    """Target only changes connected to the product/inventory item in this webhook."""
    time.sleep(2)
    product = payload.get("product") if isinstance(payload.get("product"), dict) else payload
    product_id = str(product.get("id") or "") if topic.startswith("products/") else ""
    inventory_item_id = str(payload.get("inventory_item_id") or "") if topic == "inventory_levels/update" else ""
    if not product_id and not inventory_item_id:
        return {"matched": 0, "verified": 0}
    with get_db() as conn:
        clauses, params = [], [store.casefold()]
        if product_id:
            clauses.append("shopify_product_id=?")
            params.append(product_id)
        if inventory_item_id:
            clauses.append("shopify_inventory_item_id=?")
            params.append(inventory_item_id)
        rows = conn.execute(
            f"""
            SELECT DISTINCT batch_id FROM vendor_expected_changes
            WHERE LOWER(shopify_store)=? AND ({' OR '.join(clauses)}) AND approval_status<>'excluded'
            """,
            params,
        ).fetchall()
    ids = [int(row[0]) for row in rows]
    for batch_id in ids:
        try:
            verify_batch(batch_id)
        except Exception as exc:
            print(f"[VendorCoverage] Webhook re-verification failed for batch {batch_id}: {exc}")
    return {"matched": len(ids), "verified": len(ids)}


def create_return_item(values: dict[str, Any], actor: dict[str, Any]) -> dict[str, Any]:
    physical_id = str(values.get("physical_item_id") or "").strip()
    if not physical_id:
        raise ValueError("Physical item ID is required")
    try:
        cost = Decimal(str(values.get("cost")))
    except (InvalidOperation, TypeError):
        raise ValueError("A valid cost is required") from None
    if cost < 0:
        raise ValueError("Cost cannot be negative")
    expected = sale_item_price(cost)
    with get_db(write=True) as conn:
        if conn.execute("SELECT 1 FROM vendor_return_items WHERE physical_item_id=?", (physical_id,)).fetchone():
            raise ValueError("This physical item ID is already in the return tracker")
        cursor = conn.execute(
            """
            INSERT INTO vendor_return_items(
                physical_item_id,vendor_name,sku,cost,expected_price,inspection_status,shopify_store,created_by
            ) VALUES (?,?,?,?,?,?,?,?)
            """,
            (
                physical_id, str(values.get("vendor_name") or UNKNOWN_VENDOR), str(values.get("sku") or ""),
                str(cost), str(expected), str(values.get("inspection_status") or "pending"),
                str(values.get("shopify_store") or "tdo"), actor.get("id"),
            ),
        )
        item_id = int(cursor.lastrowid)
        row = conn.execute("SELECT * FROM vendor_return_items WHERE id=?", (item_id,)).fetchone()
        return dict(row)


def list_return_items() -> list[dict[str, Any]]:
    ensure_vendor_coverage_schema()
    with get_db() as conn:
        return [dict(row) for row in conn.execute("SELECT * FROM vendor_return_items ORDER BY created_at DESC,id DESC")]


def verify_return_item(item_id: int, actor: dict[str, Any] | None = None) -> dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM vendor_return_items WHERE id=?", (item_id,)).fetchone()
    if not row:
        raise KeyError("Return item not found")
    item = dict(row)
    node, error = _live_variant(str(item["shopify_store"]), str(item["sku"] or "")) if item.get("sku") else (None, None)
    if error:
        status, observed = "stale", None
    elif not node:
        status, observed = "mismatch", None
    else:
        observed = str(node.get("price")) if node.get("price") is not None else None
        try:
            status = "verified" if Decimal(str(observed)) == Decimal(str(item["expected_price"])) else "mismatch"
        except (InvalidOperation, TypeError):
            status = "mismatch"
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE vendor_return_items SET verification_status=?,observed_price=?,updated_at=datetime('now') WHERE id=?",
            (status, observed, item_id),
        )
        updated = conn.execute("SELECT * FROM vendor_return_items WHERE id=?", (item_id,)).fetchone()
        return dict(updated)


def register_vendor_coverage_scheduler(scheduler: Any) -> None:
    from apscheduler.triggers.interval import IntervalTrigger

    _recover_interrupted_pipeline_runs()

    def scheduled_sync() -> None:
        try:
            run = create_pipeline_run(actor={"name": "Scheduler"}, replace_existing=True)
        except RuntimeError:
            return
        run_pipeline(int(run["id"]))

    scheduler.add_job(
        scheduled_sync,
        IntervalTrigger(seconds=settings.VENDOR_COVERAGE_SYNC_INTERVAL_SECONDS),
        id="vendor_coverage_hourly_sync",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
