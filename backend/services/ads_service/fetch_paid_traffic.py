# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""
Ads dashboard data service — pulls paid-traffic metrics from GA4 and
ad-attributed order data from Shopify.

Sources by metric:
  - GA4: sessions, conversions, transactions, revenue, channels, geo
         (filtered to `sessionDefaultChannelGroup` ∈ paid channels)
  - Shopify: ad-attributed orders + revenue across all stores
             (orders whose landing_site UTM medium is paid, e.g. cpc / paid_social)
  - Mock (still pending): spend / CTR / clicks (Meta + Google Ads APIs)

Every public function returns a safe default ({}/[]/0) on failure so the
route stays responsive even if GA4 / Shopify is mis-configured.
"""

import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import requests

# Re-use the GA4 client + creds helper that's already wired up
from services.ga4_service import _get_ga4_client, GA4_PROPERTY_ID
from services.shopify_service import get_all_stores, get_valid_token
from services.ads.meta_ads_service import (
    ACCOUNT_ID as META_ACCOUNT_ID,
    _call_meta as _meta_call_insights,
    _get_action as _meta_get_action,
    _get_action_value as _meta_get_action_value,
)


# ── GA4 imports (optional) ────────────────────────────────────
try:
    from google.analytics.data_v1beta.types import (
        RunReportRequest, DateRange, Dimension, Metric,
        FilterExpression, Filter, OrderBy,
    )
    GA4_AVAILABLE = True
except ImportError:
    GA4_AVAILABLE = False


# ── Constants ─────────────────────────────────────────────────
# GA4 default-channel-group values that represent paid traffic.
PAID_CHANNELS: list[str] = [
    "Paid Search",
    "Paid Social",
    "Paid Shopping",
    "Paid Video",
    "Paid Other",
    "Display",
    "Cross-network",
]

# UTM medium values that indicate paid traffic (Shopify landing_site parsing).
PAID_UTM_MEDIUMS: set[str] = {
    "cpc", "ppc", "paid", "paidsearch", "paid-search",
    "paidsocial", "paid-social", "paid_social",
    "display", "banner", "video", "retargeting",
}


# ── Internal helpers ──────────────────────────────────────────

# GA4 gRPC timeout — prevents threads from hanging indefinitely when
# a gRPC stream stalls. All run_report() calls use this via _ga4_report().
_GA4_TIMEOUT = 8.0   # seconds


def _ga4_report(client, request):
    """Run a GA4 report with an 8-second gRPC deadline.
    Raises DeadlineExceeded (caught by existing try/except) on timeout.
    """
    return client.run_report(request, timeout=_GA4_TIMEOUT)


def _paid_filter() -> "FilterExpression":
    """GA4 dimension filter limiting results to paid traffic channels."""
    return FilterExpression(
        filter=Filter(
            field_name="sessionDefaultChannelGroup",
            in_list_filter=Filter.InListFilter(values=PAID_CHANNELS),
        )
    )


def _date_range(start_d: date, end_d: date) -> "DateRange":
    return DateRange(start_date=start_d.isoformat(), end_date=end_d.isoformat())


def _safe_float(v) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _safe_int(v) -> int:
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return 0


def _zero_fill(series: dict[str, dict], start_d: date, end_d: date, default: dict) -> list[dict]:
    """Fill missing dates between start_d..end_d with the provided default dict."""
    out: list[dict] = []
    days = (end_d - start_d).days + 1
    for i in range(days):
        d = (start_d + timedelta(days=i)).isoformat()
        row = series.get(d) or {"date": d, **default}
        out.append(row)
    return out


# ── GA4: paid-traffic KPIs and trend ──────────────────────────

def fetch_paid_kpis(start_d: date, end_d: date) -> dict:
    """
    Aggregate KPIs for paid traffic across the date range.

    Returns:
      {
        "sessions": int, "revenue": float, "transactions": int,
        "conversions": float, "users": int, "engaged_sessions": int,
      }
    On any failure returns zeros.
    """
    if not GA4_AVAILABLE:
        return {"sessions": 0, "revenue": 0.0, "transactions": 0,
                "conversions": 0.0, "users": 0, "engaged_sessions": 0}
    try:
        client = _get_ga4_client()
        # Try with full e-commerce metrics first
        ecom_metrics = [
            Metric(name="sessions"),
            Metric(name="totalUsers"),
            Metric(name="engagedSessions"),
            Metric(name="purchaseRevenue"),
            Metric(name="transactions"),
            Metric(name="conversions"),
        ]
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                metrics=ecom_metrics,
                dimension_filter=_paid_filter(),
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ e-commerce metrics unavailable ({e}); retrying without")
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                metrics=ecom_metrics[:3],  # sessions / users / engaged only
                dimension_filter=_paid_filter(),
            ))

        if not resp.rows:
            return {"sessions": 0, "revenue": 0.0, "transactions": 0,
                    "conversions": 0.0, "users": 0, "engaged_sessions": 0}

        m = resp.rows[0].metric_values
        return {
            "sessions":         _safe_int(m[0].value),
            "users":            _safe_int(m[1].value) if len(m) > 1 else 0,
            "engaged_sessions": _safe_int(m[2].value) if len(m) > 2 else 0,
            "revenue":          _safe_float(m[3].value) if len(m) > 3 else 0.0,
            "transactions":     _safe_int(m[4].value)   if len(m) > 4 else 0,
            "conversions":      _safe_float(m[5].value) if len(m) > 5 else 0.0,
        }
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_kpis failed: {e}")
        return {"sessions": 0, "revenue": 0.0, "transactions": 0,
                "conversions": 0.0, "users": 0, "engaged_sessions": 0}


def fetch_paid_daily_trend(start_d: date, end_d: date) -> list[dict]:
    """
    Daily series for paid traffic: [{date, sessions, revenue, conversions, transactions}]
    Zero-fills missing days. Returns [] on failure.
    """
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="date")],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="conversions"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_paid_filter(),
                limit=1000,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ daily trend with revenue failed ({e}); retrying without")
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="date")],
                metrics=[Metric(name="sessions")],
                dimension_filter=_paid_filter(),
                limit=1000,
            ))

        date_map: dict[str, dict] = {}
        for row in resp.rows or []:
            raw = row.dimension_values[0].value  # YYYYMMDD
            try:
                d = datetime.strptime(raw, "%Y%m%d").date().isoformat()
            except ValueError:
                continue
            mv = row.metric_values
            date_map[d] = {
                "date":         d,
                "sessions":     _safe_int(mv[0].value),
                "revenue":      _safe_float(mv[1].value) if len(mv) > 1 else 0.0,
                "conversions":  _safe_float(mv[2].value) if len(mv) > 2 else 0.0,
                "transactions": _safe_int(mv[3].value)   if len(mv) > 3 else 0,
            }
        return _zero_fill(
            date_map, start_d, end_d,
            {"sessions": 0, "revenue": 0.0, "conversions": 0.0, "transactions": 0},
        )
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_daily_trend failed: {e}")
        return []


def fetch_paid_channels(start_d: date, end_d: date) -> list[dict]:
    """
    Share-of-sessions by paid channel.
    Returns: [{name, sessions, revenue, pct}] descending by sessions.
    """
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionDefaultChannelGroup")],
                metrics=[Metric(name="sessions"), Metric(name="purchaseRevenue")],
                dimension_filter=_paid_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
                limit=10,
            ))
        except Exception:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionDefaultChannelGroup")],
                metrics=[Metric(name="sessions")],
                dimension_filter=_paid_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
                limit=10,
            ))

        rows = []
        total = 0
        for row in resp.rows or []:
            sessions = _safe_int(row.metric_values[0].value)
            revenue = _safe_float(row.metric_values[1].value) if len(row.metric_values) > 1 else 0.0
            rows.append({
                "name":     row.dimension_values[0].value or "Other",
                "sessions": sessions,
                "revenue":  revenue,
            })
            total += sessions

        for r in rows:
            r["pct"] = round(r["sessions"] / total * 100, 1) if total else 0.0
        return rows
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_channels failed: {e}")
        return []


def fetch_paid_locations(start_d: date, end_d: date, limit: int = 5) -> list[dict]:
    """
    Top cities by paid-traffic sessions.
    Returns: [{name, sessions, pct}] descending.
    """
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        resp = _ga4_report(client, RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[_date_range(start_d, end_d)],
            dimensions=[Dimension(name="city")],
            metrics=[Metric(name="sessions")],
            dimension_filter=_paid_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=limit + 2,  # +2 to skip "(not set)"
        ))
        rows = []
        for row in resp.rows or []:
            city = row.dimension_values[0].value
            if not city or city.lower() in ("(not set)", "(other)"):
                continue
            rows.append({"name": city, "sessions": _safe_int(row.metric_values[0].value)})
            if len(rows) >= limit:
                break
        top_sessions = max((r["sessions"] for r in rows), default=0)
        for r in rows:
            r["pct"] = round(r["sessions"] / top_sessions * 100, 1) if top_sessions else 0.0
        return rows
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_locations failed: {e}")
        return []


# ── GA4: conversion funnel for paid traffic ──────────────────

# Funnel stages with event-name ALIASES — different tracking setups use
# different event names. We sum eventCount across all aliases per stage.
#   - Standard GA4 / Shopify "Google & YouTube" app: snake_case
#   - Meta Pixel events forwarded to GA4: PascalCase
#   - Older / custom GTM setups: various
_FUNNEL_STAGE_ALIASES = [
    ("View Item",      ["view_item", "view_content", "ViewContent", "view_product", "ProductView"]),
    ("Add to Cart",    ["add_to_cart", "AddToCart", "added_to_cart"]),
    ("Begin Checkout", ["begin_checkout", "InitiateCheckout", "checkout_started", "initiate_checkout", "start_checkout"]),
    ("Purchase",       ["purchase", "Purchase", "ecommerce_purchase", "OrderComplete", "order_complete"]),
]


def fetch_paid_funnel(
    start_d: date, end_d: date,
    sessions_top: int = 0,
    purchase_count_fallback: int = 0,
) -> dict:
    """
    Conversion funnel for paid traffic — counts per stage + drop-off %.

    All 4 funnel stages (View / ATC / Checkout / Purchase) are counted via
    `eventCount` summed across multiple event-name aliases per stage — this
    handles different tracking conventions (snake_case GA4 default, PascalCase
    Meta Pixel, custom GTM names).

    `purchase_count_fallback` is used for the Purchase stage ONLY if no
    event-alias matches anything — typically the `transactions` metric count
    from the caller. Diagnostic logging tells you which path ran.
    """
    all_stage_labels = ["Sessions"] + [s[0] for s in _FUNNEL_STAGE_ALIASES]
    base = {
        "stages": [
            {"name": "Sessions", "count": sessions_top, "pct_of_top": 100.0, "drop_off_pct": 0.0},
        ] + [
            {"name": label, "count": 0, "pct_of_top": 0.0, "drop_off_pct": 0.0}
            for label in all_stage_labels[1:]
        ]
    }
    # Without GA4 we can still surface the Purchase fallback if caller had one
    if not GA4_AVAILABLE:
        if sessions_top and purchase_count_fallback:
            base["stages"][-1]["count"] = purchase_count_fallback
            base["stages"][-1]["pct_of_top"] = round(purchase_count_fallback / sessions_top * 100, 1)
        return base

    try:
        client = _get_ga4_client()

        # Query all paid-traffic events with the SESSIONS metric (not eventCount):
        # we want "unique sessions where this event fired at least once", not
        # the raw event count which double-counts events fired multiple times
        # per session (e.g. view_item firing 10× as a user browses 10 products).
        # That gave a funnel like 15K → 27K → 1K which looks broken to viewers.
        resp = _ga4_report(client, RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[_date_range(start_d, end_d)],
            dimensions=[Dimension(name="eventName")],
            metrics=[Metric(name="sessions")],
            dimension_filter=_paid_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
            limit=200,
        ))

        per_event: dict[str, int] = {}
        for row in resp.rows or []:
            per_event[row.dimension_values[0].value] = _safe_int(row.metric_values[0].value)
        print(f"[Ads/GA4] Funnel total event names found: {len(per_event)}")

        stages = [{"name": "Sessions", "count": sessions_top, "pct_of_top": 100.0, "drop_off_pct": 0.0}]
        prev = sessions_top
        for label, aliases in _FUNNEL_STAGE_ALIASES:
            count = sum(per_event.get(a, 0) for a in aliases)
            # Purchase fallback: if no event-alias matched but caller gave us a
            # transactions count, use it (last-stage rescue when transaction_id
            # is missing on purchase events).
            if label == "Purchase" and count == 0 and purchase_count_fallback:
                count = purchase_count_fallback
                print(f"[Ads/GA4] Funnel Purchase using transactions fallback={count}")
            pct_of_top = round(count / sessions_top * 100, 1) if sessions_top else 0.0
            drop_off = round((prev - count) / prev * 100, 1) if prev else 0.0
            stages.append({
                "name":         label,
                "count":        count,
                "pct_of_top":   pct_of_top,
                "drop_off_pct": max(drop_off, 0.0),
            })
            prev = count

        return {"stages": stages}
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_funnel failed: {e}")
        if sessions_top and purchase_count_fallback:
            base["stages"][-1]["count"] = purchase_count_fallback
            base["stages"][-1]["pct_of_top"] = round(purchase_count_fallback / sessions_top * 100, 1)
        return base


def diagnose_paid_event_names(start_d: date, end_d: date, limit: int = 30) -> list[dict]:
    """
    Diagnostic: top N event names from paid traffic with counts.
    Helps identify what event names are actually firing in the user's GA4
    when funnel stages come back empty.
    """
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        resp = _ga4_report(client, RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[_date_range(start_d, end_d)],
            dimensions=[Dimension(name="eventName")],
            metrics=[Metric(name="eventCount")],
            dimension_filter=_paid_filter(),
            order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="eventCount"), desc=True)],
            limit=limit,
        ))
        return [
            {"event": row.dimension_values[0].value, "count": _safe_int(row.metric_values[0].value)}
            for row in resp.rows or []
        ]
    except Exception as e:
        print(f"[Ads/GA4] ⚠ diagnose_paid_event_names failed: {e}")
        return []


# ── GA4: new vs returning users + engagement ─────────────────

def fetch_paid_user_breakdown(start_d: date, end_d: date) -> dict:
    """
    Paid-traffic new vs returning + engagement.

    Returns:
      {
        "new_users": int,
        "returning_users": int,
        "total_users": int,
        "engagement_rate": float,           # 0..100
        "avg_session_duration": float,      # seconds
      }
    """
    default = {"new_users": 0, "returning_users": 0, "total_users": 0,
               "engagement_rate": 0.0, "avg_session_duration": 0.0}
    if not GA4_AVAILABLE:
        return default
    try:
        client = _get_ga4_client()
        # newVsReturning is a dimension; we query it twice with different metrics.
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="newVsReturning")],
                metrics=[
                    Metric(name="totalUsers"),
                    Metric(name="engagementRate"),
                    Metric(name="averageSessionDuration"),
                ],
                dimension_filter=_paid_filter(),
                limit=10,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ paid user breakdown query failed: {e}")
            return default

        new_users = 0
        returning_users = 0
        total_users = 0
        eng_weighted = 0.0  # weighted by users
        dur_weighted = 0.0

        for row in resp.rows or []:
            label = (row.dimension_values[0].value or "").lower()
            users = _safe_int(row.metric_values[0].value)
            eng   = _safe_float(row.metric_values[1].value) if len(row.metric_values) > 1 else 0.0
            dur   = _safe_float(row.metric_values[2].value) if len(row.metric_values) > 2 else 0.0
            total_users += users
            eng_weighted += eng * users
            dur_weighted += dur * users
            if label == "new":
                new_users += users
            elif label == "returning":
                returning_users += users

        engagement_rate = round(eng_weighted / total_users * 100, 1) if total_users else 0.0
        avg_session_duration = round(dur_weighted / total_users, 1) if total_users else 0.0
        return {
            "new_users":            new_users,
            "returning_users":      returning_users,
            "total_users":          total_users,
            "engagement_rate":      engagement_rate,
            "avg_session_duration": avg_session_duration,
        }
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_user_breakdown failed: {e}")
        return default


# ── GA4: top products from paid traffic ──────────────────────

def fetch_paid_top_products(start_d: date, end_d: date, limit: int = 10) -> list[dict]:
    """
    Best-selling items attributed to paid traffic.

    Returns: [{name, sku, revenue, units, views, atc, atc_rate}] sorted by revenue desc.
    Empty list if e-commerce items aren't tagged in GA4.
    """
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="itemName"), Dimension(name="itemId")],
                metrics=[
                    Metric(name="itemRevenue"),
                    Metric(name="itemsPurchased"),
                    Metric(name="itemsViewed"),
                    Metric(name="itemsAddedToCart"),
                ],
                dimension_filter=_paid_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="itemRevenue"), desc=True)],
                limit=limit,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ top products query failed ({e}); retrying minimal")
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="itemName")],
                metrics=[Metric(name="itemRevenue"), Metric(name="itemsPurchased")],
                dimension_filter=_paid_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="itemRevenue"), desc=True)],
                limit=limit,
            ))

        out: list[dict] = []
        for row in resp.rows or []:
            dv = row.dimension_values
            mv = row.metric_values
            name = dv[0].value or "(unnamed)"
            sku  = dv[1].value if len(dv) > 1 else ""
            revenue = _safe_float(mv[0].value)
            units   = _safe_int(mv[1].value) if len(mv) > 1 else 0
            views   = _safe_int(mv[2].value) if len(mv) > 2 else 0
            atc     = _safe_int(mv[3].value) if len(mv) > 3 else 0
            atc_rate = round(atc / views * 100, 1) if views else 0.0
            # Skip rows with zero revenue AND zero units — not interesting
            if revenue <= 0 and units <= 0:
                continue
            out.append({
                "name":     name,
                "sku":      sku,
                "revenue":  round(revenue, 2),
                "units":    units,
                "views":    views,
                "atc":      atc,
                "atc_rate": atc_rate,
            })
        return out
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_top_products failed: {e}")
        return []


# ── GA4: campaign-level breakdown ────────────────────────────

def _campaign_filter(campaign_name: str | None = None) -> "FilterExpression":
    """
    Filter expression for campaign-scoped queries.

    - No campaign name → restrict to paid traffic only (used by the campaign list).
    - Campaign name given → filter by campaign name only.

    We intentionally DROP the paid-channel filter when a specific campaign is
    selected because GA4's `sessionDefaultChannelGroup` classification depends
    on `utm_medium` matching its taxonomy (cpc/paid_social/etc.). If a campaign
    is tagged with `utm_campaign` but a non-standard `utm_medium`, the AND of
    both filters returns zero rows — losing all the data we want to show.
    """
    if not campaign_name:
        return _paid_filter()
    return FilterExpression(filter=Filter(
        field_name="sessionCampaignName",
        string_filter=Filter.StringFilter(
            value=campaign_name,
            match_type=Filter.StringFilter.MatchType.EXACT,
        ),
    ))


def fetch_paid_campaigns(start_d: date, end_d: date, limit: int = 50) -> list[dict]:
    """
    List paid campaigns active in the date range, with quick stats per campaign.

    Returns: [{name, sessions, revenue, transactions}] sorted by revenue desc.
    Empty list if campaigns aren't UTM-tagged.
    """
    if not GA4_AVAILABLE:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionCampaignName")],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_paid_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)],
                limit=limit,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ campaigns with revenue failed ({e}); retrying without")
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionCampaignName")],
                metrics=[Metric(name="sessions")],
                dimension_filter=_paid_filter(),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="sessions"), desc=True)],
                limit=limit,
            ))

        out: list[dict] = []
        for row in resp.rows or []:
            name = row.dimension_values[0].value or "(not set)"
            # Skip the noise bucket — most properties have a huge "(not set)" row
            if name.lower() in ("(not set)", "(direct)"):
                continue
            mv = row.metric_values
            out.append({
                "name":         name,
                "sessions":     _safe_int(mv[0].value),
                "revenue":      _safe_float(mv[1].value) if len(mv) > 1 else 0.0,
                "transactions": _safe_int(mv[2].value)   if len(mv) > 2 else 0,
            })
        return out
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_paid_campaigns failed: {e}")
        return []


def fetch_campaign_channel_revenue(
    campaign_name: str, start_d: date, end_d: date
) -> list[dict]:
    """
    Revenue breakdown by paid channel for a single campaign.

    Uses sessionDefaultChannelGroup dimension filtered to the campaign name.
    Returns: [{name, revenue, sessions, transactions, revenue_pct, sessions_pct}]
    sorted by revenue descending.

    For most campaigns this returns 1 row (e.g. all Google Ads traffic = Paid Search).
    Returns multiple rows if the same utm_campaign tag appears across channels.
    """
    if not GA4_AVAILABLE or not campaign_name:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionDefaultChannelGroup")],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_campaign_filter(campaign_name),
                order_bys=[OrderBy(
                    metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"),
                    desc=True,
                )],
                limit=10,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ campaign channel revenue failed ({e}); retrying sessions-only")
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionDefaultChannelGroup")],
                metrics=[Metric(name="sessions")],
                dimension_filter=_campaign_filter(campaign_name),
                limit=10,
            ))

        rows = []
        for row in resp.rows or []:
            ch_name      = row.dimension_values[0].value or "Other"
            mv           = row.metric_values
            sessions     = _safe_int(mv[0].value)
            revenue      = _safe_float(mv[1].value) if len(mv) > 1 else 0.0
            transactions = _safe_int(mv[2].value)   if len(mv) > 2 else 0
            if sessions == 0 and revenue == 0:
                continue
            rows.append({
                "name":         ch_name,
                "sessions":     sessions,
                "revenue":      round(revenue, 2),
                "transactions": transactions,
            })

        total_rev = sum(r["revenue"]  for r in rows) or 1
        total_ses = sum(r["sessions"] for r in rows) or 1
        for r in rows:
            r["revenue_pct"]  = round(r["revenue"]  / total_rev * 100, 1)
            r["sessions_pct"] = round(r["sessions"] / total_ses * 100, 1)

        return rows
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_channel_revenue failed: {e}")
        return []


def fetch_campaign_traffic_quality(
    campaign_name: str, start_d: date, end_d: date
) -> dict:
    """
    Fetch GA4 session quality metrics (bounce rate, engagement rate, average session duration)
    for a single campaign.
    """
    default = {
        "bounce_rate": 0.0,
        "engagement_rate": 0.0,
        "average_session_duration": 0.0,
    }
    if not GA4_AVAILABLE or not campaign_name:
        return default
    try:
        client = _get_ga4_client()
        resp = _ga4_report(client, RunReportRequest(
            property=f"properties/{GA4_PROPERTY_ID}",
            date_ranges=[_date_range(start_d, end_d)],
            metrics=[
                Metric(name="bounceRate"),
                Metric(name="engagementRate"),
                Metric(name="averageSessionDuration"),
            ],
            dimension_filter=_campaign_filter(campaign_name),
            limit=1,
        ))
        if resp.rows:
            row = resp.rows[0]
            mv = row.metric_values
            bounce = _safe_float(mv[0].value) if len(mv) > 0 else 0.0
            eng = _safe_float(mv[1].value) if len(mv) > 1 else 0.0
            duration = _safe_float(mv[2].value) if len(mv) > 2 else 0.0
            return {
                "bounce_rate": round(bounce * 100, 1),
                "engagement_rate": round(eng * 100, 1),
                "average_session_duration": round(duration, 1),
            }
        return default
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_traffic_quality failed: {e}")
        return default


def fetch_campaign_kpis(campaign_name: str, start_d: date, end_d: date) -> dict:
    """KPIs for a single campaign — sessions, revenue, transactions, conversions."""
    default = {"sessions": 0, "revenue": 0.0, "transactions": 0, "conversions": 0.0}
    if not GA4_AVAILABLE or not campaign_name:
        return default
    try:
        client = _get_ga4_client()
        metrics = [
            Metric(name="sessions"),
            Metric(name="purchaseRevenue"),
            Metric(name="transactions"),
            Metric(name="conversions"),
        ]
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                metrics=metrics,
                dimension_filter=_campaign_filter(campaign_name),
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ campaign kpis full failed ({e}); retrying sessions-only")
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                metrics=[Metric(name="sessions")],
                dimension_filter=_campaign_filter(campaign_name),
            ))
        if not resp.rows:
            return default
        m = resp.rows[0].metric_values
        return {
            "sessions":     _safe_int(m[0].value),
            "revenue":      _safe_float(m[1].value) if len(m) > 1 else 0.0,
            "transactions": _safe_int(m[2].value)   if len(m) > 2 else 0,
            "conversions":  _safe_float(m[3].value) if len(m) > 3 else 0.0,
        }
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_kpis failed: {e}")
        return default


def fetch_campaign_ads(
    campaign_name: str, start_d: date, end_d: date, limit: int = 10,
) -> list[dict]:
    """
    Per-ad performance within a campaign, derived from `sessionManualAdContent`
    (utm_content). Returns: [{ad_content, sessions, revenue, transactions}].

    Empty list if `utm_content` isn't tagged per ad.
    """
    if not GA4_AVAILABLE or not campaign_name:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionManualAdContent")],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_campaign_filter(campaign_name),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)],
                limit=limit * 3,  # over-fetch so we can drop "(not set)" rows
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ campaign ads query failed: {e}")
            return []

        out: list[dict] = []
        for row in resp.rows or []:
            ad_content = row.dimension_values[0].value or ""
            if not ad_content or ad_content.lower() in ("(not set)", "(direct)"):
                continue
            mv = row.metric_values
            out.append({
                "ad_content":   ad_content,
                "sessions":     _safe_int(mv[0].value),
                "revenue":      _safe_float(mv[1].value) if len(mv) > 1 else 0.0,
                "transactions": _safe_int(mv[2].value)   if len(mv) > 2 else 0,
            })
        return out[:limit]
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_ads failed: {e}")
        return []


def fetch_campaign_ad_landing_pages(
    campaign_name: str, start_d: date, end_d: date
) -> dict[str, list[dict]]:
    """
    Fetch top landing pages for each ad in a campaign from GA4.
    Returns: { ad_content: [{landing_page, sessions, revenue, transactions}] }
    """
    if not GA4_AVAILABLE or not campaign_name:
        return {}
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="sessionManualAdContent"), Dimension(name="landingPagePlusQueryString")],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_campaign_filter(campaign_name),
                limit=1000,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ landingPagePlusQueryString per ad failed ({e}); retrying with landingPage")
            try:
                resp = _ga4_report(client, RunReportRequest(
                    property=f"properties/{GA4_PROPERTY_ID}",
                    date_ranges=[_date_range(start_d, end_d)],
                    dimensions=[Dimension(name="sessionManualAdContent"), Dimension(name="landingPage")],
                    metrics=[
                        Metric(name="sessions"),
                        Metric(name="purchaseRevenue"),
                        Metric(name="transactions"),
                    ],
                    dimension_filter=_campaign_filter(campaign_name),
                    limit=1000,
                ))
            except Exception as e2:
                print(f"[Ads/GA4] ⚠ landing pages per ad query failed: {e2}")
                return {}

        out: dict[str, list[dict]] = {}
        for row in resp.rows or []:
            ad_content = row.dimension_values[0].value or ""
            page = row.dimension_values[1].value or ""
            if not ad_content or not page or page.lower() in ("(not set)", "(direct)"):
                continue
            
            page_clean = page.split("?")[0]
            mv = row.metric_values
            ad_content_key = ad_content.lower().strip()
            out.setdefault(ad_content_key, [])
            out[ad_content_key].append({
                "landing_page": page_clean,
                "sessions":     _safe_int(mv[0].value),
                "revenue":      _safe_float(mv[1].value) if len(mv) > 1 else 0.0,
                "transactions": _safe_int(mv[2].value)   if len(mv) > 2 else 0,
            })
            
        # Sort each list by sessions descending and limit to top 5
        for key in out:
            out[key].sort(key=lambda x: x["sessions"], reverse=True)
            out[key] = out[key][:5]
            
        return out
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_ad_landing_pages failed: {e}")
        return {}


def fetch_campaign_landing_pages(
    campaign_name: str, start_d: date, end_d: date, limit: int = 10,
) -> list[dict]:
    """
    Top landing pages for a campaign — used as a fallback when `utm_content`
    isn't tagged per ad. Different ads in a campaign often point to different
    landing URLs, so landing pages are a reasonable proxy for per-ad performance.

    Returns: [{landing_page, sessions, revenue, transactions}] revenue-desc.
    """
    if not GA4_AVAILABLE or not campaign_name:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="landingPagePlusQueryString")],
                metrics=[
                    Metric(name="sessions"),
                    Metric(name="purchaseRevenue"),
                    Metric(name="transactions"),
                ],
                dimension_filter=_campaign_filter(campaign_name),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)],
                limit=limit * 2,  # over-fetch so we can drop "(not set)" rows
            ))
        except Exception as e:
            # Older GA4 properties don't have landingPagePlusQueryString — fall back to landingPage
            print(f"[Ads/GA4] ⚠ landingPagePlusQueryString failed ({e}); retrying with landingPage")
            try:
                resp = _ga4_report(client, RunReportRequest(
                    property=f"properties/{GA4_PROPERTY_ID}",
                    date_ranges=[_date_range(start_d, end_d)],
                    dimensions=[Dimension(name="landingPage")],
                    metrics=[
                        Metric(name="sessions"),
                        Metric(name="purchaseRevenue"),
                        Metric(name="transactions"),
                    ],
                    dimension_filter=_campaign_filter(campaign_name),
                    order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)],
                    limit=limit * 2,
                ))
            except Exception as e2:
                print(f"[Ads/GA4] ⚠ landing pages query failed: {e2}")
                return []

        out: list[dict] = []
        for row in resp.rows or []:
            page = row.dimension_values[0].value or ""
            if not page or page.lower() in ("(not set)", "(direct)"):
                continue
            # Strip query string for display brevity; keep first ~50 chars
            page_clean = page.split("?")[0]
            mv = row.metric_values
            out.append({
                "landing_page": page_clean,
                "sessions":     _safe_int(mv[0].value),
                "revenue":      _safe_float(mv[1].value) if len(mv) > 1 else 0.0,
                "transactions": _safe_int(mv[2].value)   if len(mv) > 2 else 0,
            })
            if len(out) >= limit:
                break
        return out
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_landing_pages failed: {e}")
        return []


def fetch_campaign_top_products(
    campaign_name: str, start_d: date, end_d: date, limit: int = 10,
) -> list[dict]:
    """
    Best-selling products attributed to a single campaign.
    Returns: [{name, sku, revenue, units}] sorted by revenue desc.
    """
    if not GA4_AVAILABLE or not campaign_name:
        return []
    try:
        client = _get_ga4_client()
        try:
            resp = _ga4_report(client, RunReportRequest(
                property=f"properties/{GA4_PROPERTY_ID}",
                date_ranges=[_date_range(start_d, end_d)],
                dimensions=[Dimension(name="itemName"), Dimension(name="itemId")],
                metrics=[
                    Metric(name="itemRevenue"),
                    Metric(name="itemsPurchased"),
                ],
                dimension_filter=_campaign_filter(campaign_name),
                order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="itemRevenue"), desc=True)],
                limit=limit,
            ))
        except Exception as e:
            print(f"[Ads/GA4] ⚠ campaign top products query failed: {e}")
            return []

        out: list[dict] = []
        for row in resp.rows or []:
            dv = row.dimension_values
            mv = row.metric_values
            name = dv[0].value or "(unnamed)"
            sku  = dv[1].value if len(dv) > 1 else ""
            revenue = _safe_float(mv[0].value)
            units   = _safe_int(mv[1].value) if len(mv) > 1 else 0
            if revenue <= 0 and units <= 0:
                continue
            out.append({
                "name":    name,
                "sku":     sku,
                "revenue": round(revenue, 2),
                "units":   units,
            })
        return out
    except Exception as e:
        print(f"[Ads/GA4] ⚠ fetch_campaign_top_products failed: {e}")
        return []


# ── Shopify: ad-attributed orders ─────────────────────────────

def _utm_medium_from_landing(landing: str | None) -> str:
    """Pull ?utm_medium= from a landing_site URL (Shopify stores absolute URL or path)."""
    if not landing:
        return ""
    try:
        # landing_site is sometimes just "/?utm_source=..." — urlparse handles both
        q = urlparse(landing).query
        if not q:
            return ""
        parsed = parse_qs(q)
        med = parsed.get("utm_medium", [""])[0]
        return med.lower().strip()
    except Exception:
        return ""


def _utm_source_from_landing(landing: str | None) -> str:
    """Pull ?utm_source= from a landing_site URL."""
    if not landing:
        return ""
    try:
        q = urlparse(landing).query
        if not q:
            return ""
        return parse_qs(q).get("utm_source", [""])[0].lower().strip()
    except Exception:
        return ""


def _utm_campaign_from_landing(landing: str | None) -> str:
    """Pull ?utm_campaign= from a Shopify landing_site URL."""
    if not landing:
        return ""
    try:
        q = urlparse(landing).query
        if not q:
            return ""
        return parse_qs(q).get("utm_campaign", [""])[0].strip()
    except Exception:
        return ""


def _fetch_ad_orders_for_store(store: dict, since_iso: str, until_iso: str) -> dict:
    """Per-store fetch of ad-attributed orders; meant to run in a ThreadPool."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"

    agg = {
        "revenue": 0.0, "orders": 0, "items": 0,
        "by_medium": defaultdict(lambda: {"revenue": 0.0, "orders": 0}),
        "by_source": defaultdict(lambda: {"revenue": 0.0, "orders": 0}),
        "by_date":   defaultdict(lambda: {"revenue": 0.0, "orders": 0}),
    }

    try:
        token = get_valid_token(store_name)
    except Exception as e:
        print(f"[Ads/Shopify] ⚠ {store_name}: {e}")
        return agg

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since_iso,
        "created_at_max": until_iso,
        "limit": 250,
        "fields": "id,created_at,total_price,landing_site,referring_site,line_items",
    }

    page = 0
    while url:
        page += 1
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
        except Exception as e:
            print(f"[Ads/Shopify] ⚠ {store_name} page {page}: {e}")
            break

        orders = resp.json().get("orders", [])
        for order in orders:
            landing = order.get("landing_site")
            medium = _utm_medium_from_landing(landing)
            if medium not in PAID_UTM_MEDIUMS:
                continue
            source = _utm_source_from_landing(landing) or "other"
            revenue = _safe_float(order.get("total_price"))
            items = sum(_safe_int(li.get("quantity")) for li in (order.get("line_items") or []))
            order_date = (order.get("created_at") or "")[:10]

            agg["revenue"] += revenue
            agg["orders"] += 1
            agg["items"]  += items
            agg["by_medium"][medium]["revenue"] += revenue
            agg["by_medium"][medium]["orders"]  += 1
            agg["by_source"][source]["revenue"] += revenue
            agg["by_source"][source]["orders"]  += 1
            if order_date:
                agg["by_date"][order_date]["revenue"] += revenue
                agg["by_date"][order_date]["orders"]  += 1

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    return agg


