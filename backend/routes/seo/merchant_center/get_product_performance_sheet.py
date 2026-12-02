# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
@router.get("/product-performance-sheet")
async def get_product_performance_sheet(
    store: str = Query("TDO"),
    force: bool = Query(False),
    user: dict = Depends(require_section('product_errors', need_sub_view='can_sub_view_product_errors_product_error')),
):
    import json
    import httpx

    selected_store = (store or "TDO").strip().upper()
    if selected_store not in PRODUCT_PERFORMANCE_STORES and selected_store != "ALL":
        selected_store = "TDO"

    sheet_cache_key = f"product_performance_sheet:{selected_store}:v16"
    if not force:
        cached_sheet = cache_get(sheet_cache_key)
        if isinstance(cached_sheet, dict):
            return cached_sheet

    if selected_store == "ALL":
        tasks = [
            get_product_performance_sheet(store=s, force=force, user=user)
            for s in ["TDO", "WDO", "KOS", "IM"]
        ]
        results = await asyncio.gather(*tasks)
        
        merged_headers = ["Channel"] + (results[0]["headers"] if results else [])
        merged_columns = [{"name": "Channel", "col_index": -1, "letter": ""}] + (results[0].get("columns") if results else [])
        merged_rows = []
        next_row_id = 1
        for s_idx, res in enumerate(results):
            s_name = ["TDO", "WDO", "KOS", "IM"][s_idx]
            for row in res.get("rows") or []:
                new_row = dict(row)
                new_row["source_store"] = s_name
                new_row["source_sheet_row"] = row.get("sheet_row")
                new_row["sheet_row"] = next_row_id
                new_row["values"] = [s_name] + row["values"]
                merged_rows.append(new_row)
                next_row_id += 1
                
        result = {
            "spreadsheet_id": PRODUCT_PERFORMANCE_SHEET_ID,
            "sheet_title": "All Channels",
            "headers": merged_headers,
            "columns": merged_columns,
            "rows": merged_rows,
            "sheet_error": next((r["sheet_error"] for r in results if r["sheet_error"]), ""),
        }
        cache_set(sheet_cache_key, result, ttl=15 * 60)
        return result

    headers: list[str] = []
    rows: list[dict] = []
    source_indices: list[int] = []
    sheet_error = ""
    callback_name = "tdoSheet"
    url = (
        f"https://docs.google.com/spreadsheets/d/{PRODUCT_PERFORMANCE_SHEET_ID}/gviz/tq"
        f"?sheet={selected_store}&tqx=responseHandler:{callback_name};out:json"
    )
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            response = await client.get(url)
            response.raise_for_status()

        text = response.text.strip()
        prefix = f"/*O_o*/\n{callback_name}("
        if text.startswith(prefix) and text.endswith(");"):
            text = text[len(prefix):-2]
        else:
            start = text.find("(")
            end = text.rfind(");")
            if start < 0 or end < 0:
                raise ValueError("Sheet response parse failed")
            text = text[start + 1:end]

        payload = json.loads(text)
        table = payload.get("table") or {}
        headers = [str(col.get("label") or f"Column {index + 1}").strip() for index, col in enumerate(table.get("cols") or [])]
        source_indices = list(range(len(headers)))
        for index, row in enumerate(table.get("rows") or []):
            cells = row.get("c") or []
            values = []
            for col_index, _ in enumerate(headers):
                cell = cells[col_index] if col_index < len(cells) else None
                values.append(str((cell or {}).get("f") or (cell or {}).get("v") or "").strip())
            if any(value.strip() for value in values):
                rows.append({"sheet_row": index + 1, "values": values, "source": "sheet"})
        await _hydrate_product_performance_data(headers, rows, selected_store)
    except Exception as exc:
        sheet_error = str(exc) or "Sheet load skipped"
        headers = [
            "Style Number",
            "Vendor Name",
            "Dress Image",
            "Product URL",
            "Admin Link",
            "Date Created",
            "Anomalies / Flags",
            "Page Views vs Units Sold",
            "Conversion Rate",
            "TDO Return Rate",
        ]
        source_indices = [-1] * len(headers)
        rows = []

    headers, rows, source_indices = _attach_product_error_issues(headers, rows, selected_store, source_indices)
    rows = _append_product_error_db_rows(headers, rows, selected_store)
    await _hydrate_product_performance_data(headers, rows, selected_store)

    # Filter columns to only include user-specified headers
    ALLOWED_HEADERS = {
        "channel",
        "style number",
        "vendor name",
        "dress image",
        "product url",
        "admin link",
        "date created",
        "issue code",
        "⚠️ anomalies / flags",
        "anomalies / flags",
        "listing improvement notes",
        "monitoring status",
    }
    base_allowed_indices = [
        i for i, h in enumerate(headers)
        if h.strip().lower() in ALLOWED_HEADERS
    ]
    last_base_index = max(base_allowed_indices, default=-1)
    allowed_indices = [
        i for i, h in enumerate(headers)
        if i in base_allowed_indices or (i > last_base_index and str(h or "").strip())
    ]
    columns = [
        {
            "name": headers[i],
            "col_index": source_indices[i] if i < len(source_indices) else -1,
            "letter": _sheet_col_letter(source_indices[i]) if i < len(source_indices) and source_indices[i] >= 0 else "",
        }
        for i in allowed_indices
    ]
    headers = [headers[i] for i in allowed_indices]
    filtered_rows = []
    for r in rows:
        new_row = dict(r)
        new_row["values"] = [r["values"][i] for i in allowed_indices]
        filtered_rows.append(new_row)
    rows = filtered_rows

    result = {
        "spreadsheet_id": PRODUCT_PERFORMANCE_SHEET_ID,
        "sheet_title": selected_store,
        "headers": headers,
        "columns": columns,
        "rows": rows,
        "sheet_error": sheet_error,
    }
    cache_set(sheet_cache_key, result, ttl=15 * 60)
    return result

