"""
Klaviyo performance synchronization service.

Progressive sync strategy
--------------------------
* Tracks last sync state in ``klaviyo_sync_log`` table.
* On **first-ever sync**: fetches full ``lookback_days`` window (default 60 d).
* On **re-sync within INCREMENTAL_THRESHOLD_HOURS**: re-fetches only the last
  ``INCREMENTAL_DAYS`` days — catches same-day corrections and yesterday's
  finalised counts without hammering the full 60-day window each time.
* On **gap sync** (>= threshold but recent): fetches from last sync
  window_start to today, bridging any gap since the last run.
* Data **older than the sync window is never deleted** from the DB.
* Within the window: UPSERT handles inserts/updates; any local row the API no
  longer returns is deleted (Klaviyo-side removals / corrections).
"""
import requests
import logging
from datetime import datetime, timedelta, timezone
from config import settings
from database import get_db

# API revision used for Klaviyo REST endpoints
API_REVISION = "2026-04-15"

# Days to re-fetch on a very-recent re-sync (catches same-day edits)
INCREMENTAL_DAYS = 3
# Hours since last sync after which we move beyond the incremental window
INCREMENTAL_THRESHOLD_HOURS = 6


def _get_headers(api_key: str) -> dict:
    return {
        "Authorization": f"Klaviyo-API-Key {api_key}",
        "accept": "application/json",
        "revision": API_REVISION
    }


# ---------------------------------------------------------------------------
# Sync log helpers
# ---------------------------------------------------------------------------

def _ensure_sync_log_table(conn) -> None:
    """Create the klaviyo_sync_log table if it doesn't already exist."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS klaviyo_sync_log (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            synced_at        TEXT NOT NULL,
            window_start     TEXT NOT NULL,
            window_end       TEXT NOT NULL,
            lookback_days    INTEGER NOT NULL,
            daily_upserted   INTEGER DEFAULT 0,
            daily_deleted    INTEGER DEFAULT 0,
            msg_upserted     INTEGER DEFAULT 0,
            msg_deleted      INTEGER DEFAULT 0,
            status           TEXT DEFAULT 'ok'
        )
    """)


def _get_last_sync(conn) -> dict | None:
    """Return the most recent successful sync log row, or None."""
    _ensure_sync_log_table(conn)
    row = conn.execute(
        "SELECT * FROM klaviyo_sync_log WHERE status='ok' ORDER BY synced_at DESC LIMIT 1"
    ).fetchone()
    return dict(row) if row else None


# ---------------------------------------------------------------------------
# Metric ID resolution
# ---------------------------------------------------------------------------

def _resolve_metrics(api_key: str) -> dict:
    """Dynamically fetch and map Klaviyo metric names to their IDs."""
    metrics_to_find = {
        "revenue": "Placed Order",
        "delivered": "Received Email",
        "opened": "Opened Email",
        "clicked": "Clicked Email",
        "unsubscribed": "Unsubscribed from Email Marketing",
        "subscribed": "Subscribed to List",
        "unsubscribed_list": "Unsubscribed from List",
        "bounced": "Bounced Email",
        "spam": "Marked Email as Spam",
        "skipped": "Skipped Send"
    }
    metric_ids = {}
    headers = _get_headers(api_key)
    url = "https://a.klaviyo.com/api/metrics/"

    try:
        while url:
            resp = requests.get(url, headers=headers, timeout=20)
            resp.raise_for_status()
            data = resp.json()
            for item in data.get("data", []):
                name = item.get("attributes", {}).get("name")
                m_id = item.get("id")
                for key, val in metrics_to_find.items():
                    if name == val:
                        metric_ids[key] = m_id
            url = data.get("links", {}).get("next")
    except Exception as e:
        logging.error(f"[KlaviyoSync] Error resolving metric IDs: {e}")

    return metric_ids


# ---------------------------------------------------------------------------
# Metadata maps (campaigns + flows)
# ---------------------------------------------------------------------------

