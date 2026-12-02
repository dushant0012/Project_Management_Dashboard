# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _rebuild_phone_index() -> list[tuple[int, frozenset[str]]]:
    global _phone_index_cache
    with _phone_index_lock:
        cached = _phone_index_cache
        if cached and time.time() - cached[0] < _PHONE_INDEX_TTL_SECONDS:
            return cached[1]
        with get_db() as conn:
            rows = conn.execute("""SELECT id, store, customer_name, customer_email, customer_phone,
                customer_phone_override, customer_links FROM customer_master""").fetchall()
            by_email: dict[str, set[str]] = {}
            names: dict[str, list[str]] = {}
            try:
                for r in conn.execute("""SELECT lower(trim(email)) e, phone,
                        lower(trim(COALESCE(first_name,'') || ' ' || COALESCE(last_name,''))) n
                        FROM shopify_customers WHERE COALESCE(phone,'') != ''"""):
                    if r["e"]:
                        by_email.setdefault(r["e"], set()).update(_phone_numbers(r["phone"]))
                    if r["n"]:
                        names.setdefault(r["n"], []).append(r["phone"])
            except sqlite3.OperationalError:
                pass
            directory: dict[tuple[str, str], set[str]] = {}
            try:
                for r in conn.execute("SELECT store, match_key, payload FROM customer_directory_details"):
                    try:
                        payload = json.loads(r["payload"] or "{}")
                    except ValueError:
                        continue
                    phones = set()
                    for key, value in payload.items():
                        if "phone" in key.lower():
                            phones |= _phone_numbers(value)
                    if phones:
                        directory.setdefault((str(r["store"]).upper(), r["match_key"]), set()).update(phones)
            except sqlite3.OperationalError:
                pass
        index: list[tuple[int, frozenset[str]]] = []
        for r in rows:
            phones = _phone_numbers(r["customer_phone"]) | _phone_numbers(r["customer_phone_override"])
            email = str(r["customer_email"] or "").strip().lower()
            name = re.sub(r"\s+", " ", str(r["customer_name"] or "").strip()).lower()
            phones |= by_email.get(email, set())
            if len(names.get(name, [])) == 1:  # the list's own rule: a unique name only
                phones |= _phone_numbers(names[name][0])
            phones |= directory.get((str(r["store"] or "").upper(), name), set())
            try:  # hand corrections to Extra Customer Details phone boxes
                extra = (json.loads(r["customer_links"] or "{}") or {}).get("extra_details") or {}
                for key, value in extra.items():
                    if "phone" in str(key).lower():
                        phones |= _phone_numbers(value)
            except (ValueError, AttributeError):
                pass
            if phones:
                index.append((int(r["id"]), frozenset(phones)))
        _phone_index_cache = (time.time(), index)
        return index


def _phone_matches(digits: str) -> list[int]:
    """customer_master ids with a phone matching the searched digits. A number
    typed with its country code ("1781…") still matches one stored without it,
    and a partial number (6+ digits) matches anywhere inside a stored one."""
    return [cid for cid, phones in _phone_index()
            if any(digits in phone or (len(phone) >= 7 and digits.endswith(phone)) for phone in phones)]


def _directory_assignee_facets(conn):
    def read():
        # Facets cover the directory, not just the selected page/filter result.
        # Resolve outreach targets once for both facets. A second correlated
        # EXISTS rebuilt the same directory-wide identity scope on every page.
        assigned_rows = conn.execute("""
            SELECT MIN(TRIM(ro.author_name)) AS name,
                   GROUP_CONCAT(DISTINCT target.customer_id) AS customer_ids
            FROM customer_reach_outs ro
            JOIN customer_reach_out_targets target ON target.reach_out_id = ro.id
            WHERE TRIM(COALESCE(ro.author_name, '')) != ''
            GROUP BY LOWER(TRIM(ro.author_name))
            ORDER BY name COLLATE NOCASE
        """).fetchall()
        assignees = [row["name"] for row in assigned_rows]
        assigned_ids = {int(value) for row in assigned_rows for value in row["customer_ids"].split(",")}
        directory_count = conn.execute("SELECT COUNT(*) FROM customer_master").fetchone()[0]
        has_unassigned = len(assigned_ids) < directory_count
        return assignees, bool(has_unassigned)

    return _cached_directory_read(conn, ("assignee_facets",), read)


