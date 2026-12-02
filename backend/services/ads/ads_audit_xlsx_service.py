from __future__ import annotations

import io
from datetime import datetime
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


TAB_CONFIG: list[dict[str, str]] = [
    {"key": "executive_summary", "tab": "Executive Summary"},
    {"key": "campaign_summary",  "tab": "Campaign Summary"},
    {"key": "underperforming",   "tab": "Underperforming"},
    {"key": "click_loss",        "tab": "Click Loss"},
    {"key": "ad_fatigue",        "tab": "Ad Fatigue"},
    {"key": "tracking_gaps",     "tab": "Tracking Gaps"},
    {"key": "utm_gaps",          "tab": "UTM Content Gaps"},
    {"key": "product_risks",     "tab": "Product Risks"},
    {"key": "international",     "tab": "International"},
    {"key": "attribution_gaps",  "tab": "Shopify Attrib Gaps"},
    {"key": "low_roas",          "tab": "Low ROAS"},
    {"key": "low_ctr",           "tab": "Low CTR"},
    {"key": "audience_problems", "tab": "Audience Problems"},
    {"key": "high_cpm_cpc",      "tab": "High CPM / CPC"},
    {"key": "landing_page",      "tab": "Landing Page Issues"},
    {"key": "revenue_gap",       "tab": "Meta-Shopify Revenue Gap"},
    {"key": "customer_acquisition", "tab": "Cust Acquisition Efficiency"},
    {"key": "action_queue",      "tab": "Executive Action Queue"},
]


def _write_rows(ws, headers: list[str], rows: list[list[Any]]) -> None:
    ws.append(headers)
    for row in rows:
        ws.append(row)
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


def _fmt_money(v: Any) -> str:
    try:
        return f"${float(v or 0):,.2f}"
    except (TypeError, ValueError):
        return "$0.00"


def _fmt_int(v: Any) -> str:
    try:
        return str(int(v or 0))
    except (TypeError, ValueError):
        return "0"


def _fmt_pct(v: Any) -> str:
    try:
        return f"{float(v or 0):.2f}%"
    except (TypeError, ValueError):
        return "0.00%"


def _fmt_float(v: Any, decimals: int = 2) -> str:
    try:
        return f"{float(v or 0):.{decimals}f}"
    except (TypeError, ValueError):
        return f"{0:.{decimals}f}"


def _filter_campaigns(audit: dict, issue_type: str) -> list[dict]:
    return [
        c for c in audit.get("campaigns", [])
        if any(i.get("type") == issue_type for i in c.get("issues", []))
    ]


def _campaign_base_cols(c: dict) -> list[Any]:
    return [
        c.get("name", ""),
        c.get("domain", ""),
        _fmt_int(c.get("meta_spend", 0)),
        _fmt_int(c.get("meta_clicks", 0)),
        _fmt_int(c.get("meta_impressions", 0)),
        _fmt_int(c.get("sessions", 0)),
        _fmt_float(c.get("meta_ctr", 0), 2),
        _fmt_float(c.get("meta_cpc", 0), 2),
        _fmt_float(c.get("meta_cpm", 0), 2),
        _fmt_float(c.get("meta_roas", 0), 2),
        _fmt_int(c.get("meta_purchases", 0)),
        _fmt_money(c.get("meta_purchase_value", 0)),
        _fmt_int(c.get("transactions", 0)),
        _fmt_money(c.get("revenue", 0)),
        _fmt_pct(c.get("conversion_rate", 0)),
        _fmt_money(c.get("shopify_attribution", {}).get("revenue", 0)),
        _fmt_int(c.get("shopify_attribution", {}).get("orders", 0)),
    ]


_CAMPAIGN_BASE_HEADERS = [
    "Campaign", "Domain", "Meta Spend", "Meta Clicks", "Meta Impressions",
    "GA4 Sessions", "CTR %", "CPC", "CPM", "ROAS",
    "Meta Purchases", "Meta Purchase Value",
    "GA4 Transactions", "GA4 Revenue", "Conv Rate %",
    "Shopify Revenue", "Shopify Orders",
]


