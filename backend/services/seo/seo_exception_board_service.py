from __future__ import annotations

import io
from datetime import datetime
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from redis_cache import cache_get


TAB_CONFIG: list[dict[str, str]] = [
    {"key": "executive_summary", "tab": "Executive Summary"},
    {"key": "traffic_leaks",     "tab": "Traffic Leaks"},
    {"key": "declining_pages",   "tab": "Losing Rankings"},
    {"key": "low_engagement",    "tab": "Low Engagement"},
    {"key": "high_bounce",       "tab": "High Bounce Pages"},
    {"key": "low_atc_products",  "tab": "Low ATC Products"},
    {"key": "pages_404",         "tab": "404 Error Pages"},
    {"key": "out_of_stock",      "tab": "OOS Ranked Products"},
    {"key": "dead_collections",  "tab": "Dead Collections"},
    {"key": "collection_health", "tab": "Collection Health"},
    {"key": "international",     "tab": "International Waste"},
    {"key": "blog_performance",  "tab": "Blog Performance"},
    {"key": "device_breakdown",  "tab": "Device Breakdown"},
    {"key": "cart_abandonment",  "tab": "Cart Abandonment"},
    {"key": "new_vs_returning",  "tab": "New vs Returning"},
    {"key": "page_issues",       "tab": "Page Issue Report"},
    {"key": "action_queue",      "tab": "Executive Action Queue"},
]


def _write_headers(ws, headers: list[str]) -> None:
    ws.append(headers)
    header_fill = PatternFill("solid", fgColor="1F2937")
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    for col in ws.columns:
        max_len = max(len(str(cell.value or "")) for cell in col)
        ws.column_dimensions[get_column_letter(col[0].column)].width = min(max(max_len + 2, 12), 48)


def _write_rows(ws, headers: list[str], rows: list[list[Any]]) -> None:
    _write_headers(ws, headers)
    for row in rows:
        ws.append(row)


def _fmt_money(v: Any) -> str:
    try:
        return f"${float(v or 0):,.2f}"
    except (TypeError, ValueError):
        return "$0.00"


def _fmt_pct(v: Any) -> str:
    try:
        return f"{float(v or 0):.1f}%"
    except (TypeError, ValueError):
        return "0.0%"


def _fmt_int(v: Any) -> str:
    try:
        return str(int(v or 0))
    except (TypeError, ValueError):
        return "0"


def _safe_str(v: Any) -> str:
    return str(v or "")