def get_customer_master(
    store: str | None = None,
    health: str | None = None,
    persona: str | None = None,
    country: str | None = None,
    recommendation: str | None = None,
    search: str | None = None,
    drafts: str | None = None,
    limit: int = 200,
    offset: int = 0,
    slim: bool = False,
    sort_by: str | None = None,
    sort_dir: str | None = None,
    group_by_identity: bool = False,
    assignee: str | None = None,
) -> dict[str, Any]:
    """Fetch customers from DB with optional filters.

    `group_by_identity` (the W List Overview) paginates whole identity groups
    sorted by `sort_by`/`sort_dir` across the full filtered set; `total` is
    then the number of groups and every row carries `_identity_group`.

    `slim` trims the per-customer `shopify_top_orders` history down to the one
    entry the table's Top Orders cell actually reads, and reports how many
    were dropped. That column is ~84% of a 200-row page (≈671 KB of ≈803 KB),
    and nothing on the list view reads past its first element — the full
    history is served on demand by `get_customer_orders` when a customer popup
    opens. Defaults to False so existing callers are unaffected.
    """
    _ensure_schema_for_read()
    from services.customer_reach_outs import label_customer_channels, revision as reach_out_revision
    cache_key = _cm_cache_key(
        "list",
        {
            "store": store or "",
            "health": health or "",
            "persona": persona or "",
            "country": country or "",
            "recommendation": recommendation or "",
            "search": search or "",
            # Every filter MUST appear here. Adding `drafts` to the query but
            # not to the key made an unfiltered list return the "no drafts"
            # page it had just cached — same key, different question.
            "drafts": drafts or "",
            "limit": int(limit),
            "offset": int(offset),
            "slim": bool(slim),
            "sort_by": sort_by or "",
            "sort_dir": sort_dir or "",
            "group_by_identity": bool(group_by_identity),
            "assignee": (assignee or "").strip(),
            "reach_out_revision": reach_out_revision(),
            "reach_out_scope_version": 4,
        },
    )
    cached = cache_get(cache_key)
    if cached:
        return cached

    conditions = ["source_active = 1"]
    params: list[Any] = []

    if store:
        conditions.append("store = ?")
        params.append(store.upper())
    if health:
        conditions.append("health_status = ?")
        params.append(health)
    if persona:
        conditions.append("primary_persona = ?")
        params.append(persona)
    if country:
        conditions.append("customer_country = ?")
        params.append(country)
    if assignee and assignee.strip():
        # Resolve matching IDs once; a correlated EXISTS repeats the identity joins for every customer.
        assigned = """SELECT target.customer_id FROM customer_reach_out_targets target
            JOIN customer_reach_outs ro ON ro.id = target.reach_out_id
            WHERE TRIM(COALESCE(ro.author_name, '')) != ''"""
        if assignee.strip() == "__unassigned__":
            conditions.append(f"customer_master.id NOT IN ({assigned})")
        else:
            conditions.append(f"customer_master.id IN ({assigned} AND TRIM(ro.author_name) = ? COLLATE NOCASE)")
            params.append(assignee.strip())
    if recommendation:
        conditions.append("recommendation = ?")
        params.append(recommendation)
    if search:
        phone_digits = _phone_search_digits(search)
        phone_ids = _phone_matches(phone_digits) if phone_digits else []
        phone_clause = f"OR id IN ({','.join('?' for _ in phone_ids)})" if phone_ids else ""
        conditions.append(
            """
            (
                customer_name LIKE ?
                OR customer_email LIKE ?
                OR customer_phone LIKE ?
                OR recommendation LIKE ?
                OR shopify_top_order_name LIKE ?
                OR shopify_top_orders LIKE ?
                {phone_clause}
            )
            """.replace("{phone_clause}", phone_clause)
        )
        params.extend([f"%{search}%"] * 6)
        params.extend(phone_ids)

    # Drafts are a DERIVED COLUMN rather than a text match on
    # the JSON blob. It is worth the column: a draft is not identifiable by a
    # simple pattern (real titles run from "Draft Order D735" through
    # "Deposit - D1780" to "MISSING PAYMENT OF THE ORDER D557"), and getting it
    # wrong is expensive — testing only for a missing SKU, which is what the UI
    # used to do, matches 1,761 orders when just 27 are drafts. So the rule
    # lives in ONE place (`order_draft_ref`), is applied at sync time, and the
    # filter here is an indexed integer comparison that costs nothing per page.
    if drafts:
        flag = str(drafts).strip().lower()
        if flag in ("1", "true", "yes", "only", "__has_drafts__"):
            conditions.append("COALESCE(draft_order_count, 0) > 0")
        elif flag in ("0", "false", "no", "none", "__no_drafts__"):
            conditions.append("COALESCE(draft_order_count, 0) = 0")

    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""

    # The list only shows the latest order. Reading the whole history here was
    # about 10 MB for one page, and that read sat on the same database every
    # other page uses. The full history still comes from /orders.
    if slim:
        top_orders_sql = """
                        CASE WHEN json_valid(shopify_top_orders)
                             THEN json_extract(shopify_top_orders, '$[0]') END AS shopify_top_orders,
                        CASE WHEN json_valid(shopify_top_orders)
                             THEN COALESCE(json_array_length(shopify_top_orders), 0)
                             ELSE 0 END AS shopify_top_orders_count,"""
        top_orders_out = "cm.shopify_top_orders,\n                    cm.shopify_top_orders_count,"
    else:
        top_orders_sql = "shopify_top_orders,"
        top_orders_out = "cm.shopify_top_orders,"

    with get_db() as conn:
        assignees, has_unassigned = _directory_assignee_facets(conn)
        custom_column_rows = conn.execute(
            """
            SELECT id, name, position, created_at
            FROM customer_master_custom_columns
            ORDER BY position ASC, id ASC
            """
        ).fetchall()
        custom_columns = [dict(row) for row in custom_column_rows]
        page_groups: list[list[int]] = []
        if group_by_identity:
            total, page_groups = _overview_identity_page(conn, where, params, sort_by, sort_dir, limit, offset)
            page_ids = [cid for group in page_groups for cid in group]
            page_clause = f"WHERE id IN ({','.join('?' for _ in page_ids) or 'NULL'})"
            page_params: list[Any] = page_ids
        else:
            total = conn.execute(
                f"SELECT COUNT(*) c FROM customer_master {where}", params
            ).fetchone()["c"]
            page_clause = f"{where}\n                    ORDER BY total_spend_365d DESC NULLS LAST\n                    LIMIT ? OFFSET ?"
            page_params = [*params, limit, offset]

        rows = conn.execute(
            f"""
                WITH filtered_cm AS (
                    SELECT
                        id,
                        store,
                        customer_name,
                        customer_email,
                        customer_phone,
                        customer_company,
                        customer_address,
                        customer_country,
                        customer_since_override,
                        customer_company_override,
                        customer_email_override,
                        customer_phone_override,
                        customer_address_override,
                        customer_country_override,
                        customer_company_override_auto,
                        communication_preference,
                        communication_notes,
                        customer_links,
                        primary_persona,
                        total_spend_365d,
                        aov,
                        frequency,
                        last_order_date,
                        health_status,
                        anomaly_risk,
                        recommendation,
                        manager_notes,
                        agent_notes,
                        shopify_revenue_generated,
                        shopify_orders_count,
                        shopify_top_order_name,
                        shopify_top_order_value,
                        shopify_revenue_daily,
                        {top_orders_sql}
                        COALESCE(created_at, synced_at) AS created_at,
                        first_order_date,
                        source_customer_id, registered_at, source_updated_at,
                        customer_city, customer_province, customer_zip, order_metrics_status,
                        order_metrics_error, metrics_as_of, lifetime_spend, lifetime_orders_count, source_currency,
                        synced_at,
                        /* Carried onto every row so the list can badge a
                           customer as a draft buyer without a second request,
                           and the popup already knows which orders to open. */
                        COALESCE(draft_order_count, 0) AS draft_order_count,
                        draft_refs
                    FROM customer_master
                    {page_clause}
                ),
                /* Both lookups are restricted to the keys this page actually
                   needs. They used to GROUP BY over the whole of
                   `shopify_customers` — every row, every request — and then
                   throw away all but the few hundred keys that matched the
                   page. No index can help a bare GROUP BY over a whole table,
                   so that aggregate was rebuilt from scratch on every
                   keystroke of the search box.

                   With the `IN (SELECT ... FROM filtered_cm)` guard the
                   grouping only ever covers rows belonging to the <=500
                   customers on screen, and both halves can use an index:
                   `idx_sc_email_norm` and `idx_sc_full_name_norm`. */
                sc_by_email AS (
                    SELECT
                        lower(trim(email)) AS email_key,
                        MAX(email) AS email,
                        MAX(phone) AS phone,
                        MAX(company) AS company,
                        MAX(address) AS address
                    FROM shopify_customers
                    WHERE email IS NOT NULL AND trim(email) != ''
                      AND lower(trim(email)) IN (
                          SELECT lower(trim(customer_email)) FROM filtered_cm
                          WHERE customer_email IS NOT NULL AND trim(customer_email) != ''
                      )
                    GROUP BY email_key
                ),
                sc_by_name AS (
                    SELECT
                        lower(trim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, ''))) AS name_key,
                        MAX(email) AS email,
                        MAX(phone) AS phone,
                        MAX(company) AS company,
                        MAX(address) AS address,
                        COUNT(*) AS match_count
                    FROM shopify_customers
                    WHERE trim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) != ''
                      AND lower(trim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, ''))) IN (
                          SELECT lower(trim(customer_name)) FROM filtered_cm
                          WHERE customer_name IS NOT NULL AND trim(customer_name) != ''
                      )
                    GROUP BY name_key
                ),
                reach_rows AS (
                    SELECT t.customer_id, ro.id, ro.occurred_at, ro.channel, t.verified,
                           ROW_NUMBER() OVER (PARTITION BY t.customer_id ORDER BY t.verified DESC, julianday(ro.occurred_at) DESC, ro.id DESC) AS position
                    FROM customer_reach_out_matches t JOIN customer_reach_outs ro ON ro.id=t.reach_out_id
                    WHERE t.customer_id IN (SELECT id FROM filtered_cm)
                ),
                reach_by_key AS (
                    SELECT customer_id,
                           MAX(CASE WHEN verified=1 AND position=1 THEN occurred_at END) AS last_reach_out_at,
                           SUM(verified) AS reach_out_count,
                           SUM(1-verified) AS reach_out_unverified_count,
                           GROUP_CONCAT(DISTINCT CASE WHEN verified=1 THEN occurred_at END) AS reach_out_days,
                           JSON_GROUP_ARRAY(DISTINCT CASE WHEN verified=1 THEN channel END) AS reach_out_channels
                    FROM reach_rows GROUP BY customer_id
                )
                SELECT
                    cm.id,
                    cm.store,
                    cm.customer_name,
                    /* An override wins; the synced column is next; the Shopify
                       customer tables fill what both left blank. See the
                       profile-override note in `_ensure_table`. */
                    COALESCE(NULLIF(TRIM(cm.customer_email_override), ''), NULLIF(cm.customer_email, ''), sce.email, sc.email) AS customer_email,
                    COALESCE(NULLIF(TRIM(cm.customer_phone_override), ''), NULLIF(cm.customer_phone, ''), sce.phone, sc.phone) AS customer_phone,
                    COALESCE(NULLIF(TRIM(cm.customer_company_override), ''), NULLIF(cm.customer_company, ''), sce.company, sc.company) AS customer_company,
                    COALESCE(NULLIF(TRIM(cm.customer_address_override), ''), NULLIF(cm.customer_address, ''), sce.address, sc.address) AS customer_address,
                    COALESCE(NULLIF(TRIM(cm.customer_country_override), ''), NULLIF(cm.customer_country, ''), '') AS customer_country,
                    /* The company as the sync last wrote it, and whether the
                       shown one came from the storefront rule — so the popup
                       can mark an automatic rename and show what it replaced. */
                    COALESCE(NULLIF(cm.customer_company, ''), sce.company, sc.company) AS customer_company_synced,
                    CASE WHEN NULLIF(TRIM(cm.customer_company_override), '') IS NOT NULL
                         THEN cm.customer_company_override_auto ELSE 0 END AS customer_company_override_auto,
                    cm.customer_since_override,
                    cm.communication_preference,
                    cm.communication_notes,
                    cm.customer_links,
                    cm.primary_persona,
                    cm.total_spend_365d,
                    cm.aov,
                    cm.frequency,
                    cm.last_order_date,
                    cm.health_status,
                    cm.anomaly_risk,
                    cm.recommendation,
                    cm.manager_notes,
                    cm.agent_notes,
                    cm.shopify_revenue_generated,
                    cm.shopify_orders_count,
                    cm.shopify_top_order_name,
                    cm.shopify_top_order_value,
                    cm.shopify_revenue_daily,
                    {top_orders_out}
                    cm.created_at,
                    cm.first_order_date,
                    cm.source_customer_id,
                    COALESCE(NULLIF(cm.customer_since_override, ''), cm.registered_at, cm.first_order_date) AS registered_at,
                    cm.registered_at AS source_registered_at, cm.source_updated_at,
                    CASE WHEN NULLIF(TRIM(cm.customer_address_override), '') IS NULL THEN cm.customer_city END AS customer_city,
                    CASE WHEN NULLIF(TRIM(cm.customer_address_override), '') IS NULL THEN cm.customer_province END AS customer_province,
                    CASE WHEN NULLIF(TRIM(cm.customer_address_override), '') IS NULL THEN cm.customer_zip END AS customer_zip,
                    cm.order_metrics_status, cm.order_metrics_error, cm.metrics_as_of,
                    cm.lifetime_spend, cm.lifetime_orders_count, cm.source_currency,
                    cm.synced_at,
                    cm.draft_order_count,
                    cm.draft_refs,
                    /* NULL means nobody has ever reached out — not "long ago".
                       The list draws those two differently, so they must not be
                       collapsed into a zero here. */
                    ro.last_reach_out_at,
                    COALESCE(ro.reach_out_count, 0) AS reach_out_count,
                    COALESCE(ro.reach_out_unverified_count, 0) AS reach_out_unverified_count,
                    ro.reach_out_days,
                    ro.reach_out_channels
                FROM filtered_cm cm
                LEFT JOIN sc_by_email sce
                  ON cm.store = 'TDO' AND lower(trim(cm.customer_email)) = sce.email_key
                LEFT JOIN sc_by_name sc
                  ON cm.store = 'TDO' AND lower(trim(cm.customer_name)) = sc.name_key
                 AND sc.match_count = 1
                LEFT JOIN reach_by_key ro
                  ON ro.customer_id = cm.id
                """,
            page_params,
        ).fetchall()

        store_sync = sync_state.store_states(conn, store)
        expected_stores = {store.upper()} if store else {SHEET_PRIMARY_STORE, *API_PRIMARY_STORES}
        successful = [state["last_success_at"] for state in store_sync if state.get("last_success_at")]
        last_synced = min(successful) if len(successful) == len(expected_stores) else None

        # Summary stats
        stats = conn.execute(f"""
            SELECT
                COUNT(*) total,
                COUNT(DISTINCT store) stores,
                SUM(total_spend_365d) total_spend,
                AVG(total_spend_365d) avg_spend,
                SUM(CASE WHEN health_status = 'Growth Opportunity' THEN 1 ELSE 0 END) growth,
                SUM(CASE WHEN health_status = 'Nurture' THEN 1 ELSE 0 END) nurture,
                SUM(CASE WHEN health_status LIKE 'At Risk%' THEN 1 ELSE 0 END) at_risk,
                SUM(CASE WHEN anomaly_risk IS NOT NULL AND anomaly_risk != '' THEN 1 ELSE 0 END) flagged
            FROM customer_master {where}
        """, params).fetchone()

        customers = label_customer_channels(conn, [dict(r) for r in rows])
        if group_by_identity:
            by_id = {int(c["id"]): c for c in customers}
            customers = []
            for group in page_groups:
                tag = f"g{group[0]}"
                for cid in group:
                    if cid in by_id:
                        by_id[cid]["_identity_group"] = tag
                        customers.append(by_id[cid])
        if customers and custom_columns:
            customer_ids = [int(c["id"]) for c in customers if c.get("id") is not None]
            placeholders = ",".join("?" for _ in customer_ids)
            value_rows = conn.execute(
                f"""
                SELECT customer_id, column_id, value
                FROM customer_master_custom_values
                WHERE customer_id IN ({placeholders})
                """,
                customer_ids,
            ).fetchall() if customer_ids else []
            values_by_customer: dict[int, dict[str, str]] = {}
            for row in value_rows:
                values_by_customer.setdefault(int(row["customer_id"]), {})[str(row["column_id"])] = row["value"] or ""
            for c in customers:
                c["custom_values"] = values_by_customer.get(int(c["id"]), {})
        else:
            for c in customers:
                c["custom_values"] = {}
        for c in customers:
            if not c.get("customer_country"):
                c["customer_country"] = _derive_country(c.get("customer_address"), c.get("customer_phone"))
            if not slim:
                c["shopify_top_orders"] = _attach_style_numbers_to_top_orders(c.get("store"), c.get("shopify_top_orders"))

        _apply_net_revenue_365d(conn, customers)

    if slim:
        for c in customers:
            count = int(c.pop("shopify_top_orders_count", 0) or 0)
            head = _slim_listed_order(c.get("shopify_top_orders"))
            c["shopify_top_orders"] = [head] if head else []
            c["shopify_top_orders_count"] = count or len(c["shopify_top_orders"])

    result = {
        "total": total,
        "last_synced": last_synced,
        "store_sync": store_sync,
        "stats": {
            "total": stats["total"],
            "stores": stats["stores"],
            "total_spend": round(stats["total_spend"] or 0, 2),
            "avg_spend": round(stats["avg_spend"] or 0, 2),
            "growth_opportunity": stats["growth"],
            "nurture": stats["nurture"],
            "at_risk": stats["at_risk"],
            "flagged": stats["flagged"],
        },
        "customers": customers,
        "custom_columns": custom_columns,
        "assignees": assignees,
        "has_unassigned": bool(has_unassigned),
        "limit": limit,
        "offset": offset,
    }
    cache_set(cache_key, result, ttl=CUSTOMER_MASTER_CACHE_TTL_SECONDS)
    return result