@router.post("/merchant-issues/live-targeted")
async def get_live_targeted_merchant_issues(
    body: dict = Body(...),
    user: dict = Depends(require_section('product_errors', need_sub_view='can_sub_view_product_errors_error_overview')),
):
    raw_ids = body.get("product_ids") or []
    product_ids = [str(pid).strip() for pid in raw_ids if str(pid or "").strip()]
    product_ids = product_ids[:100]
    if not product_ids:
        return {"rows": []}
    return {"rows": _live_issue_rows_for_product_ids(product_ids)}


@router.post("/merchant-issues/product-images")
async def get_merchant_issue_product_images(
    body: dict,
    user: dict = Depends(require_section('product_errors', need_sub_view='can_sub_view_product_errors_error_overview')),
):
    """
    Accept { "product_ids": ["shopify_US_15305121366387_62591273894", ...],
             "links":     { "shopify_US_15305121366387_62591273894": "https://...", ... } }
    Returns { "images": { "shopify_US_15305121366387_62591273894": ["url1", "url2", ...], ... } }
    Uses public Shopify storefront .json API (no auth required).
    Redis cache (prod_img: prefix, 30 min TTL).
    """
    import httpx

    raw_ids: list[str] = body.get("product_ids", [])
    links: dict[str, str] = body.get("links", {})
    if not raw_ids:
        return {"images": {}}

    # 1. Map raw_id -> storefront product JSON URL from the original link.
    handle_map: dict[str, str] = {}
    for rid in raw_ids:
        link = links.get(rid, "")
        m = re.search(r"^(https?://[^/]+)/products/([^/?#]+)", link)
        if m:
            handle_map[rid] = f"{m.group(1)}/products/{m.group(2)}.json"

    # 2. Extract unique handles
    unique_handles = list(set(handle_map.values()))

    # 3. Check cache for unique handles
    handle_to_images: dict[str, list[str]] = {}
    uncached_handles: list[str] = []
    for handle in unique_handles:
        cache_key = f"prod_img:{handle}"
        cached = cache_get(cache_key)
        if cached is not None:
            handle_to_images[handle] = _clean_product_image_urls(cached)
        else:
            uncached_handles.append(handle)

    # 4. Fetch uncached handles asynchronously in parallel (with concurrency limit)
    if uncached_handles:
        async def _fetch_single(client: httpx.AsyncClient, handle: str) -> tuple[str, list[str]]:
            try:
                headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"}
                resp = await client.get(handle, headers=headers, timeout=10.0)
                if resp.status_code != 200:
                    return handle, []
                data = resp.json()
                product = data.get("product", {})
                images = product.get("images", [])
                urls = _clean_product_image_urls([img["src"] for img in images if img.get("src")])
                return handle, urls
            except Exception:
                return handle, []

        sem = asyncio.Semaphore(10)

        async def _fetch_with_sem(client: httpx.AsyncClient, handle: str) -> tuple[str, list[str]]:
            async with sem:
                res = await _fetch_single(client, handle)
                await asyncio.sleep(0.05)  # slight spacing delay
                return res

        async with httpx.AsyncClient() as client:
            tasks = [_fetch_with_sem(client, h) for h in uncached_handles]
            fetched_results = await asyncio.gather(*tasks)
            for handle, urls in fetched_results:
                urls = _clean_product_image_urls(urls)
                handle_to_images[handle] = urls
                cache_set(f"prod_img:{handle}", urls, ttl=1800)

    # 5. Fallback to locally cached Shopify images for drafts/private products.
    local_images: dict[str, list[str]] = {}
    base_ids = sorted({_base_product_id(rid) for rid in raw_ids if _base_product_id(rid)})
    if base_ids:
        placeholders = ",".join("?" for _ in base_ids)
        try:
            with get_db() as conn:
                rows = conn.execute(
                    f"""
                    SELECT product_id, src
                      FROM product_images
                     WHERE product_id IN ({placeholders})
                       AND COALESCE(src, '') != ''
                     ORDER BY product_id, position
                    """,
                    base_ids,
                ).fetchall()
                for row in rows:
                    pid = str(row["product_id"])
                    local_images.setdefault(pid, [])
                    src = row["src"]
                    if src and src not in local_images[pid]:
                        local_images[pid].append(src)
                    local_images[pid] = _clean_product_image_urls(local_images[pid])
        except Exception as exc:
            print(f"[MerchantImages] Local image fallback failed: {exc}")

    # 6. Fallback to dashboard image_url by style for Merchant IDs whose
    # Shopify product ID no longer matches the current dashboard product ID.
    style_images: dict[str, list[str]] = {}
    styles = sorted({_style_from_merchant_product_id(rid) for rid in raw_ids if _style_from_merchant_product_id(rid)})
    if styles:
        placeholders = ",".join("?" for _ in styles)
        try:
            data_conn = sqlite3.connect(settings.DATA_DB_PATH)
            data_conn.row_factory = sqlite3.Row
            rows = data_conn.execute(
                f"""
                SELECT style, image_url
                  FROM dashboard
                 WHERE UPPER(style) IN ({placeholders})
                   AND COALESCE(image_url, '') != ''
                """,
                styles,
            ).fetchall()
            data_conn.close()
            for row in rows:
                style_images[str(row["style"]).upper()] = [row["image_url"]]
        except Exception as exc:
            print(f"[MerchantImages] Dashboard image fallback failed: {exc}")

    # 5.5. Fallback using pre-loaded local products lookup map
    lookup_images: dict[str, list[str]] = {}
    try:
        product_lookup = _cached_product_lookup_from_data_db("TDO")
    except Exception:
        product_lookup = {}

    gmc_images: dict[str, list[str]] = {}
    unresolved_for_gmc: list[str] = []
    for rid in raw_ids:
        handle = handle_map.get(rid)
        urls = handle_to_images.get(handle, []) if handle else []
        if not urls:
            urls = local_images.get(_base_product_id(rid), [])
        if not urls:
            # Try to lookup image in local products lookup map
            link = links.get(rid, "")
            match = re.search(r"/products/([^/?#]+)", link) if link else None
            link_handle = match.group(1).lower() if match else ""
            
            img = product_lookup.get("pid", {}).get(rid, {}).get("image")
            if not img and link_handle:
                img = product_lookup.get("handle", {}).get(link_handle, {}).get("image")
            if not img:
                base_id = _base_product_id(rid)
                if base_id:
                    img = product_lookup.get("pid", {}).get(base_id, {}).get("image")
            if img:
                urls = [img]
                lookup_images[rid] = urls
        if not urls:
            urls = style_images.get(_style_from_merchant_product_id(rid), [])
        if not urls:
            unresolved_for_gmc.append(rid)
            
    if unresolved_for_gmc:
        gmc_images = _fetch_gmc_product_images(unresolved_for_gmc)

    # 7. Populate final result mapping back to raw_ids
    result: dict[str, list[str]] = {}
    for rid in raw_ids:
        handle = handle_map.get(rid)
        urls = handle_to_images.get(handle, []) if handle else []
        if not urls:
            urls = local_images.get(_base_product_id(rid), [])
        if not urls:
            urls = lookup_images.get(rid, [])
        if not urls:
            urls = style_images.get(_style_from_merchant_product_id(rid), [])
        if not urls:
            urls = gmc_images.get(rid, [])
        result[rid] = urls or []

    return {"images": result}




    return {"images": result}


