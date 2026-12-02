from __future__ import annotations

import argparse
import csv
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any


BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from services.ads.meta_ads_service import get_overview as get_meta_overview
from services.ads_service import (
    GA4_AVAILABLE,
    GA4_PROPERTY_ID,
    Dimension,
    Metric,
    OrderBy,
    RunReportRequest,
    _date_range,
    _ga4_report,
    _get_ga4_client,
    _paid_filter,
    _safe_float,
    _safe_int,
    fetch_ad_attributed_orders,
)


def _default_start() -> date:
    return date.today() - timedelta(days=29)


def _parse_date(value: str | None, fallback: date) -> date:
    if not value:
        return fallback
    return datetime.strptime(value, "%Y-%m-%d").date()


def _write_csv(path: Path, rows: list[dict[str, Any]], headers: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=headers, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def _money(value: Any) -> float:
    return round(_safe_float(value), 2)


def _ratio(numerator: float, denominator: float) -> float:
    return round(numerator / denominator, 2) if denominator else 0.0


def fetch_meta_rows(start_d: date, end_d: date) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    data = get_meta_overview(start_d.isoformat(), end_d.isoformat())
    rows = []
    for campaign in data.get("campaigns", []):
        spend = _money(campaign.get("spend"))
        purchases = _safe_int(campaign.get("purchases"))
        purchase_value = _money(campaign.get("purchase_value"))
        rows.append({
            "source_system": "Meta",
            "source": "meta",
            "campaign": campaign.get("name", ""),
            "spend": spend,
            "purchases": purchases,
            "orders": purchases,
            "purchase_value": purchase_value,
            "roas": _ratio(purchase_value, spend),
            "cpa": _ratio(spend, purchases),
        })

    summary = {
        "source_system": "Meta",
        "source": "meta",
        "campaign": "ALL",
        "spend": _money(data.get("total_spend")),
        "purchases": _safe_int(data.get("total_purchases")),
        "orders": _safe_int(data.get("total_purchases")),
        "purchase_value": _money(data.get("total_purchase_value")),
        "roas": _safe_float(data.get("overall_roas")),
        "cpa": _safe_float(data.get("overall_cpa")),
    }
    return rows, summary


def fetch_ga4_source_rows(start_d: date, end_d: date) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    if not GA4_AVAILABLE:
        return [], {
            "source_system": "GA4",
            "source": "all_paid_sources",
            "campaign": "ALL",
            "spend": "",
            "purchases": 0,
            "orders": 0,
            "purchase_value": 0.0,
            "roas": "",
            "cpa": "",
        }

    client = _get_ga4_client()
    resp = _ga4_report(client, RunReportRequest(
        property=f"properties/{GA4_PROPERTY_ID}",
        date_ranges=[_date_range(start_d, end_d)],
        dimensions=[Dimension(name="sessionSource")],
        metrics=[
            Metric(name="purchaseRevenue"),
            Metric(name="transactions"),
        ],
        dimension_filter=_paid_filter(),
        order_bys=[OrderBy(metric=OrderBy.MetricOrderBy(metric_name="purchaseRevenue"), desc=True)],
        limit=100,
    ))

    rows = []
    total_value = 0.0
    total_orders = 0
    for row in resp.rows or []:
        source = row.dimension_values[0].value or "Other"
        purchase_value = _money(row.metric_values[0].value)
        purchases = _safe_int(row.metric_values[1].value)
        total_value += purchase_value
        total_orders += purchases
        rows.append({
            "source_system": "GA4",
            "source": source,
            "campaign": "",
            "spend": "",
            "purchases": purchases,
            "orders": purchases,
            "purchase_value": purchase_value,
            "roas": "",
            "cpa": "",
        })

    summary = {
        "source_system": "GA4",
        "source": "all_paid_sources",
        "campaign": "ALL",
        "spend": "",
        "purchases": total_orders,
        "orders": total_orders,
        "purchase_value": round(total_value, 2),
        "roas": "",
        "cpa": "",
    }
    return rows, summary


def fetch_shopify_source_rows(start_d: date, end_d: date) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    data = fetch_ad_attributed_orders(start_d, end_d)
    rows = []
    for source, metrics in sorted(
        data.get("by_source", {}).items(),
        key=lambda item: item[1].get("revenue", 0),
        reverse=True,
    ):
        orders = _safe_int(metrics.get("orders"))
        rows.append({
            "source_system": "Shopify",
            "source": source,
            "campaign": "",
            "spend": "",
            "purchases": orders,
            "orders": orders,
            "purchase_value": _money(metrics.get("revenue")),
            "roas": "",
            "cpa": "",
        })

    summary = {
        "source_system": "Shopify",
        "source": "all_paid_sources",
        "campaign": "ALL",
        "spend": "",
        "purchases": _safe_int(data.get("orders")),
        "orders": _safe_int(data.get("orders")),
        "purchase_value": _money(data.get("revenue")),
        "roas": "",
        "cpa": "",
    }
    return rows, summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Export Meta, GA4, and Shopify paid source metrics to CSV.")
    parser.add_argument("--start", help="Start date YYYY-MM-DD. Default: 29 days ago.")
    parser.add_argument("--end", help="End date YYYY-MM-DD. Default: today.")
    parser.add_argument("--out-dir", default=str(BACKEND_DIR / "exports" / "ads_source_metrics"), help="Output directory.")
    args = parser.parse_args()

    end_d = _parse_date(args.end, date.today())
    start_d = _parse_date(args.start, _default_start())
    if start_d > end_d:
        start_d, end_d = end_d, start_d

    out_dir = Path(args.out_dir)
    suffix = f"{start_d.isoformat()}_{end_d.isoformat()}"
    headers = ["source_system", "source", "campaign", "spend", "purchases", "orders", "purchase_value", "roas", "cpa"]

    print(f"Exporting ads source metrics for {start_d.isoformat()} to {end_d.isoformat()}")

    meta_rows, meta_summary = fetch_meta_rows(start_d, end_d)
    ga4_rows, ga4_summary = fetch_ga4_source_rows(start_d, end_d)
    shopify_rows, shopify_summary = fetch_shopify_source_rows(start_d, end_d)

    files = {
        "meta": out_dir / f"meta_metrics_{suffix}.csv",
        "ga4": out_dir / f"ga4_source_metrics_{suffix}.csv",
        "shopify": out_dir / f"shopify_source_metrics_{suffix}.csv",
        "all": out_dir / f"all_source_metrics_{suffix}.csv",
        "summary": out_dir / f"ads_source_summary_{suffix}.csv",
    }

    _write_csv(files["meta"], meta_rows, headers)
    _write_csv(files["ga4"], ga4_rows, headers)
    _write_csv(files["shopify"], shopify_rows, headers)
    _write_csv(files["all"], meta_rows + ga4_rows + shopify_rows, headers)
    _write_csv(files["summary"], [meta_summary, ga4_summary, shopify_summary], headers)

    print(f"Meta rows: {len(meta_rows)} -> {files['meta']}")
    print(f"GA4 rows: {len(ga4_rows)} -> {files['ga4']}")
    print(f"Shopify rows: {len(shopify_rows)} -> {files['shopify']}")
    print(f"All source rows: {len(meta_rows) + len(ga4_rows) + len(shopify_rows)} -> {files['all']}")
    print(f"Summary rows: 3 -> {files['summary']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
