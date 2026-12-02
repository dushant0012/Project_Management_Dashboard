# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _commit_verified_file(file_id: int, actor: dict[str, Any] | None = None) -> dict[str, Any]:
    """Commit verified JSON and activate it in one database transaction."""
    payload, path, file_row = _load_staged_json(file_id)
    if payload.get("status") not in {"verified", "committed"}:
        raise ValueError("Shopify must verify the staged Viktor JSON before database commit")
    vendor = str(payload["source"].get("vendor") or UNKNOWN_VENDOR)
    shopify = payload.get("shopify_settings") or {}
    old_json_paths: list[Path] = []
    batch_ids: set[int] = set()
    current_change_ids: set[int] = set()
    current_queue_ids: set[int] = set()
    change_count = 0
    with get_db(write=True) as conn:
        current = conn.execute("SELECT * FROM vendor_source_files WHERE id=?", (file_id,)).fetchone()
        if not current:
            raise ValueError("The source attachment no longer exists")
        old_sources = _prior_vendor_sources(conn, current)
        old_json_paths = [_staged_json_path(row) for row in old_sources if row.get("stored_path")]
        seen_types: set[str] = set()
        for record in payload["records"]:
            work_type = str(record["work_type"])
            seen_types.add(work_type)
            batch_id = _upsert_batch(
                conn=conn,
                batch_key=f"file:{file_id}:{work_type}",
                vendor=vendor,
                work_type=work_type,
                source_file_id=file_id,
                sheet_batch_id=None,
                queue_id=None,
            )
            batch_ids.add(batch_id)
            queue_item_id = _upsert_local_queue_item(
                conn=conn,
                file_id=file_id,
                batch_id=batch_id,
                work_type=work_type,
                vendor=vendor,
                filename=str(payload["source"].get("filename") or file_row.get("original_name") or "attachment"),
                source_row=str(record.get("source_row") or ""),
                sku=str(record.get("sku") or ""),
                style=str(record.get("style") or ""),
                color=str(record.get("color") or ""),
                size=str(record.get("size") or ""),
                quantity=str(record.get("quantity") or ""),
                reason=str(record.get("reason") or f"Imported {work_type}"),
                issue=next((str(field.get("issue_text") or field.get("issue_code")) for field in record.get("fields") or [] if field.get("issue_code")), None),
            )
            current_queue_ids.add(queue_item_id)
            for field in record.get("fields") or []:
                verification = field.get("verification") or {}
                observed = verification.get("observed") if isinstance(verification.get("observed"), dict) else {}
                values = {
                    "change_key": f"file:{file_id}:{work_type}:{queue_item_id}:{field.get('field_name')}",
                    "batch_id": batch_id,
                    "queue_item_id": queue_item_id,
                    "source_row": record.get("source_row"),
                    "sku": record.get("sku"),
                    "style": record.get("style"),
                    "color": record.get("color"),
                    "size": record.get("size"),
                    "change_type": work_type,
                    "field_name": field.get("field_name"),
                    "current_value": verification.get("current_value"),
                    "expected_value": field.get("expected_value"),
                    "inventory_mode": shopify.get("inventory_mode") or "unknown",
                    "shopify_store": shopify.get("store") or "tdo",
                    "inventory_location_id": shopify.get("inventory_location_id"),
                    "shopify_product_id": observed.get("product_id"),
                    "shopify_variant_id": observed.get("variant_id"),
                    "issue_code": field.get("issue_code"),
                    "issue_text": field.get("issue_text"),
                }
                change_id = _upsert_change(conn=conn, **values)
                current_change_ids.add(change_id)
                conn.execute(
                    """
                    UPDATE vendor_expected_changes
                       SET baseline_status=?,baseline_observed_value=?,baseline_error=?,
                           baseline_checked_at=datetime('now'),current_value=?,
                           shopify_product_id=COALESCE(?,shopify_product_id),
                           shopify_variant_id=COALESCE(?,shopify_variant_id),
                           shopify_inventory_item_id=COALESCE(?,shopify_inventory_item_id),
                           updated_at=datetime('now')
                     WHERE id=?
                    """,
                    (
                        verification.get("result") or "stale",
                        json.dumps(observed, default=str),
                        verification.get("error"),
                        verification.get("current_value"),
                        observed.get("product_id"),
                        observed.get("variant_id"),
                        observed.get("inventory_item_id"),
                        change_id,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO vendor_verifications(
                        batch_id,expected_change_id,shopify_store,phase,result,
                        expected_json,observed_json,error,checked_by
                    ) VALUES (?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        batch_id,
                        change_id,
                        shopify.get("store") or "tdo",
                        "baseline",
                        verification.get("result") or "stale",
                        json.dumps({
                            "field": field.get("field_name"),
                            "value": field.get("expected_value"),
                            "location_id": shopify.get("inventory_location_id"),
                        }),
                        json.dumps(observed, default=str),
                        verification.get("error"),
                        (actor or {}).get("id"),
                    ),
                )
                change_count += 1

        if batch_ids:
            batch_placeholders = ",".join("?" for _ in batch_ids)
            stale = conn.execute(
                f"SELECT id,queue_item_id FROM vendor_expected_changes WHERE batch_id IN ({batch_placeholders})",
                tuple(batch_ids),
            ).fetchall()
            stale_change_ids = [int(row["id"]) for row in stale if int(row["id"]) not in current_change_ids]
            stale_queue_ids = {
                int(row["queue_item_id"]) for row in stale
                if row["queue_item_id"] and int(row["queue_item_id"]) not in current_queue_ids
            }
            if stale_change_ids:
                placeholders = ",".join("?" for _ in stale_change_ids)
                conn.execute(f"DELETE FROM vendor_verifications WHERE expected_change_id IN ({placeholders})", stale_change_ids)
                conn.execute(f"DELETE FROM vendor_expected_changes WHERE id IN ({placeholders})", stale_change_ids)
            if stale_queue_ids:
                placeholders = ",".join("?" for _ in stale_queue_ids)
                conn.execute(
                    f"UPDATE viktor_listing_queue_items SET active=0,updated_at=datetime('now') WHERE id IN ({placeholders})",
                    tuple(stale_queue_ids),
                )

        classification = "mixed" if len(seen_types) > 1 else next(iter(seen_types), "unknown")
        metadata = json.loads(current["parser_metadata_json"] or "{}")
        metadata.update({
            "mapping": payload.get("mapping"),
            "staged_json": path.relative_to(Path(settings.UPLOADS_DIR).resolve()).as_posix(),
            "verification": payload.get("verification"),
        })
        conn.execute(
            """
            UPDATE vendor_source_files
               SET parse_status='parsed',classification=?,parse_error=NULL,
                   parser_method='viktor',parser_metadata_json=?,updated_at=datetime('now')
             WHERE id=?
            """,
            (classification, json.dumps(metadata, ensure_ascii=False), file_id),
        )
        replaced = _activate_source_file(file_id, actor, conn=conn)
        _event(
            conn,
            vendor=vendor,
            batch_id=None,
            event_type="shopify_baseline",
            message=f"Verified staged JSON against Shopify and committed {change_count} change(s)",
            actor=actor,
            metadata={"source_file_id": file_id, "batches": len(batch_ids), "changes": change_count},
        )

    postprocess_errors: list[str] = []
    payload.update(status="committed", committed_at=_now())
    try:
        _write_staged_json(path, payload)
    except Exception as exc:
        postprocess_errors.append(f"JSON status update failed: {exc}")
    for old_path in old_json_paths:
        if old_path != path:
            try:
                old_path.unlink(missing_ok=True)
            except OSError as exc:
                postprocess_errors.append(f"Old JSON cleanup failed: {exc}")
    try:
        refresh_batch_states()
    except Exception as exc:
        postprocess_errors.append(f"Batch status refresh failed: {exc}")
    return {
        "file_id": file_id,
        "batches": len(batch_ids),
        "changes": change_count,
        "replaced": replaced,
        "json_path": path.relative_to(Path(settings.UPLOADS_DIR).resolve()).as_posix(),
        "verification": payload.get("verification") or {},
        "postprocess_errors": postprocess_errors,
    }


def _mark_file_parse_error(file_id: int, error: Exception | str) -> None:
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE vendor_source_files SET parse_status='error',parse_error=?,updated_at=datetime('now') WHERE id=?",
            (str(error), file_id),
        )
        batch_ids = [int(row[0]) for row in conn.execute(
            """
            SELECT id FROM vendor_work_batches
            WHERE source_file_id=? AND approval_status='pending' AND viktor_status='not_started'
            """,
            (file_id,),
        ).fetchall()]
        if batch_ids:
            placeholders = ",".join("?" for _ in batch_ids)
            conn.execute(
                f"UPDATE vendor_work_batches SET excluded=1,status='excluded',updated_at=datetime('now') WHERE id IN ({placeholders})",
                batch_ids,
            )
            conn.execute(
                f"UPDATE vendor_expected_changes SET approval_status='excluded',verification_status='excluded',updated_at=datetime('now') WHERE batch_id IN ({placeholders})",
                batch_ids,
            )