# ── Automatic sync ───────────────────────────────────────────────────────────
# The W List used to sync only when someone pressed "Sync Customers", so it
# could sit days stale and customer service worked from an old list. This
# loop syncs whenever the last successful sync is older than the interval,
# measured from the real last sync, so a manual sync postpones the next one.
AUTO_SYNC_INTERVAL_HOURS = float(__import__("os").getenv("CUSTOMER_MASTER_AUTO_SYNC_HOURS", "12"))
_AUTO_SYNC_CHECK_SECONDS = 15 * 60
_AUTO_SYNC_STALE_RUN_HOURS = 3  # a "running" flag older than this is a crashed run
# A partial sync (one store failing) leaves the last-success time unchanged so
# it stays retryable — but without a floor it re-ran the WHOLE sync at every
# 15-minute check, for days, while one store stayed broken.
_AUTO_SYNC_RETRY_HOURS = float(__import__("os").getenv("CUSTOMER_MASTER_AUTO_SYNC_RETRY_HOURS", "1"))
_auto_sync_started = False
_last_auto_attempt: float | None = None  # time.monotonic() of this process's last auto run


def _auto_sync_due() -> bool:
    if _last_auto_attempt is not None and time.monotonic() - _last_auto_attempt < _AUTO_SYNC_RETRY_HOURS * 3600:
        return False
    status = get_sync_status()
    live = status.get("live") or {}
    if live.get("running"):
        try:
            updated = datetime.fromisoformat(str(live.get("updated_at")))
            if (datetime.now(timezone.utc) - updated).total_seconds() < _AUTO_SYNC_STALE_RUN_HOURS * 3600:
                return False  # a manual or earlier sync is still working
        except (TypeError, ValueError):
            return False
    hours = status.get("hours_since_sync")
    return (any(state["status"] != "complete" for state in status.get("stores", []))
            or status.get("last_synced_at") is None or hours is None or hours >= AUTO_SYNC_INTERVAL_HOURS)