def _fetch_metadata_maps(api_key: str, lookback_days: int = 30) -> dict:
    """Fetch campaigns and flows to build mapping of message IDs to metadata."""
    headers = _get_headers(api_key)
    msg_metadata = {}

    filter_days = max(45, lookback_days + 15)
    since_dt = (datetime.now(timezone.utc) - timedelta(days=filter_days)).strftime("%Y-%m-%dT00:00:00Z")

    # 1. Fetch campaigns metadata
    try:
        c_map = {}
        c_msg_map = {}
        c_template_map = {}
        c_url = (
            f"https://a.klaviyo.com/api/campaigns/"
            f"?filter=and(equals(messages.channel,'email'),greater-or-equal(updated_at,{since_dt}))"
            f"&include=campaign-messages&page[size]=50"
        )
        while c_url:
            resp = requests.get(c_url, headers=headers, timeout=25)
            resp.raise_for_status()
            data = resp.json()

            for inc in data.get("included", []):
                if inc.get("type") == "campaign-message":
                    subject = (
                        inc.get("attributes", {})
                        .get("definition", {})
                        .get("content", {})
                        .get("subject")
                    )
                    camp_id = (
                        inc.get("relationships", {})
                        .get("campaign", {})
                        .get("data", {})
                        .get("id")
                    )
                    template_id = (
                        inc.get("relationships", {})
                        .get("template", {})
                        .get("data", {})
                        .get("id")
                    )
                    if camp_id:
                        c_msg_map[camp_id] = subject
                        if template_id:
                            c_template_map[camp_id] = template_id

            for item in data.get("data", []):
                c_id = item.get("id")
                c_name = item.get("attributes", {}).get("name")
                c_stat = str(item.get("attributes", {}).get("status") or "").lower()
                c_map[c_id] = {
                    "name": c_name,
                    "status": "Sent" if c_stat == "sent" else ("Draft" if c_stat in {"draft", "cancelled"} else "Active")
                }

            c_url = data.get("links", {}).get("next")

        for c_id, c_info in c_map.items():
            c_name = c_info["name"]
            msg_metadata[c_id] = {
                "attribute_name": c_name,
                "name": c_name,
                "subject": c_msg_map.get(c_id),
                "type": "Campaign",
                "status": c_info["status"],
                "template_id": c_template_map.get(c_id),
            }
    except Exception as e:
        logging.error(f"[KlaviyoSync] Error fetching campaign metadata: {e}")

    # 2. Fetch flows and flow-actions
    try:
        # Fetch ALL flows — message performance rows can reference older flows.
        f_url = "https://a.klaviyo.com/api/flows/?sort=-updated&include=flow-actions&page[size]=50"
        while f_url:
            resp = requests.get(f_url, headers=headers, timeout=25)
            resp.raise_for_status()
            data = resp.json()

            flow_names = {}
            action_to_flow_name = {}
            for item in data.get("data", []):
                flow_id = item.get("id")
                flow_name = item.get("attributes", {}).get("name")
                flow_names[flow_id] = flow_name
                for action_rel in (
                    item.get("relationships", {})
                    .get("flow-actions", {})
                    .get("data", []) or []
                ):
                    action_id = action_rel.get("id")
                    if action_id and flow_name:
                        action_to_flow_name[action_id] = flow_name

            for inc in data.get("included", []):
                if (
                    inc.get("type") == "flow-action"
                    and inc.get("attributes", {}).get("definition", {}).get("type") == "send-email"
                ):
                    msg_info = (
                        inc.get("attributes", {})
                        .get("definition", {})
                        .get("data", {})
                        .get("message", {})
                    )
                    msg_id = msg_info.get("id")
                    msg_name = msg_info.get("name")
                    subject = msg_info.get("subject_line")
                    template_id = msg_info.get("template_id")
                    action_status = str(inc.get("attributes", {}).get("status") or "").lower()
                    status_val = "Active" if action_status in {"live", "active"} else ("Draft" if action_status in {"draft", "manual", "disabled", "paused"} else "Active")
                    flow_id = (
                        inc.get("relationships", {})
                        .get("flow", {})
                        .get("data", {})
                        .get("id")
                    )
                    flow_name = (
                        flow_names.get(flow_id)
                        or action_to_flow_name.get(inc.get("id"))
                        or "Unknown Flow"
                    )
                    if msg_id:
                        msg_metadata[msg_id] = {
                            "attribute_name": flow_name,
                            "name": f"{flow_name} - {msg_name}",
                            "subject": subject,
                            "type": "Flow",
                            "status": status_val,
                            "template_id": template_id
                        }
            f_url = data.get("links", {}).get("next")
    except Exception as e:
        logging.error(f"[KlaviyoSync] Error fetching flow metadata: {e}")

    return msg_metadata