def _ensure_document_review(
    file_id: int,
    vendor: str,
    filename: str,
    *,
    issue_code: str | None = None,
    issue_text: str | None = None,
    field_name: str = "document",
) -> None:
    with get_db(write=True) as conn:
        batch_id = _upsert_batch(
            conn=conn, batch_key=f"file:{file_id}:document_review", vendor=vendor, work_type="unknown",
            source_file_id=file_id, sheet_batch_id=None, queue_id=None,
        )
        issue_code = issue_code or ("unknown_vendor" if vendor == UNKNOWN_VENDOR else "document_requires_review")
        issue_text = issue_text or (
            "Sender could not be mapped to a managed vendor"
            if vendor == UNKNOWN_VENDOR else
            "This attachment requires staff review before Shopify comparison"
        )
        _upsert_change(
            conn=conn, change_key=f"file:{file_id}:document_review", batch_id=batch_id, queue_item_id=None,
            source_row=None, sku=None, style=None, color=None, size=None, change_type="unknown",
            field_name=field_name, current_value=None, expected_value=filename, inventory_mode="unknown",
            shopify_store="tdo", shopify_product_id=None, shopify_variant_id=None,
            inventory_location_id=None, issue_code=issue_code, issue_text=issue_text,
        )
        conn.execute(
            "UPDATE vendor_source_files SET parse_status='stored_review',classification='conversation_review',updated_at=datetime('now') WHERE id=?",
            (file_id,),
        )
        _activate_source_file(file_id, conn=conn)


def _vendor_reference(*, force_refresh: bool = False) -> dict[str, Any]:
    """Read Sheet1 directly and keep only a short-lived process cache."""
    global _VENDOR_REFERENCE_CACHE, _VENDOR_REFERENCE_EXPIRES_AT, _VENDOR_REFERENCE_STATUS

    now = time.monotonic()
    if not force_refresh and _VENDOR_REFERENCE_CACHE and now < _VENDOR_REFERENCE_EXPIRES_AT:
        return _VENDOR_REFERENCE_CACHE
    from services.operations.vendor_tracker_service import CACHE_TTL, get_vendor_coverage_tracker

    try:
        tracker = get_vendor_coverage_tracker(force=force_refresh)
        rows: list[dict[str, Any]] = []
        seen: set[str] = set()
        for raw in tracker.get("rows") or []:
            vendor = str(raw.get("vendor") or "").strip()
            key = _normal(vendor)
            if not vendor or key in seen:
                continue
            seen.add(key)
            rows.append({
                **raw,
                "vendor": vendor,
                "active_products": int(raw.get("active_products") or 0),
                "available_inventory": int(raw.get("available_inventory") or 0),
                "last_inventory_update": raw.get("last_large_inventory_movement") or None,
                "days_since_last_inventory_update": raw.get("days_since_movement"),
                "days_since_last_listing_update": raw.get("days_since_listing_update"),
                "tracker_notes": raw.get("notes") or None,
            })
        if not rows:
            raise ValueError("Vendor reference returned no rows")
        source = dict(tracker.get("source") or {})
        status = {
            "status": "connected",
            "last_synced_at": source.get("synced_at"),
            "vendors": len(rows),
            "tab": source.get("tab") or settings.VENDOR_COVERAGE_TRACKER_SHEET_TAB,
            "gid": source.get("gid", settings.VENDOR_COVERAGE_TRACKER_SHEET_GID),
            "url": source.get("url"),
            "read_only": True,
            "error": None,
        }
        result = {"rows": rows, "source": source, "status": status}
        _VENDOR_REFERENCE_CACHE = result
        _VENDOR_REFERENCE_EXPIRES_AT = now + int(source.get("cache_ttl_seconds") or CACHE_TTL)
        _VENDOR_REFERENCE_STATUS = status
        return result
    except Exception as exc:
        _VENDOR_REFERENCE_CACHE = {}
        _VENDOR_REFERENCE_EXPIRES_AT = 0.0
        _VENDOR_REFERENCE_STATUS = {
            "status": "error",
            "last_synced_at": None,
            "vendors": 0,
            "tab": settings.VENDOR_COVERAGE_TRACKER_SHEET_TAB,
            "gid": settings.VENDOR_COVERAGE_TRACKER_SHEET_GID,
            "read_only": True,
            "error": str(exc)[:1000],
        }
        raise RuntimeError(f"Vendor reference Google Sheet could not be loaded: {exc}") from exc


def sync_vendor_reference() -> dict[str, Any]:
    """Refresh the in-memory Sheet1 reference without persisting sheet rows."""
    reference = _vendor_reference(force_refresh=True)
    return {"managed_vendors": len(reference["rows"]), "source": reference["source"]}


def _download_attachment(url: str) -> bytes:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError("Freshdesk attachment URL must use HTTPS")
    from services import freshdesk_service as fd

    configured_host = urlparse(fd._base_url()).hostname
    auth = fd._auth() if parsed.hostname == configured_host else None
    with requests.get(url, auth=auth, stream=True, timeout=60) as response:
        response.raise_for_status()
        data = bytearray()
        for chunk in response.iter_content(64 * 1024):
            data.extend(chunk)
            if len(data) > MAX_ATTACHMENT_BYTES:
                raise ValueError("Attachment exceeds the 25 MB limit")
    return bytes(data)