def _safe_float(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


# ── Tab builders ──────────────────────────────────────────────────────────────


def _build_executive_summary(audit: dict) -> tuple[list[str], list[list[Any]]]:
    s = audit.get("summary", {})
    rows: list[list[Any]] = [
        ["Health Score", _fmt_int(audit.get("health_score", 0))],
        ["", ""],
        ["Metric", "Count"],
        ["404 Errors", _fmt_int(s.get("pages_404_count", 0))],
        ["Traffic Leaks", _fmt_int(s.get("traffic_leaks_count", 0))],
        ["Revenue Leak Estimate", _fmt_money(s.get("traffic_leaks_est_recovery", 0))],
        ["Losing Rankings", _fmt_int(s.get("declining_pages_count", 0))],
        ["Low Engagement Pages", _fmt_int(s.get("low_engagement_count", 0))],
        ["High Bounce Pages", _fmt_int(s.get("high_bounce_count", 0))],
        ["Low ATC Products", _fmt_int(s.get("low_atc_count", 0))],
        ["Dead Collections", _fmt_int(s.get("zero_collection_count", 0))],
        ["OOS Ranked Products", _fmt_int(s.get("oos_ranked_count", 0))],
        ["Zero Traffic Products", _fmt_int(s.get("zero_traffic_prod_count", 0))],
        ["International Waste Countries", _fmt_int(s.get("intl_waste_count", 0))],
        ["Single-Page Sessions", _fmt_int(s.get("single_page_count", 0))],
        ["Cart Abandonment Rate", _fmt_pct(s.get("cart_abandonment_pct", 0))],
        ["Mobile Gap", _fmt_pct(s.get("mobile_gap_pct", 0))],
        ["YoY Trend", _safe_str(s.get("yoy_trend", "unknown"))],
        ["YoY Change", _fmt_pct(s.get("yoy_pct_change", 0))],
        ["", ""],
        ["Site Avg Conv Rate", _fmt_pct(audit.get("site_avg_conv_rate", 0))],
        ["Site Avg AOV", _fmt_money(audit.get("site_avg_aov", 0))],
    ]
    return ["Metric", "Value"], rows


def _build_traffic_leaks(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("traffic_leaks", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _fmt_money(item.get("estimated_revenue_recovery", 0)),
        ])
    return ["URL", "Sessions", "Estimated Revenue Recovery"], rows


def _build_declining_pages(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("declining_pages", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _fmt_pct(item.get("sessions_change_pct", None)),
        ])
    return ["URL", "Sessions", "Change %"], rows


def _build_low_engagement(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("low_engagement", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _safe_str(f'{item.get("avg_duration_s", 0)}s'),
        ])
    return ["URL", "Sessions", "Avg Duration"], rows


def _build_high_bounce(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("high_bounce_pages", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _fmt_pct(item.get("bounce_rate", 0)),
        ])
    return ["URL", "Sessions", "Bounce Rate"], rows


def _build_low_atc(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("low_atc_products", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _fmt_pct(item.get("atc_rate", 0)),
        ])
    return ["URL", "Sessions", "ATC Rate"], rows


def _build_404(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("pages_404", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            item.get("referrer", ""),
        ])
    return ["URL", "Sessions", "Referrer"], rows


def _build_oos(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("out_of_stock_ranked", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            item.get("title", ""),
            _safe_str(item.get("inventory", "?")),
        ])
    return ["URL", "Sessions", "Title", "Inventory"], rows


def _build_dead_collections(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("collection_dead_zones", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            item.get("status", "critical"),
        ])
    return ["URL", "Sessions", "Status"], rows


def _build_collection_health(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("collection_health", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _fmt_money(item.get("revenue", 0)),
            _fmt_pct(item.get("conv_rate", 0)),
            item.get("status", ""),
        ])
    return ["URL", "Sessions", "Revenue", "Conv Rate", "Status"], rows


def _build_international(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("international", []):
        rows.append([
            item.get("country", ""),
            _fmt_int(item.get("sessions", 0)),
            _fmt_pct(item.get("conv_rate", 0)),
            _fmt_money(item.get("revenue", 0)),
        ])
    return ["Country", "Sessions", "Conv Rate", "Revenue"], rows


def _build_blog_performance(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for item in audit.get("blog_performance", []):
        rows.append([
            item.get("url", ""),
            _fmt_int(item.get("sessions", 0)),
            _safe_str(f'{item.get("avg_duration_s", 0)}s'),
            item.get("tier", ""),
        ])
    return ["URL", "Sessions", "Avg Duration", "Tier"], rows


def _build_device_breakdown(audit: dict) -> tuple[list[str], list[list[Any]]]:
    d = audit.get("device_breakdown", {})
    mg = audit.get("mobile_gap", {})
    rows: list[list[Any]] = [
        ["Desktop Sessions", _fmt_int(d.get("desktop", {}).get("sessions", 0))],
        ["Desktop Conv Rate", _fmt_pct(d.get("desktop", {}).get("conv_rate", 0))],
        ["Mobile Sessions", _fmt_int(d.get("mobile", {}).get("sessions", 0))],
        ["Mobile Conv Rate", _fmt_pct(d.get("mobile", {}).get("conv_rate", 0))],
        ["Tablet Sessions", _fmt_int(d.get("tablet", {}).get("sessions", 0))],
        ["Tablet Conv Rate", _fmt_pct(d.get("tablet", {}).get("conv_rate", 0))],
        ["", ""],
        ["Mobile Gap %", _fmt_pct(mg.get("gap_pct", 0))],
    ]
    return ["Metric", "Value"], rows


def _build_cart_abandonment(audit: dict) -> tuple[list[str], list[list[Any]]]:
    ca = audit.get("cart_abandonment", {})
    rows: list[list[Any]] = [
        ["Abandonment Rate", _fmt_pct(ca.get("abandonment_rate_pct", 0))],
        ["Cart Viewers", _fmt_int(ca.get("cart_viewers", 0))],
        ["Abandoned Carts", _fmt_int(ca.get("abandoned_carts", 0))],
        ["Recovered Carts", _fmt_int(ca.get("recovered_carts", 0))],
    ]
    return ["Metric", "Value"], rows


def _build_new_vs_returning(audit: dict) -> tuple[list[str], list[list[Any]]]:
    nr = audit.get("new_vs_returning", {})
    rows: list[list[Any]] = [
        ["New Users", _fmt_int(nr.get("new_users", 0))],
        ["Returning Users", _fmt_int(nr.get("returning_users", 0))],
        ["New User Rate", _fmt_pct(nr.get("new_user_rate", 0))],
        ["Returning User Rate", _fmt_pct(nr.get("returning_user_rate", 0))],
    ]
    return ["Metric", "Value"], rows


def _build_page_issues(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for page in audit.get("page_issue_report", []):
        issue_labels = ", ".join(i.get("label", "") for i in page.get("issues", []))
        rows.append([
            page.get("url", ""),
            _fmt_int(page.get("sessions", 0)),
            _fmt_int(page.get("issue_count", 0)),
            "Yes" if page.get("has_critical") else "",
            _safe_str(page.get("title", "")),
            issue_labels,
        ])
    return ["URL", "Sessions", "Issue Count", "Has Critical", "Title", "Issues"], rows


def _build_action_queue(audit: dict) -> tuple[list[str], list[list[Any]]]:
    """
    Flatten all issues from the audit into a single ranked action queue.
    Prioritises critical pages first, then by session volume descending.
    """
    rows: list[list[Any]] = []
    seen: set[str] = set()

    for page in audit.get("page_issue_report", []):
        url = page.get("url", "")
        if url in seen:
            continue
        seen.add(url)
        for issue in page.get("issues", []):
            rows.append([
                url,
                issue.get("label", ""),
                issue.get("severity", ""),
                _fmt_int(page.get("sessions", 0)),
                issue.get("detail", ""),
                issue.get("fix", ""),
                _safe_str(page.get("title", "")),
            ])
    # Sort: critical first, then by sessions descending
    rows.sort(key=lambda r: (0 if r[2] == "critical" else 1, -_safe_float(r[3])))
    return ["URL", "Issue", "Severity", "Sessions", "Detail", "Recommended Fix", "Title"], rows


# ── Builders ──────────────────────────────────────────────────────────────────

_BUILDERS: dict[str, callable] = {
    "executive_summary": _build_executive_summary,
    "traffic_leaks":     _build_traffic_leaks,
    "declining_pages":   _build_declining_pages,
    "low_engagement":    _build_low_engagement,
    "high_bounce":       _build_high_bounce,
    "low_atc_products":  _build_low_atc,
    "pages_404":         _build_404,
    "out_of_stock":      _build_oos,
    "dead_collections":  _build_dead_collections,
    "collection_health": _build_collection_health,
    "international":     _build_international,
    "blog_performance":  _build_blog_performance,
    "device_breakdown":  _build_device_breakdown,
    "cart_abandonment":  _build_cart_abandonment,
    "new_vs_returning":  _build_new_vs_returning,
    "page_issues":       _build_page_issues,
    "action_queue":      _build_action_queue,
}


def build_organic_audit_xlsx(audit: dict) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)

    for cfg in TAB_CONFIG:
        key = cfg["key"]
        builder = _BUILDERS.get(key)
        if not builder:
            continue
        headers, rows = builder(audit)
        if not headers:
            continue
        title = cfg["tab"].replace("/", "-").replace("\\", "-").replace("[", "(").replace("]", ")").replace("*", "-").replace("?", "")[:31]
        ws = wb.create_sheet(title)
        _write_rows(ws, headers, rows)

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