def _build_executive_summary(audit: dict) -> tuple[list[str], list[list[Any]]]:
    s = audit.get("summary", {})
    rows: list[list[Any]] = [
        ["Total Campaigns", _fmt_int(s.get("total_campaigns", 0))],
        ["Total Meta Spend", _fmt_money(s.get("total_meta_spend", 0))],
        ["", ""],
        ["Metric", "Count"],
        ["Underperforming", _fmt_int(s.get("underperforming_count", 0))],
        ["GA4 Tracking Gap", _fmt_int(s.get("ga4_tracking_gap_count", 0))],
        ["Missing Tracking", _fmt_int(s.get("missing_tracking_count", 0))],
        ["Shopify Attrib Gap", _fmt_int(s.get("shopify_attribution_gap_count", 0))],
        ["UTM Content Gap", _fmt_int(s.get("utm_content_gap_count", 0))],
        ["Product Risk", _fmt_int(s.get("product_availability_risk_count", 0))],
        ["International", _fmt_int(s.get("international_campaigns_count", 0))],
        ["Click Loss", _fmt_int(s.get("click_loss_count", 0))],
        ["Attribution Gap", _fmt_int(s.get("attribution_gap_count", 0))],
        ["Missing GA4 Tracking", _fmt_int(s.get("missing_ga4_tracking_count", 0))],
        ["Ad Fatigue", _fmt_int(s.get("ad_fatigue_count", 0))],
        ["Broken Landing Page", _fmt_int(s.get("broken_landing_page_count", 0))],
        ["Low ROAS", _fmt_int(s.get("low_roas_count", 0))],
        ["Low CTR", _fmt_int(s.get("low_ctr_count", 0))],
        ["Audience Mismatch", _fmt_int(s.get("audience_mismatch_count", 0))],
        ["High CPM", _fmt_int(s.get("high_cpm_count", 0))],
        ["High CPC", _fmt_int(s.get("high_cpc_count", 0))],
        ["Meta-Shopify Revenue Gap", _fmt_int(s.get("meta_shopify_revenue_gap_count", 0))],
        ["Rising CAC Gaps", _fmt_int(s.get("rising_cac_count", 0))],
        ["Declining New Cust Rate Gaps", _fmt_int(s.get("declining_new_customer_rate_count", 0))],
        ["Low NC-ROAS Gaps", _fmt_int(s.get("low_nc_roas_count", 0))],
        ["", ""],
        ["Generated At", audit.get("generated_at", "")],
    ]
    return ["Metric", "Value"], rows