# ─────────────────────────────────────────────────────────────────────────
# Inventory update tab (Product Errors): Google Sheet + Freshdesk detail
# ─────────────────────────────────────────────────────────────────────────
INVENTORY_UPDATE_SHEET_ID = "1ikSvGcHWOOQ6gsXKLoafMrqN_1hIjz5VnyOENiIPwfA"


@router.get("/inventory-update-sheet")
async def get_inventory_update_sheet(
    gid: int = Query(0),
    user: dict = Depends(require_section(['products', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_inventory_update'})),
):
    """Inventory Update Google Sheet -> {headers, rows} via gviz (public 'anyone with link')."""
    import json, re
    url = f"https://docs.google.com/spreadsheets/d/{INVENTORY_UPDATE_SHEET_ID}/gviz/tq?tqx=out:json&gid={gid}"
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            text = (await client.get(url)).text
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Sheet fetch failed: {exc}")
    m = re.search(r"setResponse\((.*)\);?\s*$", text, re.S)
    if not m:
        raise HTTPException(status_code=502, detail="Could not parse sheet (share it as 'Anyone with the link -> Viewer')")
    table = json.loads(m.group(1)).get("table", {})
    headers = [str(c.get("label") or c.get("id") or "").strip() for c in table.get("cols", [])]
    rows = []
    for r in table.get("rows", []):
        vals = []
        for cell in (r.get("c") or []):
            v = None if cell is None else (cell.get("f") if cell.get("f") is not None else cell.get("v"))
            vals.append("" if v is None else str(v))
        rows.append({"values": vals})
    return {"headers": headers, "rows": rows}


@router.get("/freshdesk-ticket-detail")
async def get_freshdesk_ticket_detail(
    ticket: str = Query(...),
    user: dict = Depends(require_section(['products', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_inventory_update'})),
):
    """Freshdesk ticket detail + attachments. `ticket` = id or a Freshdesk URL."""
    import re
    from services import freshdesk_service as fd
    m = re.search(r"(\d{3,})", str(ticket))
    if not m:
        raise HTTPException(status_code=400, detail="No ticket id found in value")
    tid = int(m.group(1))
    try:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=2) as pool:
            t_fut = pool.submit(fd._get, f"/api/v2/tickets/{tid}", {"include": "requester"})
            c_fut = pool.submit(fd.fetch_ticket_conversations, tid)
            t = t_fut.result()
            convos = c_fut.result()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Freshdesk error: {exc}")

    def _atts(o):
        return [
            {"name": a.get("name"), "url": a.get("attachment_url") or a.get("url"),
             "content_type": a.get("content_type"), "size": a.get("size")}
            for a in (o.get("attachments") or [])
        ]

    requester = t.get("requester") or {}
    return {
        "ticket_id": tid,
        "subject": t.get("subject"),
        "status": t.get("status"),
        "requester": requester.get("email") or requester.get("name"),
        "created_at": t.get("created_at"),
        "body_html": t.get("description") or t.get("description_text") or "",
        "attachments": _atts(t),
        "conversations": [
            {"from": c.get("from_email") or c.get("support_email") or c.get("to_emails"),
             "body_html": c.get("body") or c.get("body_text") or "", "created_at": c.get("created_at"),
             "attachments": _atts(c)}
            for c in (convos or [])
        ],
    }


# ─────────────────────────────────────────────────────────────────────────
# Inventory update tab: inbox email feed (Freshdesk-backed)
#
# Lists emails received at sales@ + info@thedressoutlet.com in the last
# 7 days, keeping only those that have attachments OR mention inventory /
# the "New/Update" keyword set. Attachment presence is enriched into
# freshdesk_tickets.has_attachments by the hourly sync plus a bounded
# background pass kicked off on each load.
# ─────────────────────────────────────────────────────────────────────────

# Display label → case-insensitive pattern. Stems cover simple variants
# (e.g. "discount"/"discounted", "promo"/"promotion", "sale"/"sales").
INVENTORY_UPDATE_NEW_UPDATE_KEYWORDS: list[tuple[str, str]] = [
    ("New styles", r"\bnew\s+styles?\b"),
    ("Sales", r"\bsales?\b"),
    ("Closeout", r"\bclose[\s-]?outs?\b"),
    ("Discontinued", r"\bdiscontinu\w*"),
    ("Clearance", r"\bclearances?\b"),
    ("Liquidation", r"\bliquidat\w*"),
    ("Overstock", r"\boverstock\w*"),
    ("Promo", r"\bpromos?\b|\bpromotion\w*"),
    ("Discount", r"\bdiscount\w*"),
    ("New arrivals", r"\bnew\s+arrivals?\b"),
    ("Retiring", r"\bretir(?:e|es|ed|ing|ement)\b"),
    ("Last chance", r"\blast\s+chance\b"),
]
INVENTORY_MENTION_PATTERN = r"\binventor(?:y|ies)\b"

# Subjects that are never real inventory updates — dropped from the feed per the
# Customer-Service lead's list: "Assigned to Group -" marketing blasts, refunds,
# returns, chat / live-chat, escalations, mail bounces (undelivered / returned to
# sender), and contact-form "new customer" notifications.
_INV_EXCLUDE_SUBJECT = re.compile(
    r"undelivered\s+mail|return(?:ed)?\s+to\s+sender|mail\s+delivery\s+(?:failed|failure|subsystem)"
    r"|delivery\s+status\s+notification|failure\s+notice|mailer-daemon|postmaster"
    r"|new\s+customer\s+message|contact\s+form|new\s+message\s+from\s+your\s+online\s+store"
    r"|^\s*assigned\s+to\s+group\b"
    r"|\bchat\b|escalat|\brefund|\breturn(?:s|ed|ing)?\b",
    re.I,
)
# Freshdesk groups whose tickets should never appear in the inventory feed.
_INV_EXCLUDE_GROUPS = {"Escalations"}

# Order / claim / reference mail is not an inventory update — drop rows that
# reference an order id ("Order #237756"), an insurance/shipping claim
# ("Claim #SHPJX-071326114258"), a "#…" reference number, or say "thank you for
# your recent order". Matched against subject + body (works in both bubbles).
_INV_ORDER_RE = re.compile(
    r"thank you for your (?:recent )?order"
    r"|\border\b[\s:#\-]*\d{3,}"
    r"|\b(?:insurance\s+)?claim\b[\s:#\-]*[a-z0-9]{3,}"
    r"|#[a-z0-9][a-z0-9\-]{0,14}\d{4,}",
    re.I,
)
_att_enrich_running = False


async def _run_attachment_enrichment_bg() -> None:
    """Fire-and-forget bounded attachment check so the feed converges quickly
    between hourly syncs. Guarded so only one pass runs at a time."""
    global _att_enrich_running
    if _att_enrich_running:
        return
    _att_enrich_running = True
    try:
        def _work():
            from services import freshdesk_service as fd
            with get_db() as conn:
                return fd.enrich_attachment_flags(conn, limit=60)
        await asyncio.get_event_loop().run_in_executor(None, _work)
    except Exception as exc:
        print(f"[InventoryUpdate] background attachment enrichment failed: {exc}")
    finally:
        _att_enrich_running = False


def _fetch_sheet_ticket_map() -> dict[str, str]:
    import requests
    import json
    import re
    url = f"https://docs.google.com/spreadsheets/d/{INVENTORY_UPDATE_SHEET_ID}/gviz/tq?tqx=out:json&gid=0"
    ticket_map = {}
    try:
        r = requests.get(url, timeout=10)
        if r.status_code == 200:
            m = re.search(r"setResponse\((.*)\);?\s*$", r.text, re.S)
            if m:
                table = json.loads(m.group(1)).get("table", {})
                cols = table.get("cols", [])
                headers = [str(c.get("label") or c.get("id") or "").strip().lower() for c in cols]
                
                # Find index of Ticket # and Company
                ticket_idx = -1
                company_idx = -1
                for idx, h in enumerate(headers):
                    if "ticket" in h:
                        ticket_idx = idx
                    elif h == "company":
                        company_idx = idx
                
                if ticket_idx >= 0 and company_idx >= 0:
                    for row in table.get("rows", []):
                        cells = row.get("c") or []
                        if len(cells) > max(ticket_idx, company_idx):
                            t_cell = cells[ticket_idx]
                            c_cell = cells[company_idx]
                            t_val = "" if t_cell is None else str(t_cell.get("f") if t_cell.get("f") is not None else t_cell.get("v"))
                            c_val = "" if c_cell is None else str(c_cell.get("f") if c_cell.get("f") is not None else c_cell.get("v"))
                            
                            # Extract ticket ID digits
                            m_tid = re.search(r"(\d{3,})", t_val)
                            if m_tid and c_val.strip():
                                ticket_map[m_tid.group(1)] = c_val.strip()
    except Exception as exc:
        print(f"[InventoryUpdate] failed to fetch sheet ticket mapping: {exc}")
    return ticket_map


@router.get("/inventory-update-emails")
async def get_inventory_update_emails(user: dict = Depends(require_section(['products', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_inventory_update'}))):
    """Filtered inbox email feed for the Inventory Update tab -> {emails, ...}."""
    from services import freshdesk_service as fd

    # Kick off (non-blocking) attachment enrichment for still-unchecked tickets.
    asyncio.create_task(_run_attachment_enrichment_bg())

    def _build() -> dict:
        from datetime import datetime, timedelta
        inboxes = list(fd.INVENTORY_UPDATE_INBOXES)
        window = fd.INVENTORY_UPDATE_WINDOW_DAYS
        cutoff = (datetime.utcnow() - timedelta(days=window)).strftime("%Y-%m-%dT%H:%M:%SZ")
        placeholders = ",".join("?" for _ in inboxes)
        with get_db() as conn:
            rows = conn.execute(
                f"""SELECT id, subject, description_text, requester_email,
                           support_email, status_label, created_at, has_attachments,
                           group_name, attachment_kind
                      FROM freshdesk_tickets
                     WHERE support_email IN ({placeholders})
                       AND created_at >= ?
                     ORDER BY created_at DESC""",
                (*inboxes, cutoff),
            ).fetchall()

        compiled = [(name, re.compile(pat, re.I)) for name, pat in INVENTORY_UPDATE_NEW_UPDATE_KEYWORDS]
        inv_re = re.compile(INVENTORY_MENTION_PATTERN, re.I)

        # Load designers from master vendor list
        designers = []
        try:
            from services.merchandising.vendor_list_service import get_vendor_list
            vl = get_vendor_list()
            designers = [row["designer"] for row in vl.get("rows", []) if row.get("designer")]
        except Exception as exc:
            print(f"[InventoryUpdate] failed to load vendor list for matching: {exc}")

        # Fetch sheet ticket map
        sheet_map = _fetch_sheet_ticket_map()

        def _detect_designer(ticket_id: int | str, requester_email: str, subject: str) -> str:
            excluded = {"etsy", "tiktok", "amazon", "shopify"}
            
            # 1. Match from sheet
            tid_str = str(ticket_id).strip()
            if tid_str in sheet_map:
                company = sheet_map[tid_str].strip()
                comp_lower = company.lower()
                if comp_lower in excluded:
                    return "Other"
                if comp_lower == "sydneys closet":
                    return "Sydney's Closet"
                return company
            
            # 2. Match from vendor list
            email_normalized = requester_email.lower().strip()
            subject_normalized = subject.lower().strip()
            
            # Check if email is from an excluded platform domain first
            if "@" in email_normalized:
                domain = email_normalized.split("@")[1]
                domain_clean = re.sub(r"[^a-z0-9]", "", domain.split(".")[0])
                if domain_clean in excluded:
                    return "Other"

            for d in designers:
                d_normalized = d.lower().strip()
                if d_normalized in excluded:
                    continue
                d_clean = re.sub(r"[^a-z0-9]", "", d_normalized)
                if not d_clean:
                    continue
                
                # Check email domain name
                if "@" in email_normalized:
                    domain = email_normalized.split("@")[1]
                    domain_clean = re.sub(r"[^a-z0-9]", "", domain.split(".")[0])
                    if d_clean in domain_clean or domain_clean in d_clean:
                        if d_normalized == "sydneys closet":
                            return "Sydney's Closet"
                        return d
                
                # Check subject line
                subject_clean = re.sub(r"[^a-z0-9]", "", subject_normalized)
                if d_clean in subject_clean:
                    if d_normalized == "sydneys closet":
                        return "Sydney's Closet"
                    return d
            
            return "Other"

        emails: list[dict] = []
        pending_checks = 0
        for r in rows:
            subject = r["subject"] or ""
            blob = f"{subject}\n{r['description_text'] or ''}"
            # Drop non-inventory noise (CS lead's list): assigned-to-group marketing,
            # refund/return, chat/live, escalation, mail bounces, contact-form "new
            # customer", plus order-status / order-confirmation mail (order ids or
            # "thank you for your recent order").
            if (_INV_EXCLUDE_SUBJECT.search(subject)
                    or (r["group_name"] in _INV_EXCLUDE_GROUPS)
                    or _INV_ORDER_RE.search(blob)):
                continue
            has_att = r["has_attachments"]  # 1 / 0 / NULL(=not yet checked)
            kind = r["attachment_kind"]     # 'doc' / 'image' / 'none' / NULL(=pending)
            if has_att is None:
                pending_checks += 1
            text = f"{r['subject'] or ''}\n{r['description_text'] or ''}"
            matched = [name for name, rx in compiled if rx.search(text)]
            inv_mention = bool(inv_re.search(text))

            # "Inventory" = has a DOCUMENT attachment (pdf/csv/xls/…). Image-only
            # mail is customer photos, not inventory, so it does not qualify. While
            # an attachment is still pending classification (kind is None) keep it
            # optimistically. Keep row if: doc attachment, pending attachment,
            # inventory mention, or a New/Update keyword.
            has_doc = kind == "doc"
            if not (has_doc or (has_att == 1 and kind is None) or inv_mention or matched):
                continue

            categories: list[str] = []
            if has_doc:
                categories.append("inventory")
            if matched:
                categories.append("new_update")

            snippet = re.sub(r"\s+", " ", (r["description_text"] or "").strip())[:220]
            
            req_email = r["requester_email"] or ""
            emails.append({
                "ticket_id": r["id"],
                "subject": r["subject"] or "",
                "from": req_email,
                "to": r["support_email"] or "",
                "date": r["created_at"] or "",
                "status": r["status_label"] or "",
                "has_attachments": None if has_att is None else bool(has_att),
                "attachment_kind": kind,
                "matched_keywords": matched,
                "inventory_mention": inv_mention,
                "categories": categories,
                "snippet": snippet,
                "designer": _detect_designer(r["id"], req_email, r["subject"] or ""),
            })

        try:
            from services import zoho_mail_service as zoho
            zoho_result = zoho.fetch_inventory_update_emails(
                INVENTORY_UPDATE_NEW_UPDATE_KEYWORDS,
                INVENTORY_MENTION_PATTERN,
                _INV_EXCLUDE_SUBJECT,
                _INV_ORDER_RE,
                inboxes=inboxes,
                window_days=window,
            )
            for item in zoho_result.get("emails", []):
                if not item.get("designer"):
                    item["designer"] = _detect_designer(item.get("ticket_id", ""), item.get("from", ""), item.get("subject", ""))
                emails.append(item)
        except Exception as exc:
            print(f"[InventoryUpdate] Zoho Mail fetch failed: {exc}")

        emails.sort(key=lambda e: str(e.get("date") or ""), reverse=True)

        return {
            "emails": emails,
            "window_days": window,
            "inboxes": inboxes,
            "attachment_checks_pending": pending_checks,
        }

    return await asyncio.get_event_loop().run_in_executor(None, _build)