def _freshdesk_ticket(fd: Any, ticket_id: int) -> dict[str, Any]:
    return fd._get(f"/api/v2/tickets/{ticket_id}", {"include": "requester"})


def _freshdesk_ticket_attachments(fd: Any, ticket_id: int) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    ticket = _freshdesk_ticket(fd, ticket_id)
    conversations = (
        list(fd._paginate(f"/api/v2/tickets/{ticket_id}/conversations"))
        if callable(getattr(fd, "_paginate", None))
        else fd._get(f"/api/v2/tickets/{ticket_id}/conversations", {"per_page": 50}) or []
    )
    requester = ticket.get("requester") or {}
    ticket_recipients = _json_list(ticket.get("to_emails"))
    attachments = [
        {
            **attachment,
            "__received_at": ticket.get("created_at"),
            "__sender_email": requester.get("email") or ticket.get("email") or "",
            "__recipient_emails": ticket_recipients,
        }
        for attachment in ticket.get("attachments") or []
    ]
    for conversation in conversations if isinstance(conversations, list) else []:
        if conversation.get("incoming") is False:
            continue
        attachments.extend(
            {
                **attachment,
                "__received_at": conversation.get("created_at") or ticket.get("updated_at") or ticket.get("created_at"),
                "__sender_email": conversation.get("from_email") or conversation.get("user_email") or "",
                "__recipient_emails": _json_list(conversation.get("to_emails")),
            }
            for attachment in conversation.get("attachments") or []
        )
    return ticket, attachments


def _freshdesk_timestamp(value: Any) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
        return parsed.replace(tzinfo=parsed.tzinfo or timezone.utc).astimezone(timezone.utc)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def _locate_latest_freshdesk_attachment(
    fd: Any,
    *,
    sender_emails: Iterable[str],
    allowed_inboxes: set[str],
    email_configs: dict[int, str],
    newer_than: str | None,
    local_ticket_summaries: Iterable[dict[str, Any]] | None = None,
    diagnostics: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """Find the newest supported inbound attachment for exact requester emails."""
    verified = {
        str(value).strip().casefold() for value in sender_emails
        if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", str(value).strip())
    }
    if not verified:
        return None
    lookup = diagnostics if diagnostics is not None else {}
    lookup.update({
        "tickets_seen": 0,
        "attachments_seen": 0,
        "supported_attachments": 0,
        "sender_matched_attachments": 0,
        "inbox_matched_attachments": 0,
        "rejected_emails": [],
    })
    cutoff = _freshdesk_timestamp(newer_than)
    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    updated_since = cutoff - timedelta(seconds=1) if cutoff > epoch else epoch
    params = {"order_by": "updated_at", "order_type": "desc"}
    if updated_since > epoch:
        params["updated_since"] = updated_since.strftime("%Y-%m-%dT%H:%M:%SZ")
    best: tuple[datetime, int, str, dict[str, Any], dict[str, Any]] | None = None
    seen_tickets: set[int] = set()
    summary_streams: list[tuple[str | None, Iterable[dict[str, Any]]]] = [(None, local_ticket_summaries or [])]
    summary_streams.extend(
        (email, fd._paginate("/api/v2/tickets", {**params, "email": email})) for email in sorted(verified)
    )
    for lookup_email, summaries in summary_streams:
        try:
            for summary in summaries:
                try:
                    ticket_id = int(summary.get("id"))
                except (TypeError, ValueError):
                    continue
                summary_time = _freshdesk_timestamp(summary.get("updated_at"))
                if best and summary_time != datetime.min.replace(tzinfo=timezone.utc) and summary_time < best[0]:
                    break
                if ticket_id in seen_tickets:
                    continue
                seen_tickets.add(ticket_id)
                ticket, attachments = _freshdesk_ticket_attachments(fd, ticket_id)
                lookup["tickets_seen"] += 1
                lookup["attachments_seen"] += len(attachments)
                for attachment in attachments:
                    attachment_id = str(attachment.get("id") or "").strip()
                    name = str(attachment.get("name") or "")
                    sender = str(attachment.get("__sender_email") or "").strip().casefold()
                    if not attachment_id or Path(name).suffix.casefold() not in STORED_EXTENSIONS:
                        continue
                    lookup["supported_attachments"] += 1
                    if sender not in verified:
                        continue
                    lookup["sender_matched_attachments"] += 1
                    if not _recipient_evidence(ticket, attachment, email_configs).intersection(allowed_inboxes):
                        continue
                    lookup["inbox_matched_attachments"] += 1
                    received = _freshdesk_timestamp(
                        attachment.get("__received_at") or ticket.get("updated_at") or ticket.get("created_at")
                    )
                    candidate = (received, ticket_id, attachment_id, ticket, attachment)
                    if best is None or candidate[:3] > best[:3]:
                        best = candidate
        except ValueError as exc:
            if lookup_email and str(exc).startswith("Freshdesk validation failed: email "):
                lookup["rejected_emails"].append(lookup_email)
                continue
            raise
    return (best[3], best[4]) if best else None


def _download_freshdesk_attachment(
    fd: Any, ticket_id: int, attachment_id: str, name: str, url: str,
) -> tuple[bytes, str]:
    try:
        return _download_attachment(url), url
    except requests.HTTPError as exc:
        if exc.response is None or exc.response.status_code not in {400, 403}:
            raise
    _, refreshed = _freshdesk_ticket_attachments(fd, ticket_id)
    match = next((item for item in refreshed if str(item.get("id") or "") == attachment_id), None)
    match = match or next((item for item in refreshed if _safe_filename(str(item.get("name") or "")) == name), None)
    refreshed_url = str((match or {}).get("attachment_url") or (match or {}).get("url") or "")
    if not refreshed_url:
        raise ValueError("Freshdesk did not return a refreshed attachment URL")
    return _download_attachment(refreshed_url), refreshed_url


def _exclude_work_batches(conn: sqlite3.Connection, batch_ids: list[int]) -> dict[str, int]:
    change_ids: list[int] = []
    queue_ids: list[int] = []
    if batch_ids:
        batch_placeholders = ",".join("?" for _ in batch_ids)
        changes = conn.execute(
            f"SELECT id,queue_item_id FROM vendor_expected_changes WHERE batch_id IN ({batch_placeholders})",
            batch_ids,
        ).fetchall()
        change_ids = [int(row["id"]) for row in changes]
        queue_ids = sorted({int(row["queue_item_id"]) for row in changes if row["queue_item_id"]})
        conn.execute(
            f"UPDATE vendor_work_batches SET excluded=1,status='excluded',updated_at=datetime('now') WHERE id IN ({batch_placeholders})",
            batch_ids,
        )
        conn.execute(
            f"""
            UPDATE vendor_expected_changes
               SET approval_status='excluded',verification_status='excluded',updated_at=datetime('now')
             WHERE batch_id IN ({batch_placeholders})
            """,
            batch_ids,
        )
    queue_items = 0
    if queue_ids and conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='viktor_listing_queue_items'"
    ).fetchone():
        queue_placeholders = ",".join("?" for _ in queue_ids)
        queue_items = conn.execute(
            f"UPDATE viktor_listing_queue_items SET active=0,updated_at=datetime('now') WHERE id IN ({queue_placeholders}) AND active=1",
            queue_ids,
        ).rowcount
    return {
        "batches": len(batch_ids), "changes": len(change_ids),
        "queue_items": int(queue_items or 0),
    }