def run_auto_sync_once() -> bool:
    """Sync if due; returns True when a sync ran. Never raises."""
    global _last_auto_attempt
    try:
        if not _auto_sync_due():
            return False
        _last_auto_attempt = time.monotonic()
        log.info("[CustomerMaster] Auto-sync starting (interval %.0fh)", AUTO_SYNC_INTERVAL_HOURS)
        sync_customer_master(force=True)
        return True
    except sqlite3.OperationalError as exc:
        if "locked" not in str(exc).lower():
            log.exception("[CustomerMaster] Auto-sync failed; will retry at the next check")
            mark_live_sync_failed(str(exc))
            return False
        # Another writer holds app.db. This check will run again in 15 minutes;
        # recording it as a failed sync would be wrong, and it would need the
        # same lock to do so.
        log.warning("[CustomerMaster] Auto-sync check skipped; database is locked")
        return False
    except Exception as exc:
        log.exception("[CustomerMaster] Auto-sync failed; will retry at the next check")
        mark_live_sync_failed(str(exc))
        return False


def start_auto_sync() -> None:
    """Background loop: checks every 15 minutes, syncs every AUTO_SYNC_INTERVAL_HOURS."""
    global _auto_sync_started
    if _auto_sync_started or AUTO_SYNC_INTERVAL_HOURS <= 0:
        return
    _auto_sync_started = True

    def loop() -> None:
        time.sleep(60)  # let start-up finish first
        while True:
            run_auto_sync_once()
            time.sleep(_AUTO_SYNC_CHECK_SECONDS)

    threading.Thread(target=loop, name="customer-master-auto-sync", daemon=True).start()