# ---------------------------------------------------------------------------
# Metric aggregate query
# ---------------------------------------------------------------------------

def _query_metric_aggregate(
    api_key: str,
    metric_id: str,
    start_date: str,
    end_date: str,
    by_dimensions: list = None,
    measurements: list = None,
) -> dict:
    """Call the Klaviyo metric-aggregates endpoint."""
    headers = _get_headers(api_key)
    payload = {
        "data": {
            "type": "metric-aggregate",
            "attributes": {
                "metric_id": metric_id,
                "interval": "day",
                "measurements": measurements or ["count"],
                "filter": [
                    f"greater-or-equal(datetime,{start_date})",
                    f"less-than(datetime,{end_date})"
                ]
            }
        }
    }
    if by_dimensions:
        payload["data"]["attributes"]["by"] = by_dimensions

    resp = requests.post(
        "https://a.klaviyo.com/api/metric-aggregates/",
        headers=headers,
        json=payload,
        timeout=25,
    )
    resp.raise_for_status()
    return resp.json()


# ---------------------------------------------------------------------------
# Sync window computation
# ---------------------------------------------------------------------------

def _compute_sync_window(last_sync: dict | None, lookback_days: int) -> tuple[str, str, str]:
    """
    Return (start_dt, end_dt, mode) for the sync.

    mode is one of: 'full' | 'incremental' | 'gap'

    Strategy:
      - No prior sync  → full lookback_days window.
      - Last sync < INCREMENTAL_THRESHOLD_HOURS ago  → last INCREMENTAL_DAYS days.
      - Older gap  → from last window_start (capped at lookback_days) to today.
    """
    today = datetime.now(timezone.utc)
    end_dt = today.strftime("%Y-%m-%dT00:00:00Z")

    if not last_sync:
        start = today - timedelta(days=lookback_days)
        start_dt = start.strftime("%Y-%m-%dT00:00:00Z")
        logging.info(f"[KlaviyoSync] First sync — full window {start_dt[:10]} to {end_dt[:10]}")
        return start_dt, end_dt, "full"

    last_synced_at = datetime.fromisoformat(last_sync["synced_at"].replace("Z", "+00:00"))
    hours_since = (today - last_synced_at).total_seconds() / 3600

    if hours_since < INCREMENTAL_THRESHOLD_HOURS:
        start = today - timedelta(days=INCREMENTAL_DAYS)
        start_dt = start.strftime("%Y-%m-%dT00:00:00Z")
        logging.info(
            f"[KlaviyoSync] Incremental sync ({hours_since:.1f}h since last) "
            f"— window {start_dt[:10]} to {end_dt[:10]}"
        )
        return start_dt, end_dt, "incremental"

    # Gap sync: use the earlier of last window_start or (today - lookback_days)
    max_start = today - timedelta(days=lookback_days)
    last_window_start = datetime.fromisoformat(last_sync["window_start"]).replace(tzinfo=timezone.utc)
    # Cap at lookback_days so we never go too far back
    gap_start = max(min(last_window_start, max_start), max_start)
    start_dt = gap_start.strftime("%Y-%m-%dT00:00:00Z")
    logging.info(
        f"[KlaviyoSync] Gap sync ({hours_since:.1f}h since last) "
        f"— window {start_dt[:10]} to {end_dt[:10]}"
    )
    return start_dt, end_dt, "gap"