def _exclude_source_files(
    conn: sqlite3.Connection, file_ids: list[int], *, parse_status: str, reason: str,
) -> dict[str, int]:
    """Quarantine file-derived work without deleting the audit copy on disk."""
    if not file_ids:
        return {"files": 0, "batches": 0, "changes": 0, "queue_items": 0}
    placeholders = ",".join("?" for _ in file_ids)
    batch_ids = [int(row[0]) for row in conn.execute(
        f"SELECT id FROM vendor_work_batches WHERE source_file_id IN ({placeholders})",
        file_ids,
    ).fetchall()]
    work = _exclude_work_batches(conn, batch_ids)
    conn.execute(
        f"""
        UPDATE vendor_source_files
           SET parse_status=?,parse_error=?,updated_at=datetime('now')
         WHERE id IN ({placeholders})
        """,
        (parse_status, reason, *file_ids),
    )
    return {
        "files": len(file_ids), **work,
    }


def _prior_vendor_sources(conn: sqlite3.Connection, current: sqlite3.Row) -> list[dict[str, Any]]:
    """Find older vendor feeds without treating sibling attachments as replacements."""
    ticket_id = current["ticket_id"]
    return [dict(row) for row in conn.execute(
        """
        SELECT * FROM vendor_source_files
         WHERE LOWER(vendor_name)=LOWER(?) AND id<>? AND source_type='freshdesk'
           AND parse_status NOT IN ('ignored','superseded','staging')
           AND (? IS NULL OR ticket_id IS NULL OR ticket_id<>?)
        """,
        (current["vendor_name"], current["id"], ticket_id, ticket_id),
    ).fetchall()]


def quarantine_legacy_and_stale_source_files() -> dict[str, Any]:
    """Keep all attachments from the newest Freshdesk ticket for each vendor."""
    ensure_vendor_coverage_schema()
    reference_names = {
        str(row["vendor"]).casefold(): str(row["vendor"])
        for row in _vendor_reference()["rows"]
    }
    with get_db(write=True) as conn:
        setting_rows = [dict(row) for row in conn.execute(
            "SELECT canonical_name,aliases_json FROM vendor_settings"
        ).fetchall()]
        canonical_names: dict[str, str] = {
            _normal(canonical): canonical for canonical in reference_names.values()
        }
        for setting in setting_rows:
            canonical = reference_names.get(str(setting["canonical_name"]).casefold())
            if not canonical:
                continue
            for name in (canonical, *_json_list(setting.get("aliases_json"))):
                if _normal(name):
                    canonical_names[_normal(name)] = canonical

        rows = [dict(row) for row in conn.execute(
            """
            SELECT id,source_key,source_type,ticket_id,vendor_name,original_name,stored_path,
                   sha256,received_at,created_at,parse_status
              FROM vendor_source_files
             WHERE parse_status NOT IN ('ignored','superseded','staging')
            """
        ).fetchall()]
        legacy_ids = [
            int(row["id"]) for row in rows
            if row.get("source_type") != "freshdesk"
            or not str(row.get("stored_path") or "").strip()
            or len(str(row.get("sha256") or "")) != 64
        ]
        legacy = _exclude_source_files(
            conn, legacy_ids, parse_status="ignored",
            reason="Ignored legacy record: no current stored Freshdesk attachment digest",
        )
        orphaned = _exclude_work_batches(
            conn,
            [int(row[0]) for row in conn.execute(
                "SELECT id FROM vendor_work_batches WHERE source_file_id IS NULL AND excluded=0"
            ).fetchall()],
        )

        groups: dict[str, list[dict[str, Any]]] = {}
        for row in rows:
            if int(row["id"]) in legacy_ids:
                continue
            raw_vendor = str(row.get("vendor_name") or UNKNOWN_VENDOR).strip() or UNKNOWN_VENDOR
            canonical = canonical_names.get(_normal(raw_vendor), raw_vendor)
            if canonical != raw_vendor:
                conn.execute(
                    "UPDATE vendor_source_files SET vendor_name=?,updated_at=datetime('now') WHERE id=?",
                    (canonical, row["id"]),
                )
                conn.execute(
                    "UPDATE vendor_work_batches SET vendor_name=?,updated_at=datetime('now') WHERE source_file_id=?",
                    (canonical, row["id"]),
                )
                if conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='viktor_listing_queue_items'"
                ).fetchone():
                    conn.execute(
                        """
                        UPDATE viktor_listing_queue_items SET vendor=?,updated_at=datetime('now')
                         WHERE id IN (
                            SELECT change.queue_item_id FROM vendor_expected_changes change
                            JOIN vendor_work_batches batch ON batch.id=change.batch_id
                            WHERE batch.source_file_id=? AND change.queue_item_id IS NOT NULL
                         )
                        """,
                        (canonical, row["id"]),
                    )
                row["vendor_name"] = canonical
            if canonical == UNKNOWN_VENDOR:
                vendor_key = f"unknown-ticket:{row.get('ticket_id') or row['id']}"
            else:
                vendor_key = _normal(canonical)
            groups.setdefault(vendor_key, []).append(row)

        stale_ids: list[int] = []
        for feed_rows in groups.values():
            usable_rows = [row for row in feed_rows if row.get("parse_status") in {"parsed", "stored_review"}]
            if len(usable_rows) < 2:
                continue
            newest = max(
                usable_rows,
                key=lambda row: (str(row.get("received_at") or row.get("created_at") or ""), int(row["id"])),
            )
            newest_ticket = newest.get("ticket_id")
            stale_ids.extend(
                int(row["id"]) for row in usable_rows
                if int(row["id"]) != int(newest["id"])
                and (newest_ticket is None or row.get("ticket_id") != newest_ticket)
            )
        stale = _exclude_source_files(
            conn, sorted(stale_ids), parse_status="superseded",
            reason="Superseded by a newer Freshdesk attachment for this vendor source feed",
        )
    return {"legacy": legacy, "orphaned_batches": orphaned, "superseded": stale}


def _split_sheet_cell(value: Any) -> list[str]:
    return [item.strip() for item in re.split(r"[;\n]+", str(value or "")) if item.strip()]


def _sheet_email_addresses(value: Any) -> set[str]:
    addresses: set[str] = set()
    for item in _split_sheet_cell(value):
        addresses.update(
            address.strip().casefold()
            for _, address in getaddresses([item])
            if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", address.strip())
        )
    return addresses