def _build_campaign_summary(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in audit.get("campaigns", []):
        critical = sum(1 for i in c.get("issues", []) if i["severity"] == "critical")
        warning = sum(1 for i in c.get("issues", []) if i["severity"] == "warning")
        rows.append([
            * _campaign_base_cols(c),
            _fmt_int(critical),
            _fmt_int(warning),
        ])
    return _CAMPAIGN_BASE_HEADERS + ["Critical Issues", "Warnings"], rows


def _build_underperforming(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "underperforming"):
        rows.append(_campaign_base_cols(c))
    return _CAMPAIGN_BASE_HEADERS, rows


def _build_click_loss(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "click_loss"):
        rows.append(_campaign_base_cols(c))
    return _CAMPAIGN_BASE_HEADERS, rows


def _build_ad_fatigue(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "ad_fatigue"):
        rows.append([
            c.get("name", ""),
            _fmt_float(c.get("meta_frequency", 0), 2),
            _fmt_float(c.get("meta_ctr", 0), 2),
            _fmt_int(c.get("meta_impressions", 0)),
            _fmt_int(c.get("meta_clicks", 0)),
        ])
    return ["Campaign", "Frequency", "CTR %", "Impressions", "Clicks"], rows


def _build_tracking_gaps(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "ga4_tracking_gap"):
        rows.append([
            c.get("name", ""),
            _fmt_int(c.get("meta_clicks", 0)),
            _fmt_int(c.get("meta_spend", 0)),
            _fmt_int(c.get("sessions", 0)),
        ])
    return ["Campaign", "Meta Clicks", "Meta Spend", "GA4 Sessions"], rows


def _build_utm_gaps(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "utm_content_gap"):
        rows.append([
            c.get("name", ""),
            c.get("domain", ""),
            "No" if not c.get("utm_content_tagged") else "Yes",
        ])
    return ["Campaign", "Domain", "UTM Content Tagged"], rows


def _build_product_risks(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    seen: set[str] = set()
    for c in audit.get("campaigns", []):
        for pr in c.get("product_risks", []):
            sku = pr.get("sku", "") or pr.get("name", "")
            if sku in seen:
                continue
            seen.add(sku)
            rows.append([
                c.get("name", ""),
                pr.get("name", ""),
                pr.get("sku", ""),
                pr.get("reason", ""),
                pr.get("store", ""),
                _fmt_money(pr.get("revenue", 0)),
                _fmt_int(pr.get("units", 0)),
            ])
    return ["Campaign", "Product", "SKU", "Risk Reason", "Store", "Revenue", "Units"], rows


def _build_international(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in audit.get("campaigns", []):
        ib = c.get("international_breakdown", [])
        if not ib:
            continue
        for row in ib:
            rows.append([
                c.get("name", ""),
                row.get("country", ""),
                _fmt_int(row.get("sessions", 0)),
            ])
    return ["Campaign", "Country", "Sessions"], rows


def _build_attribution_gaps(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "shopify_attribution_gap"):
        gap = c.get("shopify_attribution", {})
        rows.append([
            c.get("name", ""),
            _fmt_money(c.get("revenue", 0)),
            _fmt_money(gap.get("revenue", 0)),
            _fmt_int(gap.get("orders", 0)),
            _fmt_int(c.get("transactions", 0)),
        ])
    return ["Campaign", "GA4 Revenue", "Shopify Revenue", "Shopify Orders", "GA4 Transactions"], rows


def _build_low_roas(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "low_roas"):
        rows.append([
            c.get("name", ""),
            _fmt_float(c.get("meta_roas", 0), 2),
            _fmt_money(c.get("meta_spend", 0)),
            _fmt_money(c.get("meta_purchase_value", 0)),
            _fmt_money(c.get("revenue", 0)),
        ])
    return ["Campaign", "ROAS", "Meta Spend", "Meta Purchase Value", "GA4 Revenue"], rows


def _build_low_ctr(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "low_ctr"):
        rows.append([
            c.get("name", ""),
            _fmt_pct(c.get("meta_ctr", 0)),
            _fmt_int(c.get("meta_impressions", 0)),
            _fmt_int(c.get("meta_clicks", 0)),
        ])
    return ["Campaign", "CTR %", "Impressions", "Clicks"], rows


def _build_audience_problems(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "audience_mismatch"):
        rows.append([
            c.get("name", ""),
            _fmt_int(c.get("meta_clicks", 0)),
            _fmt_int(c.get("meta_purchases", 0)),
            _fmt_money(c.get("meta_spend", 0)),
        ])
    return ["Campaign", "Meta Clicks", "Meta Purchases", "Meta Spend"], rows


def _build_high_cpm_cpc(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "high_cpm_saturation"):
        rows.append([
            c.get("name", ""),
            _fmt_float(c.get("meta_cpm", 0), 2),
            _fmt_float(c.get("meta_cpc", 0), 2),
            _fmt_money(c.get("meta_spend", 0)),
        ])
    return ["Campaign", "CPM", "CPC", "Spend"], rows


def _build_landing_page(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "broken_landing_page"):
        for lp in c.get("landing_pages", []):
            rows.append([c.get("name", ""), lp])
    return ["Campaign", "Landing Page"], rows


def _build_revenue_gap(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in _filter_campaigns(audit, "meta_shopify_revenue_gap"):
        rows.append([
            c.get("name", ""),
            _fmt_money(c.get("meta_purchase_value", 0)),
            _fmt_money(c.get("shopify_attribution", {}).get("revenue", 0)),
        ])
    return ["Campaign", "Meta Purchase Value", "Shopify Revenue"], rows


def _build_customer_acquisition(audit: dict) -> tuple[list[str], list[list[Any]]]:
    ca = audit.get("customer_acquisition", {})
    rows: list[list[Any]] = []
    trend = ca.get("trend", [])
    for entry in trend:
        rows.append([
            entry.get("date", ""),
            _fmt_money(entry.get("meta_spend", 0)),
            _fmt_int(entry.get("new_customers", 0)),
            _fmt_money(entry.get("new_customer_revenue", 0)),
            _fmt_int(entry.get("returning_customers", 0)),
            _fmt_money(entry.get("returning_customer_revenue", 0)),
            _fmt_money(entry.get("cac", 0)),
            _fmt_float(entry.get("nc_roas", 0), 2),
            _fmt_pct(entry.get("new_customer_rate", 0)),
        ])
    
    rows.append(["", "", "", "", "", "", "", "", ""])
    rows.append(["Campaign Breakdown", "", "", "", "", "", "", "", ""])
    rows.append(["Campaign", "Meta Spend", "New Customers", "New Customer Revenue", "Returning Customers", "Returning Customer Revenue", "CAC", "NC-ROAS", "New Customer Rate %"])
    
    for c in audit.get("campaigns", []):
        rows.append([
            c.get("name", ""),
            _fmt_money(c.get("meta_spend", 0)),
            _fmt_int(c.get("new_customers", 0)),
            _fmt_money(c.get("new_customer_revenue", 0)),
            _fmt_int(c.get("returning_customers", 0)),
            _fmt_money(c.get("returning_customer_revenue", 0)),
            _fmt_money(c.get("cac", 0)),
            _fmt_float(c.get("nc_roas", 0), 2),
            _fmt_pct(c.get("new_customer_rate", 0)),
        ])
        
    return ["Date", "Meta Spend", "New Customers", "New Customer Revenue", "Returning Customers", "Returning Customer Revenue", "CAC", "NC-ROAS", "New Customer Rate %"], rows


def _build_action_queue(audit: dict) -> tuple[list[str], list[list[Any]]]:
    rows: list[list[Any]] = []
    for c in audit.get("campaigns", []):
        for issue in c.get("issues", []):
            rows.append([
                c.get("name", ""),
                issue.get("severity", ""),
                issue.get("type", ""),
                issue.get("source", ""),
                issue.get("description", ""),
                issue.get("recommendation", ""),
            ])
    rows.sort(key=lambda r: (0 if r[1] == "critical" else 1 if r[1] == "warning" else 2, r[0]))
    return ["Campaign", "Severity", "Issue Type", "Source", "Description", "Recommendation"], rows


_BUILDERS: dict[str, callable] = {
    "executive_summary": _build_executive_summary,
    "campaign_summary":  _build_campaign_summary,
    "underperforming":   _build_underperforming,
    "click_loss":        _build_click_loss,
    "ad_fatigue":        _build_ad_fatigue,
    "tracking_gaps":     _build_tracking_gaps,
    "utm_gaps":          _build_utm_gaps,
    "product_risks":     _build_product_risks,
    "international":     _build_international,
    "attribution_gaps":  _build_attribution_gaps,
    "low_roas":          _build_low_roas,
    "low_ctr":           _build_low_ctr,
    "audience_problems": _build_audience_problems,
    "high_cpm_cpc":      _build_high_cpm_cpc,
    "landing_page":      _build_landing_page,
    "revenue_gap":       _build_revenue_gap,
    "customer_acquisition": _build_customer_acquisition,
    "action_queue":      _build_action_queue,
}


def build_ads_audit_xlsx(audit: dict) -> bytes:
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