def _fetch_ad_orders_by_campaign_for_store(store: dict, since_iso: str, until_iso: str) -> dict:
    """Group verified paid Shopify orders by utm_campaign for one store."""
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    api_version = store.get("api_version") or "2024-04"
    out: dict[str, dict] = defaultdict(lambda: {
        "revenue": 0.0,
        "orders": 0,
        "items": 0,
        "sources": defaultdict(int),
        "mediums": defaultdict(int),
        "stores": set(),
        "new_orders": 0,
        "new_revenue": 0.0,
        "returning_orders": 0,
        "returning_revenue": 0.0,
    })
    untagged = {
        "revenue": 0.0,
        "orders": 0,
        "items": 0,
        "new_orders": 0,
        "new_revenue": 0.0,
        "returning_orders": 0,
        "returning_revenue": 0.0,
    }
    daily_stats: dict[str, dict] = defaultdict(lambda: {
        "new_orders": 0,
        "new_revenue": 0.0,
        "returning_orders": 0,
        "returning_revenue": 0.0,
    })

    try:
        token = get_valid_token(store_name)
    except Exception as e:
        print(f"[Ads/Shopify] ⚠ {store_name}: {e}")
        return {"campaigns": {}, "paid_without_campaign": untagged, "daily_stats": {}}

    url = f"https://{shop_domain}/admin/api/{api_version}/orders.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    params: dict | None = {
        "status": "any",
        "financial_status": "paid,partially_paid,partially_refunded",
        "created_at_min": since_iso,
        "created_at_max": until_iso,
        "limit": 250,
        "fields": "id,created_at,total_price,landing_site,line_items,customer",
    }

    while url:
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=30)
            if resp.status_code == 429:
                time.sleep(float(resp.headers.get("Retry-After", 2)))
                continue
            resp.raise_for_status()
        except Exception as e:
            print(f"[Ads/Shopify] ⚠ {store_name} campaign attribution: {e}")
            break

        orders = resp.json().get("orders", [])
        for order in orders:
            landing = order.get("landing_site")
            medium = _utm_medium_from_landing(landing)
            if medium not in PAID_UTM_MEDIUMS:
                continue
            campaign = _utm_campaign_from_landing(landing)
            source = _utm_source_from_landing(landing) or "other"
            revenue = _safe_float(order.get("total_price"))
            items = sum(_safe_int(li.get("quantity")) for li in (order.get("line_items") or []))

            # Determine if new vs returning customer
            customer = order.get("customer")
            is_new = False
            if customer:
                order_created = order.get("created_at")
                cust_created = customer.get("created_at")
                if order_created and cust_created:
                    try:
                        def parse_dt(dt_str):
                            try:
                                return datetime.fromisoformat(dt_str)
                            except ValueError:
                                if dt_str[-3] == ":":
                                    dt_str = dt_str[:-3] + dt_str[-2:]
                                return datetime.fromisoformat(dt_str)
                        o_dt = parse_dt(order_created)
                        c_dt = parse_dt(cust_created)
                        if o_dt and c_dt:
                            if abs((o_dt - c_dt).total_seconds()) < 86400: # 1 day heuristic
                                is_new = True
                    except Exception:
                        pass

                if not is_new:
                    email = (customer.get("email") or "").strip().lower()
                    if email:
                        try:
                            import sqlite3
                            from config import settings
                            conn = sqlite3.connect(settings.DB_PATH)
                            cursor = conn.cursor()
                            cursor.execute("SELECT orders_count FROM shopify_customers WHERE email = ?", (email,))
                            row = cursor.fetchone()
                            conn.close()
                            if row and row[0] <= 1:
                                is_new = True
                        except Exception:
                            pass

            order_date = (order.get("created_at") or "")[:10]

            if not campaign:
                untagged["revenue"] += revenue
                untagged["orders"] += 1
                untagged["items"] += items
                if is_new:
                    untagged["new_orders"] += 1
                    untagged["new_revenue"] += revenue
                else:
                    untagged["returning_orders"] += 1
                    untagged["returning_revenue"] += revenue
            else:
                rec = out[campaign]
                rec["revenue"] += revenue
                rec["orders"] += 1
                rec["items"] += items
                rec["sources"][source] += 1
                rec["mediums"][medium] += 1
                rec["stores"].add(store_name)
                if is_new:
                    rec["new_orders"] += 1
                    rec["new_revenue"] += revenue
                else:
                    rec["returning_orders"] += 1
                    rec["returning_revenue"] += revenue

            if order_date:
                day_rec = daily_stats[order_date]
                if is_new:
                    day_rec["new_orders"] += 1
                    day_rec["new_revenue"] += revenue
                else:
                    day_rec["returning_orders"] += 1
                    day_rec["returning_revenue"] += revenue

        link_header = resp.headers.get("Link", "")
        url = None
        params = None
        if 'rel="next"' in link_header:
            for part in link_header.split(","):
                if 'rel="next"' in part:
                    url = part.split("<")[1].split(">")[0]
                    break
        if not orders:
            break

    campaigns = {
        name: {
            "revenue": round(v["revenue"], 2),
            "orders": v["orders"],
            "items": v["items"],
            "sources": dict(v["sources"]),
            "mediums": dict(v["mediums"]),
            "stores": sorted(v["stores"]),
            "new_orders": v["new_orders"],
            "new_revenue": round(v["new_revenue"], 2),
            "returning_orders": v["returning_orders"],
            "returning_revenue": round(v["returning_revenue"], 2),
        }
        for name, v in out.items()
    }
    untagged["revenue"] = round(untagged["revenue"], 2)
    untagged["new_revenue"] = round(untagged["new_revenue"], 2)
    untagged["returning_revenue"] = round(untagged["returning_revenue"], 2)

    daily_stats_fmt = {
        d: {
            "new_orders": v["new_orders"],
            "new_revenue": round(v["new_revenue"], 2),
            "returning_orders": v["returning_orders"],
            "returning_revenue": round(v["returning_revenue"], 2),
        }
        for d, v in daily_stats.items()
    }
    return {"campaigns": campaigns, "paid_without_campaign": untagged, "daily_stats": daily_stats_fmt}