def _vendor_email_directory(*, force_refresh: bool = False) -> dict[str, Any]:
    """Load approved vendor identities from the configured Google Sheet."""
    global _VENDOR_EMAIL_DIRECTORY_STATUS, _VENDOR_EMAIL_IDENTITIES

    spreadsheet_id = str(settings.VENDOR_COVERAGE_EMAILS_SHEET_ID or "").strip()
    configured_tab = str(settings.VENDOR_COVERAGE_EMAILS_SHEET_TAB or "").strip()
    gid = int(settings.VENDOR_COVERAGE_EMAILS_SHEET_GID)
    if not spreadsheet_id or not configured_tab:
        error = "Vendor email Google Sheet is not configured"
        _VENDOR_EMAIL_DIRECTORY_STATUS = {"status": "not_configured", "error": error}
        raise RuntimeError(error)

    try:
        from services.sheets import get_sheet_title_by_gid, read_sheet, read_sheet_cached

        # GID is stable across tab renames; the configured title is also kept as
        # an outage-safe fallback because value reads have a persistent stale cache.
        resolved_tab = get_sheet_title_by_gid(spreadsheet_id, gid)
        tab = str(resolved_tab or configured_tab).strip()
        escaped_tab = tab.replace("'", "''")
        sheet_range = f"'{escaped_tab}'!A:I"
        values = (
            read_sheet(spreadsheet_id, sheet_range)
            if force_refresh
            else read_sheet_cached(
                spreadsheet_id,
                sheet_range,
                ttl=int(settings.VENDOR_COVERAGE_EMAILS_CACHE_TTL),
            )
        )
        if not values:
            raise ValueError("Vendor email Sheet is empty")

        headers = {
            re.sub(r"\s+", " ", str(value or "").strip()).casefold(): index
            for index, value in enumerate(values[0])
            if str(value or "").strip()
        }
        required = {
            "normalized vendor",
            "approved sender domains",
            "known sender addresses",
            "tdo shopify vendor aliases",
            "mapping status",
        }
        missing = sorted(required - set(headers))
        if missing:
            raise ValueError(f"Vendor email Sheet is missing columns: {', '.join(missing)}")

        managed: dict[str, set[str]] = {}
        for reference in _vendor_reference()["rows"]:
            canonical = str(reference["vendor"]).strip()
            if canonical:
                managed.setdefault(_normal(canonical), set()).add(canonical)

        emails_by_vendor: dict[str, set[str]] = {}
        domains_by_vendor: dict[str, set[str]] = {}
        identities_by_vendor: dict[str, set[str]] = {}
        approved_rows = 0
        unmapped_rows = 0
        invalid_email_rows = 0
        unmapped_vendors: set[str] = set()
        vendors_without_email: set[str] = set()
        seen_sheet_vendors: set[str] = set()
        duplicate_rows = 0

        def cell(row: list[Any], name: str) -> Any:
            index = headers[name]
            return row[index] if index < len(row) else ""

        for row in values[1:]:
            if str(cell(row, "mapping status") or "").strip().casefold() != "approved":
                continue
            approved_rows += 1
            sheet_vendor = str(cell(row, "normalized vendor") or "").strip()
            sheet_key = _normal(sheet_vendor)
            if sheet_key in seen_sheet_vendors:
                duplicate_rows += 1
            elif sheet_key:
                seen_sheet_vendors.add(sheet_key)

            aliases = _split_sheet_cell(cell(row, "tdo shopify vendor aliases"))
            canonical_vendors: set[str] = set()
            for identity in (sheet_vendor, *aliases):
                canonical_vendors.update(managed.get(_normal(identity), set()))
            if not canonical_vendors:
                unmapped_rows += 1
                if sheet_vendor:
                    unmapped_vendors.add(sheet_vendor)
                continue

            emails = _sheet_email_addresses(cell(row, "known sender addresses"))
            if not emails:
                invalid_email_rows += 1
                if sheet_vendor:
                    vendors_without_email.add(sheet_vendor)
                continue
            domains = {
                item.casefold().lstrip("@")
                for item in _split_sheet_cell(cell(row, "approved sender domains"))
                if re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z]{2,}", item.casefold().lstrip("@"))
            }
            for canonical in canonical_vendors:
                key = canonical.casefold()
                emails_by_vendor.setdefault(key, set()).update(emails)
                domains_by_vendor.setdefault(key, set()).update(domains)
                identities_by_vendor.setdefault(key, set()).update(
                    name for name in (sheet_vendor, *aliases)
                    if managed.get(_normal(name), set()) == {canonical}
                )
                identities_by_vendor[key].add(canonical)

        if approved_rows and not emails_by_vendor:
            raise ValueError("Vendor email Sheet has no approved rows mapped to active vendors")

        status = {
            "status": "connected",
            "spreadsheet_id": spreadsheet_id,
            "gid": gid,
            "tab": tab,
            "approved_rows": approved_rows,
            "mapped_vendors": len(emails_by_vendor),
            "unmapped_rows": unmapped_rows,
            "unmapped_vendors": sorted(unmapped_vendors, key=str.casefold),
            "invalid_email_rows": invalid_email_rows,
            "vendors_without_email": sorted(vendors_without_email, key=str.casefold),
            "duplicate_rows": duplicate_rows,
            "last_loaded_at": _now(),
            "error": None,
        }
        _VENDOR_EMAIL_DIRECTORY_STATUS = status
        _VENDOR_EMAIL_IDENTITIES = identities_by_vendor
        return {
            "emails": emails_by_vendor,
            "domains": domains_by_vendor,
            "identities": identities_by_vendor,
            "status": status,
        }
    except Exception as exc:
        _VENDOR_EMAIL_IDENTITIES = {}
        _VENDOR_EMAIL_DIRECTORY_STATUS = {
            "status": "error",
            "spreadsheet_id": spreadsheet_id,
            "gid": gid,
            "tab": configured_tab,
            "error": str(exc)[:1000],
        }
        raise RuntimeError(f"Vendor email Google Sheet could not be loaded: {exc}") from exc


def _approved_vendor_emails() -> dict[str, set[str]]:
    return _vendor_email_directory()["emails"]