# ---------------------------------------------------------------------------
# Main sync entry point
# ---------------------------------------------------------------------------

def sync_klaviyo(lookback_days: int = 90, force_full: bool = False) -> dict:
    """
    Pull performance stats from Klaviyo REST API and progressively update SQLite tables.

    Progressive behaviour
    ----------------------
    * Computes minimal sync window via _compute_sync_window.
    * UPSERT (INSERT ... ON CONFLICT DO UPDATE) for all rows — never wipes tables.
    * Within the window, deletes only rows the API no longer returns.
    * Rows older than the window are never touched.
    * Logs every sync run to klaviyo_sync_log.

    force_full=True: bypasses incremental logic, always fetches the full lookback_days window.
    """
    counts = {
        "daily_totals_upserted": 0,
        "daily_totals_deleted": 0,
        "message_performance_upserted": 0,
        "message_performance_deleted": 0,
        "sync_window_start": "",
        "sync_window_end": "",
        "sync_mode": "",
    }

    api_key = settings.KLAVIYO_API_KEY
    if not api_key:
        logging.warning("[KlaviyoSync] KLAVIYO_API_KEY not configured. Skipping API sync.")
        return counts

    # ── Determine sync window ─────────────────────────────────────────────
    with get_db() as conn:
        _ensure_sync_log_table(conn)
        # force_full: pretend no prior sync exists so _compute_sync_window returns full window
        last_sync = None if force_full else _get_last_sync(conn)

    start_dt, end_dt, sync_mode = _compute_sync_window(last_sync, lookback_days)
    if force_full:
        sync_mode = "full (forced)"
    window_start_date = start_dt[:10]
    window_end_date = end_dt[:10]
    counts["sync_window_start"] = window_start_date
    counts["sync_window_end"] = window_end_date
    counts["sync_mode"] = sync_mode

    logging.info(
        f"[KlaviyoSync] mode={sync_mode} "
        f"window={window_start_date} to {window_end_date} "
        f"lookback={lookback_days}d force_full={force_full}"
    )

    # ── Resolve metric IDs ────────────────────────────────────────────────
    metric_ids = _resolve_metrics(api_key)
    if "revenue" not in metric_ids or "delivered" not in metric_ids:
        logging.error("[KlaviyoSync] Could not resolve essential metric IDs from Klaviyo.")
        return counts

    # ── Fetch campaign / flow metadata ────────────────────────────────────
    msg_metadata = _fetch_metadata_maps(api_key, lookback_days)

    # ── Capture creative preview screenshots (best-effort, never fatal) ────
    preview_map: dict[str, str] = {}
    try:
        from services.klaviyo.klaviyo_previews import capture_campaign_previews
        preview_map = capture_campaign_previews(msg_metadata, api_key)
    except Exception as e:
        logging.error(f"[KlaviyoSync] Preview capture failed (non-fatal): {e}")

    # Backfill preview_image on EVERY existing row of a captured message, not
    # just rows inside the current sync window. The preview is static per
    # message, so this keeps the thumbnail visible at any date filter (7/14/
    # 30/60/90d) even for rows synced before their screenshot existed.
    if preview_map:
        try:
            name_to_url = {
                meta["name"]: preview_map[mid]
                for mid, meta in msg_metadata.items()
                if mid in preview_map and meta.get("name")
            }
            if name_to_url:
                with get_db() as conn:
                    for msg_name, url in name_to_url.items():
                        conn.execute(
                            "UPDATE klaviyo_message_performance SET preview_image=? "
                            "WHERE message_name=? AND (preview_image IS NULL OR preview_image!=?)",
                            (url, msg_name, url),
                        )
        except Exception as e:
            logging.error(f"[KlaviyoSync] Preview backfill failed (non-fatal): {e}")

    sync_status = "ok"

    # =========================================================================
    # 1. DAILY TOTALS
    # =========================================================================
    try:
        total_rev_resp = _query_metric_aggregate(
            api_key, metric_ids["revenue"], start_dt, end_dt, measurements=["sum_value"]
        )
        dates = total_rev_resp.get("data", {}).get("attributes", {}).get("dates", [])
        total_rev_values = (
            total_rev_resp.get("data", {}).get("attributes", {}).get("data", [{}])[0]
            .get("measurements", {}).get("sum_value", [])
        )

        attr_rev_resp = _query_metric_aggregate(
            api_key, metric_ids["revenue"], start_dt, end_dt,
            by_dimensions=["$attributed_channel"], measurements=["sum_value"]
        )
        attr_rev_series = attr_rev_resp.get("data", {}).get("attributes", {}).get("data", [])

        sent_resp = _query_metric_aggregate(
            api_key, metric_ids["delivered"], start_dt, end_dt, measurements=["count"]
        )
        sent_values = (
            sent_resp.get("data", {}).get("attributes", {}).get("data", [{}])[0]
            .get("measurements", {}).get("count", [])
        )

        sub_resp = _query_metric_aggregate(
            api_key, metric_ids["subscribed"], start_dt, end_dt, measurements=["count"]
        )
        sub_values = (
            sub_resp.get("data", {}).get("attributes", {}).get("data", [{}])[0]
            .get("measurements", {}).get("count", [])
        )

        unsub_resp = _query_metric_aggregate(
            api_key, metric_ids["unsubscribed_list"], start_dt, end_dt, measurements=["count"]
        )
        unsub_values = (
            unsub_resp.get("data", {}).get("attributes", {}).get("data", [{}])[0]
            .get("measurements", {}).get("count", [])
        )

        list_id = settings.KLAVIYO_MAIN_LIST_ID or "NN2KNJ"
        current_list_size = 0
        try:
            list_url = (
                f"https://a.klaviyo.com/api/lists/{list_id}/"
                f"?additional-fields[list]=profile_count"
            )
            list_resp = requests.get(list_url, headers=_get_headers(api_key), timeout=15)
            if list_resp.status_code == 200:
                current_list_size = (
                    list_resp.json()
                    .get("data", {}).get("attributes", {}).get("profile_count", 0)
                )
        except Exception as e:
            logging.error(f"[KlaviyoSync] Error fetching current list size: {e}")

        # Build per-date dict
        daily_metrics: dict[str, dict] = {}
        for idx, dt in enumerate(dates):
            date_str = dt[:10]
            total_rev = total_rev_values[idx] if idx < len(total_rev_values) else 0.0
            total_sent = sent_values[idx] if idx < len(sent_values) else 0
            subs = sub_values[idx] if idx < len(sub_values) else 0
            unsubs = unsub_values[idx] if idx < len(unsub_values) else 0
            net_new = int(subs - unsubs)

            attr_rev = 0.0
            for series in attr_rev_series:
                dim_channel = series.get("dimensions", [""])[0] or ""
                if (
                    "email" in dim_channel.lower()
                    or "sms" in dim_channel.lower()
                    or "klaviyo" in dim_channel.lower()
                ):
                    series_vals = series.get("measurements", {}).get("sum_value", [])
                    if idx < len(series_vals):
                        attr_rev += (series_vals[idx] or 0.0)

            share_pct = round((attr_rev / total_rev * 100), 2) if total_rev > 0 else 0.0
            daily_metrics[date_str] = {
                "total_revenue": total_rev,
                "klaviyo_attributed_revenue": attr_rev,
                "klaviyo_revenue_share_pct": share_pct,
                "total_sent": total_sent,
                "net_new_subscribers": net_new,
                "total_list_size": 0,
            }

        # Extrapolate list size backwards from today's known size
        running_list_size = current_list_size
        for d in sorted(daily_metrics.keys(), reverse=True):
            daily_metrics[d]["total_list_size"] = running_list_size
            running_list_size = max(0, running_list_size - daily_metrics[d]["net_new_subscribers"])

        # Progressive UPSERT + window-scoped delete
        with get_db() as conn:
            for date_str, stats in daily_metrics.items():
                conn.execute("""
                    INSERT INTO klaviyo_daily_totals
                        (date, total_revenue, klaviyo_attributed_revenue,
                         klaviyo_revenue_share_pct, total_sent,
                         net_new_subscribers, total_list_size)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(date) DO UPDATE SET
                        total_revenue=excluded.total_revenue,
                        klaviyo_attributed_revenue=excluded.klaviyo_attributed_revenue,
                        klaviyo_revenue_share_pct=excluded.klaviyo_revenue_share_pct,
                        total_sent=excluded.total_sent,
                        net_new_subscribers=excluded.net_new_subscribers,
                        total_list_size=excluded.total_list_size
                """, (
                    date_str,
                    round(stats["total_revenue"], 2),
                    round(stats["klaviyo_attributed_revenue"], 2),
                    round(stats["klaviyo_revenue_share_pct"], 2),
                    stats["total_sent"],
                    stats["net_new_subscribers"],
                    stats["total_list_size"],
                ))
                counts["daily_totals_upserted"] += 1

            # Delete ONLY rows inside the window that the API no longer returns
            if daily_metrics:
                existing_dates = conn.execute(
                    "SELECT date FROM klaviyo_daily_totals WHERE date >= ? AND date <= ?",
                    (window_start_date, window_end_date)
                ).fetchall()
                to_delete_dates = [
                    (row["date"],)
                    for row in existing_dates
                    if row["date"] not in daily_metrics
                ]
                if to_delete_dates:
                    conn.executemany(
                        "DELETE FROM klaviyo_daily_totals WHERE date = ?",
                        to_delete_dates
                    )
                    counts["daily_totals_deleted"] += len(to_delete_dates)
                    logging.info(
                        f"[KlaviyoSync] Removed {len(to_delete_dates)} stale daily-totals rows"
                    )

    except Exception as e:
        logging.error(f"[KlaviyoSync] Error syncing daily totals: {e}")
        sync_status = "error"

    # =========================================================================
    # 2. MESSAGE PERFORMANCE
    # =========================================================================
    try:
        delivered_agg = _query_metric_aggregate(
            api_key, metric_ids["delivered"], start_dt, end_dt, by_dimensions=["$message"]
        )
        opened_agg = _query_metric_aggregate(
            api_key, metric_ids["opened"], start_dt, end_dt, by_dimensions=["$message"]
        )
        clicked_agg = _query_metric_aggregate(
            api_key, metric_ids["clicked"], start_dt, end_dt, by_dimensions=["$message"]
        )
        unsub_agg = _query_metric_aggregate(
            api_key, metric_ids["unsubscribed"], start_dt, end_dt, by_dimensions=["$message"]
        )
        rev_agg = _query_metric_aggregate(
            api_key, metric_ids["revenue"], start_dt, end_dt,
            # count = attributed orders (for conversion rate), sum_value = their revenue.
            by_dimensions=["$attributed_message"], measurements=["sum_value", "count"]
        )
        bounced_agg = (
            _query_metric_aggregate(
                api_key, metric_ids["bounced"], start_dt, end_dt, by_dimensions=["$message"]
            )
            if metric_ids.get("bounced") else None
        )
        spam_agg = (
            _query_metric_aggregate(
                api_key, metric_ids["spam"], start_dt, end_dt, by_dimensions=["$message"]
            )
            if metric_ids.get("spam") else None
        )
        skipped_agg = (
            _query_metric_aggregate(
                api_key, metric_ids["skipped"], start_dt, end_dt, by_dimensions=["$message"]
            )
            if metric_ids.get("skipped") else None
        )

        msg_dates = delivered_agg.get("data", {}).get("attributes", {}).get("dates", [])
        perf_data: dict[tuple, dict] = {}

        def _parse_aggregate_series(agg_json, metric_name, measurement_name="count"):
            if not agg_json:
                return
            for s in agg_json.get("data", {}).get("attributes", {}).get("data", []):
                msg_id = s.get("dimensions", [None])[0]
                if not msg_id:
                    continue
                vals = s.get("measurements", {}).get(measurement_name, [])
                for idx, val in enumerate(vals):
                    if idx < len(msg_dates):
                        date_str = msg_dates[idx][:10]
                        key = (date_str, msg_id)
                        perf_data.setdefault(key, {
                            "delivered": 0, "opened": 0, "clicked": 0,
                            "unsubscribed": 0, "revenue": 0.0, "orders": 0,
                            "bounced": 0, "spam_complaints": 0, "skipped_sends": 0
                        })
                        perf_data[key][metric_name] = val or 0

        _parse_aggregate_series(delivered_agg, "delivered")
        _parse_aggregate_series(opened_agg, "opened")
        _parse_aggregate_series(clicked_agg, "clicked")
        _parse_aggregate_series(unsub_agg, "unsubscribed")
        _parse_aggregate_series(rev_agg, "revenue", "sum_value")
        _parse_aggregate_series(rev_agg, "orders", "count")
        _parse_aggregate_series(bounced_agg, "bounced")
        _parse_aggregate_series(spam_agg, "spam_complaints")
        _parse_aggregate_series(skipped_agg, "skipped_sends")

        with get_db() as conn:
            # Ensure optional columns exist (idempotent ALTER TABLE)
            for col in ["attribute_name", "bounced", "spam_complaints", "skipped_sends", "preview_image", "message_id", "status"]:
                try:
                    col_type = (
                        "INTEGER DEFAULT 0"
                        if col in ("bounced", "spam_complaints", "skipped_sends")
                        else "TEXT"
                    )
                    conn.execute(
                        f"ALTER TABLE klaviyo_message_performance ADD COLUMN {col} {col_type}"
                    )
                except Exception:
                    pass
            for col in ["opened", "clicked", "unsubscribed", "orders"]:
                try:
                    conn.execute(
                        f"ALTER TABLE klaviyo_message_performance ADD COLUMN {col} INTEGER DEFAULT 0"
                    )
                except Exception:
                    pass

            # Pre-compute total_delivered per message across all dates
            total_delivered_per_msg: dict[str, int] = {}
            for (_, msg_id), stats in perf_data.items():
                total_delivered_per_msg[msg_id] = (
                    total_delivered_per_msg.get(msg_id, 0) + int(stats.get("delivered", 0) or 0)
                )

            fetched_message_keys: set[tuple] = set()

            for (date_str, msg_id), stats in perf_data.items():
                total_del = total_delivered_per_msg.get(msg_id, 0) or 0
                has_activity = any(v > 0 for k, v in stats.items() if k in ("delivered", "opened", "clicked", "unsubscribed", "revenue", "orders", "bounced", "spam_complaints", "skipped_sends"))
                # Ghost row: message has no deliveries across any date AND no other activity
                if total_del == 0 and not has_activity:
                    continue
                # Skip rows where absolutely nothing happened
                if not has_activity:
                    continue

                meta = msg_metadata.get(msg_id)
                if meta:
                    attribute_name = meta.get("attribute_name") or ""
                    name = meta["name"]
                    subject = meta["subject"] or ""
                    m_type = meta["type"]
                else:
                    attribute_name = ""
                    name = (
                        f"Campaign {msg_id}" if len(msg_id) == 26
                        else f"Flow Msg {msg_id}"
                    )
                    subject = ""
                    m_type = "Campaign" if len(msg_id) == 26 else "Flow"

                fetched_message_keys.add((date_str, name))

                delivered = int(stats["delivered"])
                opened = int(stats["opened"])
                clicked = int(stats["clicked"])
                unsubscribed = int(stats["unsubscribed"])
                total_del = total_delivered_per_msg.get(msg_id, delivered) or 0

                if total_del > 0:
                    open_rate = round((opened / total_del * 100), 2)
                    click_rate = round((clicked / total_del * 100), 2)
                    unsub_rate = round((unsubscribed / total_del * 100), 2)
                else:
                    open_rate = 0.0
                    click_rate = 0.0
                    unsub_rate = 0.0

                m_status = meta.get("status") if meta else ("Sent" if m_type == "Campaign" else "Active")
                preview_image = preview_map.get(msg_id)

                conn.execute("""
                    INSERT INTO klaviyo_message_performance
                        (message_id, date, message_type, attribute_name, message_name, subject_line,
                         delivered, opened, clicked, unsubscribed,
                         open_rate_pct, click_rate_pct, unsubscribe_rate_pct,
                         revenue_generated, orders, bounced, spam_complaints, skipped_sends,
                         preview_image, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(date, message_name) DO UPDATE SET
                        message_id=excluded.message_id,
                        message_type=excluded.message_type,
                        attribute_name=excluded.attribute_name,
                        subject_line=excluded.subject_line,
                        delivered=excluded.delivered,
                        opened=excluded.opened,
                        clicked=excluded.clicked,
                        unsubscribed=excluded.unsubscribed,
                        open_rate_pct=excluded.open_rate_pct,
                        click_rate_pct=excluded.click_rate_pct,
                        unsubscribe_rate_pct=excluded.unsubscribe_rate_pct,
                        revenue_generated=excluded.revenue_generated,
                        orders=excluded.orders,
                        bounced=excluded.bounced,
                        spam_complaints=excluded.spam_complaints,
                        skipped_sends=excluded.skipped_sends,
                        preview_image=COALESCE(excluded.preview_image, klaviyo_message_performance.preview_image),
                        status=excluded.status
                """, (
                    msg_id, date_str, m_type, attribute_name, name, subject,
                    delivered, opened, clicked, unsubscribed,
                    open_rate, click_rate, unsub_rate,
                    stats["revenue"],
                    int(stats["orders"] or 0),
                    int(stats["bounced"]),
                    int(stats["spam_complaints"]),
                    int(stats["skipped_sends"]),
                    preview_image,
                    m_status,
                ))
                counts["message_performance_upserted"] += 1

            # Progressive delete — only within the sync window
            existing_rows = conn.execute(
                "SELECT date, message_name FROM klaviyo_message_performance "
                "WHERE date >= ? AND date <= ?",
                (window_start_date, window_end_date)
            ).fetchall()

            to_delete = [
                (row["date"], row["message_name"])
                for row in existing_rows
                if (row["date"], row["message_name"]) not in fetched_message_keys
            ]
            if to_delete:
                conn.executemany(
                    "DELETE FROM klaviyo_message_performance WHERE date = ? AND message_name = ?",
                    to_delete
                )
                counts["message_performance_deleted"] += len(to_delete)
                logging.info(
                    f"[KlaviyoSync] Removed {len(to_delete)} stale message-performance rows"
                )

    except Exception as e:
        logging.error(f"[KlaviyoSync] Error syncing message performance: {e}")
        sync_status = "error"

    # =========================================================================
    # 3. WRITE SYNC LOG
    # =========================================================================
    try:
        with get_db() as conn:
            _ensure_sync_log_table(conn)
            conn.execute("""
                INSERT INTO klaviyo_sync_log
                    (synced_at, window_start, window_end, lookback_days,
                     daily_upserted, daily_deleted, msg_upserted, msg_deleted, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                window_start_date,
                window_end_date,
                lookback_days,
                counts["daily_totals_upserted"],
                counts["daily_totals_deleted"],
                counts["message_performance_upserted"],
                counts["message_performance_deleted"],
                sync_status,
            ))
    except Exception as e:
        logging.error(f"[KlaviyoSync] Failed to write sync log: {e}")

    logging.info(
        f"[KlaviyoSync] Complete. mode={sync_mode} | "
        f"daily: {counts['daily_totals_upserted']} upserted, "
        f"{counts['daily_totals_deleted']} deleted | "
        f"msgs: {counts['message_performance_upserted']} upserted, "
        f"{counts['message_performance_deleted']} deleted"
    )
    return counts