def _source_lookup_rows(limit: int | None, *, email_state: str = "any") -> list[dict[str, Any]]:
    """Return the live Sheet1/Email Directory intersection for Freshdesk lookup."""
    references = _vendor_reference()["rows"]
    emails_by_vendor = _approved_vendor_emails()
    with get_db() as conn:
        settings_by_vendor = {
            str(row["canonical_name"]).casefold(): dict(row)
            for row in conn.execute("SELECT * FROM vendor_settings").fetchall()
        }
        file_state = {
            str(row["vendor_key"]): dict(row)
            for row in conn.execute(
            """
            SELECT LOWER(vendor_name) AS vendor_key,
                   MAX(CASE WHEN stored_path IS NOT NULL AND parse_status IN ('parsed','stored_review') THEN 1 ELSE 0 END) AS has_usable_data,
                   MAX(CASE WHEN parse_status NOT IN ('ignored','superseded','staging')
                            THEN COALESCE(received_at,created_at) END) AS latest_received_at
              FROM vendor_source_files
             WHERE source_type='freshdesk'
             GROUP BY LOWER(vendor_name)
            """
            ).fetchall()
        }
        lookup_state = {
            str(row["vendor_key"]): row["last_lookup_at"]
            for row in conn.execute(
                """
                SELECT LOWER(vendor_name) AS vendor_key,MAX(created_at) AS last_lookup_at
                  FROM vendor_coverage_events
                 WHERE event_type='source_lookup'
                 GROUP BY LOWER(vendor_name)
                """
            ).fetchall()
        }
    rows = []
    for reference in references:
        vendor = str(reference["vendor"])
        key = vendor.casefold()
        row = {
            "canonical_name": vendor,
            "last_inventory_update": (
                reference.get("last_inventory_update") or reference.get("last_large_inventory_movement")
            ),
            "aliases_json": "[]",
            "sender_domains_json": "[]",
            "expected_frequency_days": None,
            "inventory_mode": "unknown",
            "shopify_store": "tdo",
            "inventory_location_id": None,
            "parser_mapping_json": None,
            "version": 0,
            **settings_by_vendor.get(key, {}),
            **file_state.get(key, {"has_usable_data": 0, "latest_received_at": None}),
            "last_lookup_at": lookup_state.get(key),
        }
        identity_names = {
            vendor,
            *_json_list(row.get("aliases_json")),
            *_VENDOR_EMAIL_IDENTITIES.get(key, set()),
        }
        row["identity_names"] = sorted(identity_names, key=str.casefold)
        approved = sorted(emails_by_vendor.get(key, set()))
        row["sender_emails_json"] = json.dumps(approved)
        rows.append(row)
    rows.sort(key=lambda row: (str(row.get("last_lookup_at") or ""), str(row["canonical_name"]).casefold()))
    if email_state == "present":
        rows = [row for row in rows if _json_list(row.get("sender_emails_json"))]
    elif email_state == "missing":
        rows = [row for row in rows if not _json_list(row.get("sender_emails_json"))]
    if limit is None:
        return rows
    missing = [row for row in rows if not row["has_usable_data"]]
    existing = [row for row in rows if row["has_usable_data"]]
    missing_count = min(len(missing), (limit + 1) // 2)
    existing_count = min(len(existing), limit - missing_count)
    missing_count = min(len(missing), limit - existing_count)
    existing_count = min(len(existing), limit - missing_count)
    return missing[:missing_count] + existing[:existing_count]


def _record_source_lookup(vendor: str, status: str, **metadata: Any) -> None:
    clean = {key: value for key, value in metadata.items() if value not in (None, "", [], {})}
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO vendor_coverage_events(
                vendor_name,event_type,message,actor_name,metadata_json
            ) VALUES (?,'source_lookup',?,'Viktor',?)
            """,
            (vendor, status, json.dumps({"status": status, **clean}, default=str)),
        )


def _raw_email_values(value: Any) -> set[str]:
    values = value if isinstance(value, list) else _json_list(value)
    if isinstance(value, str) and "@" in value and not values:
        values = [value]
    return {
        address.strip().casefold()
        for _, address in getaddresses([str(item) for item in values])
        if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", address.strip())
    }


def _recipient_evidence(
    ticket: dict[str, Any], attachment: dict[str, Any], email_configs: dict[int, str],
) -> set[str]:
    recipients = _raw_email_values(ticket.get("to_emails"))
    recipients.update(_raw_email_values(ticket.get("recipient_emails_json")))
    recipients.update(_raw_email_values(ticket.get("support_email")))
    recipients.update(_raw_email_values(attachment.get("__recipient_emails")))
    config_id = ticket.get("email_config_id")
    if config_id in email_configs:
        recipients.add(str(email_configs[config_id]).strip().casefold())
    return {value for value in recipients if value}


def _store_viktor_freshdesk_source(
    vendor_name: str,
    manifest: dict[str, Any],
    payload: bytes,
    result: dict[str, Any],
    *,
    parse_files: bool,
    attachment_count: int,
) -> int:
    name = _safe_filename(str(manifest.get("filename") or "attachment"))
    suffix = Path(name).suffix.casefold()
    if suffix not in PARSABLE_EXTENSIONS:
        raise ValueError("Accepted formats are CSV, XLS, XLSX, PDF, and verified conversation JSON")
    if len(payload) > MAX_ATTACHMENT_BYTES:
        raise ValueError("Freshdesk source exceeds the 25 MB limit")
    source_kind = str(manifest.get("source_kind") or "attachment")
    if source_kind not in {"attachment", "conversation"}:
        raise ValueError("Viktor returned an unsupported Freshdesk source kind")
    if source_kind == "conversation":
        try:
            conversation = json.loads(payload.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("Viktor returned invalid Freshdesk conversation JSON") from exc
        if (
            not isinstance(conversation, dict)
            or conversation.get("schema_version") != 1
            or conversation.get("source_kind") != "freshdesk_conversation"
            or int(conversation.get("ticket_id") or 0) != int(manifest["ticket_id"])
            or str(conversation.get("vendor") or "").casefold() != vendor_name.casefold()
            or not isinstance(conversation.get("messages"), list)
        ):
            raise ValueError("Viktor returned a Freshdesk conversation that does not match this vendor")
    digest = hashlib.sha256(payload).hexdigest()
    ticket_id = int(manifest["ticket_id"])
    attachment_id = str(manifest["attachment_id"])
    with get_db() as conn:
        latest = conn.execute(
            """
            SELECT * FROM vendor_source_files
             WHERE vendor_name=? COLLATE NOCASE
               AND source_type='freshdesk'
               AND stored_path IS NOT NULL
               AND parse_status NOT IN ('ignored','superseded')
             ORDER BY COALESCE(received_at,created_at) DESC,id DESC LIMIT 1
            """,
            (vendor_name,),
        ).fetchone()
        duplicate = conn.execute(
            "SELECT * FROM vendor_source_files WHERE ticket_id=? AND attachment_id=? AND sha256=? ORDER BY id DESC LIMIT 1",
            (ticket_id, attachment_id, digest),
        ).fetchone()
    reuse_newer = bool(
        latest
        and int(latest["ticket_id"] or 0) != ticket_id
        and _freshdesk_timestamp(latest["received_at"] or latest["created_at"])
        > _freshdesk_timestamp(manifest.get("received_at"))
    )
    if reuse_newer:
        duplicate = latest
    metadata = {
        "viktor_workspace_path": manifest.get("workspace_path"),
        "viktor_stage": "freshdesk",
        "accepted_formats": sorted(PARSABLE_EXTENSIONS),
        "source_kind": source_kind,
        "conversation_message_count": int(manifest.get("conversation_message_count") or 0),
        "conversation_preview": str(manifest.get("conversation_preview") or "")[:300],
        "inventory_related": bool(manifest.get("inventory_related")),
        "return_related": bool(manifest.get("return_related")),
    }
    if duplicate:
        duplicate_vendor = str(duplicate["vendor_name"] or "")
        if duplicate_vendor.casefold() != vendor_name.casefold():
            raise ValueError(
                f"Freshdesk attachment already belongs to {duplicate_vendor}; "
                "the shared sender does not provide a unique vendor attachment"
            )
        file_id = int(duplicate["id"])
        if reuse_newer:
            ticket_id = int(duplicate["ticket_id"] or ticket_id)
            attachment_id = str(duplicate["attachment_id"] or attachment_id)
            name = str(duplicate["original_name"] or name)
        else:
            current_metadata = json.loads(duplicate["parser_metadata_json"] or "{}")
            current_metadata.update(metadata)
            with get_db(write=True) as conn:
                conn.execute(
                    "UPDATE vendor_source_files SET vendor_name=?,sender_email=?,parser_metadata_json=?,updated_at=datetime('now') WHERE id=?",
                    (vendor_name, manifest.get("sender_email"), json.dumps(current_metadata), file_id),
                )
        result["duplicates"] += 1
    else:
        target_dir = Path(settings.UPLOADS_DIR) / "vendor-coverage" / str(ticket_id)
        target_dir.mkdir(parents=True, exist_ok=True)
        target = target_dir / f"{_safe_filename(attachment_id)}_{name}"
        target.write_bytes(payload)
        relative = target.relative_to(Path(settings.UPLOADS_DIR)).as_posix()
        with get_db(write=True) as conn:
            cursor = conn.execute(
                """
                INSERT INTO vendor_source_files(
                    source_key,ticket_id,attachment_id,vendor_name,sender_email,subject,original_name,
                    content_type,byte_size,stored_path,sha256,revision,received_at,
                    freshdesk_status,parse_status,classification,parser_method,parser_metadata_json
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,'viktor','staging','unknown','viktor',?)
                """,
                (
                    f"freshdesk:{ticket_id}:{attachment_id}:{digest}", ticket_id, attachment_id,
                    vendor_name, manifest.get("sender_email"), manifest.get("subject"), name,
                    manifest.get("content_type"), len(payload), relative, digest,
                    manifest.get("received_at"), json.dumps(metadata),
                ),
            )
            file_id = int(cursor.lastrowid)
        result["new_file_ids"].append(file_id)
    result["sources"] += 1
    result["conversations" if source_kind == "conversation" else "attachments"] += 1
    result["downloaded"] += 1
    result["file_ids"].append(file_id)
    with get_db(write=True) as conn:
        conn.execute(
            """
            INSERT INTO vendor_coverage_ticket_scans(ticket_id,ticket_updated_at,attachment_count,error)
            VALUES (?, ?, ?, NULL) ON CONFLICT(ticket_id) DO UPDATE SET
                attachment_count=excluded.attachment_count,error=NULL,scanned_at=datetime('now')
            """,
            (
                ticket_id,
                duplicate["received_at"] if reuse_newer else manifest.get("received_at"),
                0 if source_kind == "conversation" else attachment_count,
            ),
        )
    _record_source_lookup(
        vendor_name, "downloaded_conversation" if source_kind == "conversation" else "downloaded",
        ticket_id=ticket_id, attachment_id=attachment_id,
        filename=name, source="viktor",
        inventory_relevant=bool(manifest.get("inventory_related")),
        reused_newer=reuse_newer,
    )
    if parse_files:
        parsed = _parse_file(file_id)
        if not parsed.get("review_only"):
            _verify_staged_file(file_id)
            _commit_verified_file(file_id)
        result["parsed"] += 1
    return ticket_id


def sync_freshdesk_attachments(
    limit: int | None = None,
    *,
    vendor: str | None = None,
    parse_files: bool = True,
    progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Run the Freshdesk attachment lookup inside Viktor using approved Sheet identities."""
    ensure_vendor_coverage_schema()
    base: dict[str, Any] = {
        "vendors_checked": 0, "tickets": 0, "sources": 0, "attachments": 0, "conversations": 0, "downloaded": 0,
        "duplicates": 0, "failed": 0, "parsed": 0, "ignored": 0,
        "not_found": 0, "needs_mapping": 0, "identities_learned": 0,
        "file_ids": [], "new_file_ids": [], "errors": [],
    }
    if not settings.VIKTOR_API_KEY:
        return {"configured": False, "reason": "viktor_not_configured", **base}
    if not settings.VENDOR_COVERAGE_INBOXES:
        return {"configured": False, "reason": "vendor_coverage_inboxes_not_configured", **base}

    lookup_limit = None if vendor else limit
    try:
        rows = _source_lookup_rows(lookup_limit, email_state="present")
    except RuntimeError as exc:
        return {
            "configured": False,
            "reason": "vendor_email_sheet_unavailable",
            "errors": [str(exc)],
            **{key: value for key, value in base.items() if key != "errors"},
        }
    if vendor:
        rows = [row for row in rows if str(row["canonical_name"]).casefold() == vendor.casefold()]
    result = {"configured": True, **base}
    result["vendors_total"] = len(rows)
    if vendor and not rows:
        result.update(
            failure_code="missing_vendor_email",
            failure_reason="No approved email for this vendor exists in the Vendor Directory Sheet.",
        )
        result["errors"].append(result["failure_reason"])
        return result

    from services.viktor.vendor_coverage_stages import freshdesk_attachment

    email_owners: dict[str, set[str]] = {}
    for row in rows:
        for email in _json_list(row.get("sender_emails_json")):
            email_owners.setdefault(email.casefold(), set()).add(str(row["canonical_name"]).casefold())
    shared_emails = {email for email, owners in email_owners.items() if len(owners) > 1}

    for setting in rows:
        if cancel_check:
            cancel_check()
        vendor_name = str(setting["canonical_name"])
        result["current_vendor"] = vendor_name
        if progress:
            progress(dict(result))
        sender_emails = sorted(set(_json_list(setting.get("sender_emails_json"))))
        result["vendors_checked"] += 1
        try:
            workspace_key = f"{int(time.time())}-{time.time_ns()}-{_safe_filename(vendor_name)}"
            manifest, source_payloads = freshdesk_attachment(
                {
                    "workspace_key": workspace_key,
                    "vendor": vendor_name,
                    "emails": sender_emails,
                    "shared_emails": sorted(shared_emails.intersection(sender_emails)),
                    "vendor_names": setting.get("identity_names") or [vendor_name],
                    "inboxes": list(settings.VENDOR_COVERAGE_INBOXES),
                    "lookback_days": settings.VENDOR_COVERAGE_FRESHDESK_LOOKBACK_DAYS,
                    "ticket_limit": settings.VENDOR_COVERAGE_FRESHDESK_TICKET_LIMIT,
                },
                idempotency_key=f"vendor-coverage-freshdesk-{workspace_key}",
            )
            if isinstance(source_payloads, (bytes, bytearray)):
                source_payloads = [(manifest, bytes(source_payloads))]
            if manifest.get("status") != "success" or not source_payloads:
                result["not_found"] += 1
                reason = str(manifest.get("failure_reason") or "Viktor found no usable Freshdesk source")
                result["errors"].append(f"{vendor_name}: {reason}")
                for key in (
                    "failure_code", "failure_reason", "tickets_seen", "attachments_seen",
                    "supported_attachments", "sender_matched_attachments", "inbox_matched_attachments",
                ):
                    if key in manifest:
                        result[key] = manifest[key]
                _record_source_lookup(
                    vendor_name, "not_found", failure_code=manifest.get("failure_code"), reason=reason,
                )
                continue
            ticket_ids = set()
            for source_manifest, payload in source_payloads:
                try:
                    ticket_ids.add(_store_viktor_freshdesk_source(
                        vendor_name,
                        source_manifest,
                        payload,
                        result,
                        parse_files=parse_files,
                        attachment_count=len(source_payloads),
                    ))
                except Exception as source_error:
                    result["failed"] += 1
                    result["errors"].append(f"{vendor_name}: {source_error}")
                    _record_source_lookup(vendor_name, "viktor_failed", error=str(source_error)[:1000])
            result["tickets"] += len(ticket_ids)
        except _PipelineCancelled:
            raise
        except Exception as exc:
            result["failed"] += 1
            result["errors"].append(f"{vendor_name}: {exc}")
            _record_source_lookup(vendor_name, "viktor_failed", error=str(exc)[:1000])
        finally:
            if progress:
                progress(dict(result))
            if cancel_check:
                cancel_check()
    return result


def _process_source_files(
    file_ids: Iterable[int],
    *,
    progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> dict[str, Any]:
    unique_file_ids = list(dict.fromkeys(int(value) for value in file_ids))
    result: dict[str, Any] = {
        "checked": 0, "parsed": 0, "reviewed": 0, "reused": 0,
        "failed": 0, "successful_file_ids": [], "reviewed_file_ids": [], "json_paths": [], "errors": [],
        "files_total": len(unique_file_ids),
    }
    for file_id in unique_file_ids:
        if cancel_check:
            cancel_check()
        result["current_file_id"] = file_id
        result["checked"] += 1
        with get_db() as conn:
            row = conn.execute(
                "SELECT id,vendor_name,original_name,parse_status FROM vendor_source_files WHERE id=?",
                (file_id,),
            ).fetchone()
        if not row:
            result["failed"] += 1
            result["errors"].append(f"Source file {file_id} no longer exists")
            if progress:
                progress(dict(result))
            if cancel_check:
                cancel_check()
            continue
        result["current_vendor"] = str(row["vendor_name"])
        if progress:
            progress(dict(result))
        if Path(str(row["original_name"])).suffix.casefold() not in PARSABLE_EXTENSIONS:
            result["failed"] += 1
            result["errors"].append(f"{row['original_name']}: accepted formats are CSV, XLS, XLSX, and PDF")
            if progress:
                progress(dict(result))
            if cancel_check:
                cancel_check()
            continue
        try:
            try:
                staged, staged_path, _ = _load_staged_json(file_id)
            except ValueError:
                staged = None
            with get_db() as conn:
                metadata_row = conn.execute(
                    "SELECT parser_metadata_json FROM vendor_source_files WHERE id=?", (file_id,),
                ).fetchone()
            metadata = json.loads(metadata_row[0] or "{}") if metadata_row else {}
            if staged and staged.get("status") in {"parsed", "review", "verified", "committed"} and metadata.get("viktor_workspace_json"):
                result["reused"] += 1
                parsed = {
                    "json_path": staged_path.relative_to(Path(settings.UPLOADS_DIR).resolve()).as_posix(),
                    "review_only": staged.get("status") == "review",
                }
            else:
                parsed = _parse_file(file_id)
                result["parsed"] += 1
            if parsed.get("review_only"):
                result["reviewed"] += 1
                result["reviewed_file_ids"].append(file_id)
            else:
                result["successful_file_ids"].append(file_id)
            result["json_paths"].append(parsed["json_path"])
        except _PipelineCancelled:
            raise
        except Exception as exc:
            result["failed"] += 1
            result["errors"].append(f"{row['original_name']}: {exc}")
        if progress:
            progress(dict(result))
        if cancel_check:
            cancel_check()
    return result


def _activate_source_file(
    file_id: int,
    actor: dict[str, Any] | None = None,
    *,
    conn: sqlite3.Connection | None = None,
) -> dict[str, int]:
    """Make a successfully processed file current, preserving superseded audit records."""
    if conn is None:
        with get_db(write=True) as write_conn:
            return _activate_source_file(file_id, actor, conn=write_conn)
    row = conn.execute(
        "SELECT id,ticket_id,vendor_name,original_name,parse_status FROM vendor_source_files WHERE id=?",
        (file_id,),
    ).fetchone()
    if not row or row["parse_status"] not in {"parsed", "stored_review"}:
        raise ValueError("Only a successfully processed source file can replace current vendor data")
    old_ids = [int(old["id"]) for old in _prior_vendor_sources(conn, row)]
    replaced = _exclude_source_files(
        conn, old_ids, parse_status="superseded",
        reason=f"Superseded by {row['original_name']} after successful pipeline processing",
    )
    _event(
        conn, vendor=str(row["vendor_name"]), batch_id=None, event_type="pipeline_source_activated",
        message=f"Activated {row['original_name']} and superseded {replaced['files']} prior source file(s)",
        actor=actor, metadata={"source_file_id": file_id, "replaced": replaced},
    )
    return replaced


def retry_source_file(file_id: int) -> dict[str, Any]:
    with get_db() as conn:
        row = conn.execute(
            f"SELECT * FROM vendor_source_files source WHERE source.id=? AND {_current_source_sql('source')}",
            (file_id,),
        ).fetchone()
    if not row:
        raise KeyError("Source file not found")
    if not row["stored_path"]:
        raise ValueError("This download is not stored yet; use Sync sources to retry Freshdesk")
    if Path(str(row["original_name"])).suffix.casefold() not in PARSABLE_EXTENSIONS:
        raise ValueError("Only CSV, XLS, XLSX, PDF, and verified conversation JSON can be parsed")
    parsed = _parse_file(file_id)
    verified = {} if parsed.get("review_only") else _verify_staged_file(file_id)
    committed = {} if parsed.get("review_only") else _commit_verified_file(file_id)
    with get_db() as conn:
        updated = conn.execute("SELECT * FROM vendor_source_files WHERE id=?", (file_id,)).fetchone()
    result = _file_out(updated)
    result["parse_result"] = parsed
    result["shopify_baseline"] = verified.get("verification") or {}
    result["commit_result"] = committed
    return result


def reparse_unknown_files(limit: int = 20) -> dict[str, int]:
    with get_db() as conn:
        ids = [int(row[0]) for row in conn.execute(
            """
            SELECT id FROM vendor_source_files
            WHERE stored_path IS NOT NULL
              AND (LOWER(original_name) LIKE '%.csv' OR LOWER(original_name) LIKE '%.xls' OR LOWER(original_name) LIKE '%.xlsx')
              AND parse_status NOT IN ('ignored','superseded','staging')
              AND (
                (classification='unknown' AND parse_status='parsed')
                OR (parse_status='error' AND COALESCE(parser_method,'viktor')<>'viktor_error')
                OR (
                  COALESCE(classification, '')<>'invoice_review'
                  AND (
                    LOWER(COALESCE(subject, '')) LIKE '%invoice%'
                    OR LOWER(original_name) LIKE '%invoice%'
                    OR LOWER(COALESCE(subject, '')) LIKE '%packing list%'
                    OR LOWER(original_name) LIKE '%packing list%'
                    OR LOWER(COALESCE(subject, '')) LIKE '%bill of lading%'
                    OR LOWER(original_name) LIKE '%bill of lading%'
                  )
                )
              )
            ORDER BY id LIMIT ?
            """,
            (limit,),
        ).fetchall()]
    parsed = failed = 0
    for file_id in ids:
        try:
            _parse_file(file_id)
            _verify_staged_file(file_id)
            _commit_verified_file(file_id)
            parsed += 1
        except Exception:
            failed += 1
    return {"checked": len(ids), "parsed": parsed, "failed": failed}


def _activity_state(conn: sqlite3.Connection, activity_id: int | None) -> str:
    if not activity_id:
        return "not_started"
    row = conn.execute("SELECT status FROM viktor_product_activity WHERE id=?", (activity_id,)).fetchone()
    return str(row[0]) if row else "not_started"
