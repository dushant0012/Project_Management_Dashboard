# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations
"""
Listing AI Audit Service — vendor-level analysis + AI insights.

Data source: app.db → vendor_audit_data table
"""

import json
import sqlite3
import re
from typing import Any

from config import settings
from database import get_db

SIZE_TAGS = {"xs", "s", "m", "l", "xl", "xxl", "0", "2", "4", "6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "26", "28", "30", "one size", "os"}
OCCASION_TAGS = {"wedding", "prom", "cocktail", "formal", "bridesmaid", "evening", "ball", "gala", "party", "homecoming", "sweet sixteen", "pageant", "quinceanera", "communion", "military", "graduation", "red carpet", "black tie", "casual", "day", "work", "travel", "vacation", "beach", "resort", "holiday", "christmas", "new year", "valentine", "halloween", "mother of the bride", "mob", "mother of the groom", "flower girl", "engagement", "rehearsal"}


def _sales_col(days: int) -> str:
    if days <= 1:
        return "units_sold_24h"
    elif days <= 7:
        return "units_sold_7d"
    elif days <= 30:
        return "units_sold_30d"
    elif days <= 90:
        return "units_sold_90d"
    return "units_sold_180d"

_openai_client = None


def _get_openai():
    global _openai_client
    if _openai_client is None:
        from openai import OpenAI
        _openai_client = OpenAI(api_key=settings.OPENAI_API_KEY)
    return _openai_client


def _call_ai(system_prompt: str, user_prompt: str, skip: bool = False) -> dict[str, Any]:
    if skip:
        return {}
    client = _get_openai()
    resp = client.chat.completions.create(
        model=settings.OPENAI_MODEL,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.3,
        response_format={"type": "json_object"},
        max_tokens=3000,
    )
    text = resp.choices[0].message.content or "{}"
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {"raw": text}


# ─────────────────────────────────────────────────────────────
#  Shared: vendor-level aggregation query
# ─────────────────────────────────────────────────────────────

def _get_vendor_data() -> list[dict]:
    with get_db() as conn:
        rows = conn.execute("""
            SELECT
                vendor,
                COUNT(*)                                                          AS total_styles,
                COALESCE(SUM(total_inventory), 0)                                 AS total_inventory,
                COALESCE(SUM(units_sold_30d), 0)                                  AS total_sold_30d,
                COALESCE(SUM(units_sold_7d), 0)                                   AS total_sold_7d,
                COALESCE(SUM(units_sold_24h), 0)                                  AS total_sold_24h,
                COALESCE(SUM(units_sold_90d), 0)                                  AS total_sold_90d,
                COALESCE(SUM(units_sold_180d), 0)                                 AS total_sold_180d,
                SUM(CASE WHEN total_inventory = 0 OR total_inventory IS NULL
                         THEN 1 ELSE 0 END)                                       AS zero_inv_count,
                SUM(CASE WHEN units_sold_180d = 0 AND total_inventory > 0
                         AND COALESCE(julianday('now') - julianday(created_at), 181) > 180
                         THEN 1 ELSE 0 END)                                       AS dead_stock_count,
                SUM(CASE WHEN tdo_product_id IS NOT NULL AND tdo_product_id != ''
                         THEN 1 ELSE 0 END)                                       AS tdo_count,
                SUM(CASE WHEN wdo_product_id IS NOT NULL AND wdo_product_id != ''
                         THEN 1 ELSE 0 END)                                       AS wdo_count,
                SUM(CASE WHEN kos_product_id IS NOT NULL AND kos_product_id != ''
                         THEN 1 ELSE 0 END)                                       AS kos_count,
                SUM(CASE WHEN im_product_id IS NOT NULL AND im_product_id != ''
                         THEN 1 ELSE 0 END)                                       AS im_count,
                SUM(CASE WHEN tags IS NULL OR TRIM(tags) = ''
                         THEN 1 ELSE 0 END)                                       AS untagged_count,
                SUM(CASE WHEN tags IS NOT NULL AND TRIM(tags) != ''
                         AND LENGTH(tags) - LENGTH(REPLACE(tags, ',', '')) < 5
                         THEN 1 ELSE 0 END)                                       AS under_tagged_count,
                MAX(DATE(created_at))                                             AS last_listing_date
            FROM vendor_audit_data
            WHERE tdo_product_id IS NOT NULL AND tdo_product_id != ''
              AND vendor IS NOT NULL AND vendor != ''
            GROUP BY vendor
            ORDER BY total_styles DESC
        """).fetchall()

    result = []
    for r in rows:
        total = r["total_styles"]
        tdo = r["tdo_count"]
        wdo = r["wdo_count"]
        kos = r["kos_count"]
        im = r["im_count"]

        missing_by_store = {}
        if tdo < total: missing_by_store["tdo"] = total - tdo
        if wdo < total: missing_by_store["wdo"] = total - wdo
        if kos < total: missing_by_store["kos"] = total - kos
        if im < total: missing_by_store["im"] = total - im

        from datetime import datetime
        last_date = r["last_listing_date"]
        days_since = None
        if last_date:
            try:
                diff = datetime.now() - datetime.strptime(last_date, "%Y-%m-%d")
                days_since = diff.days
            except Exception:
                pass

        result.append({
            "vendor": r["vendor"],
            "total_styles": total,
            "total_inventory": r["total_inventory"],
            "total_sold_30d": r["total_sold_30d"],
            "total_sold_7d": r["total_sold_7d"],
            "total_sold_24h": r["total_sold_24h"],
            "total_returned_30d": 0, # not collected currently
            "total_pageviews_30d": 0,
            "zero_inv_count": r["zero_inv_count"],
            "dead_stock_count": r["dead_stock_count"],
            "store_counts": {"tdo": tdo, "wdo": wdo, "kos": kos, "im": im},
            "missing_by_store": missing_by_store,
            "untagged_count": r["untagged_count"],
            "under_tagged_count": r["under_tagged_count"],
            "last_listing_date": last_date,
            "days_since_listing": days_since
        })
    return result


# ─────────────────────────────────────────────────────────────
#  Audit 1: Inventory vs Sales — Dynamic Window + Velocity Tiers
# ─────────────────────────────────────────────────────────────

def audit_inventory_sales(days: int = 180, skip_ai: bool = False) -> dict[str, Any]:
    sales_col = _sales_col(days)
    with get_db() as conn:
        products = conn.execute(f"""
            SELECT vendor, style, total_inventory,
                   units_sold_30d, units_sold_90d, units_sold_180d,
                   {sales_col} AS units_sold_window,
                   price, compare_at_price, tags, tdo_description, variants_json,
                   created_at
            FROM vendor_audit_data
            WHERE tdo_product_id IS NOT NULL AND tdo_product_id != ''
              AND vendor IS NOT NULL AND vendor != ''
        """).fetchall()

    SIZE_TAGS_LOCAL = {"xs", "s", "m", "l", "xl", "xxl", "0", "2", "4", "6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "26", "28", "30", "one size", "os"}

    vendor_data = {}
    for p in products:
        v = p["vendor"]
        if v not in vendor_data:
            vendor_data[v] = {"styles": 0, "total_inventory": 0, "dead_stock": 0, "active": 0, "slow": 0, "stale": 0, "dead": 0,
                              "price_sum": 0.0, "price_count": 0, "compare_at_count": 0,
                              "tag_count_sum": 0, "desc_length_sum": 0, "desc_count": 0,
                              "zero_variant_count": 0, "under_5_tags_count": 0}

        vendor_data[v]["styles"] += 1
        inv = p["total_inventory"] or 0
        vendor_data[v]["total_inventory"] += inv

        s30 = p["units_sold_30d"] or 0
        s90 = p["units_sold_90d"] or 0
        s180 = p["units_sold_180d"] or 0
        s_window = p["units_sold_window"] or 0

        try:
            pr = float(p["price"]) if p["price"] is not None else None
            if pr is not None and pr > 0:
                vendor_data[v]["price_sum"] += pr
                vendor_data[v]["price_count"] += 1
        except (ValueError, TypeError):
            pass

        try:
            cap = float(p["compare_at_price"]) if p["compare_at_price"] is not None else None
            if cap is not None and cap > 0:
                vendor_data[v]["compare_at_count"] += 1
        except (ValueError, TypeError):
            pass

        tags_raw = p["tags"] or ""
        tag_set = set(t.strip().lower() for t in tags_raw.split(",") if t.strip())
        tc = len(tag_set)
        vendor_data[v]["tag_count_sum"] += tc
        if tc > 0 and tc < 5:
            vendor_data[v]["under_5_tags_count"] += 1

        desc = p["tdo_description"] or ""
        if desc:
            vendor_data[v]["desc_length_sum"] += len(desc)
            vendor_data[v]["desc_count"] += 1

        try:
            variants = json.loads(p["variants_json"]) if p["variants_json"] else []
        except (json.JSONDecodeError, TypeError):
            variants = []
        if len(variants) == 0 or (len(variants) == 1 and not variants[0].get("sku")):
            vendor_data[v]["zero_variant_count"] += 1

        age = 0
        try:
            from datetime import datetime
            age = (datetime.now() - datetime.strptime(p["created_at"][:10], "%Y-%m-%d")).days
        except: pass

        if s_window > 0:
            vendor_data[v]["active"] += 1
        elif s30 > 0:
            vendor_data[v]["slow"] += 1
        elif s90 > 0:
            vendor_data[v]["stale"] += 1
        elif s180 > 0:
            vendor_data[v]["stale"] += 1

        if inv > 0 and s_window == 0 and age > days:
            vendor_data[v]["dead"] += 1
            vendor_data[v]["dead_stock"] += 1

    # Inject accurate multi-store Dead Stock data
    dead_stock_breakdown = {}
    with get_db() as conn:
        ds_rows = conn.execute("SELECT store_name, brand_vendor, dead_products, total_products_in_store FROM dead_stock_brands WHERE window_days = ?", (days,)).fetchall()
        for r in ds_rows:
            bv = r["brand_vendor"]
            if not bv:
                continue
            if bv not in dead_stock_breakdown:
                dead_stock_breakdown[bv] = []
            if r["dead_products"] > 0:
                dead_stock_breakdown[bv].append(f"{r['store_name']}: {r['dead_products']}")
            
            if bv not in vendor_data:
                vendor_data[bv] = {
                    "styles": 0, "total_inventory": 0, "dead_stock": 0, "active": 0, "slow": 0, "stale": 0, "dead": 0,
                    "price_sum": 0.0, "price_count": 0, "compare_at_count": 0,
                    "tag_count_sum": 0, "desc_length_sum": 0, "desc_count": 0,
                    "zero_variant_count": 0, "under_5_tags_count": 0,
                    "is_external_store_only": True
                }
            
            if "true_dead_stock" not in vendor_data[bv]:
                vendor_data[bv]["true_dead_stock"] = 0
            vendor_data[bv]["true_dead_stock"] += r["dead_products"]
            vendor_data[bv]["dead"] += r["dead_products"]
            
            # Keep styles count as the max total products in store
            vendor_data[bv]["styles"] = max(vendor_data[bv]["styles"], r["total_products_in_store"] or 0)

        # Retrieve summed inventory for external-only vendors from dead_stock_products
        inv_rows = conn.execute("SELECT brand_vendor, sum(inventory) FROM dead_stock_products WHERE window_days = ? GROUP BY brand_vendor", (days,)).fetchall()
        for r in inv_rows:
            bv = r[0]
            inv_sum = r[1] or 0
            if bv in vendor_data and (vendor_data[bv].get("is_external_store_only") or vendor_data[bv]["total_inventory"] == 0):
                vendor_data[bv]["total_inventory"] = inv_sum

    for v, d in vendor_data.items():
        if "true_dead_stock" in d:
            d["dead_stock"] = d["true_dead_stock"] # Override with exact multi-store count

    issues = []
    for v, d in vendor_data.items():
        if d["dead_stock"] < 4:
            continue
        vendor_issues = []
        sev = "high"
        if d["total_inventory"] <= 0:
            sev = "critical"
            vendor_issues.append("Zero total inventory")
            
        breakdown_str = ", ".join(dead_stock_breakdown.get(v, []))
        if breakdown_str:
            vendor_issues.append(f"{d['dead_stock']} styles are dead stock across stores ({breakdown_str})")
        else:
            vendor_issues.append(f"{d['dead_stock']} styles are dead stock (zero sales in {days}d with inventory > 21 days old)")

        total = d["active"] + d["slow"] + d["stale"] + d["dead"]
        if total == 0: continue
        vendor_issues.append(f"Velocity: {d['active']} active, {d['slow']} slow, {d['stale']} stale, {d['dead']} dead")

        issues.append({
            "vendor": v,
            "total_styles": d["styles"],
            "total_inventory": d["total_inventory"],
            "dead_stock_count": d["dead_stock"],
            "dead_stock_breakdown": breakdown_str,
            "dead_stock_breakdown_dict": dead_stock_breakdown.get(v, []),
            "velocity": {"active": d["active"], "slow": d["slow"], "stale": d["stale"], "dead": d["dead"]},
            "issues": vendor_issues,
            "severity": sev,
        })

    impact_metrics = {
        "total_vendors_analysed": len(vendor_data),
        "vendors_with_dead_stock": len(issues),
        "total_dead_stock_styles": sum(d["dead_stock"] for d in vendor_data.values()),
        "vendors_with_no_sales": sum(1 for d in vendor_data.values() if d["active"] == 0),
        "vendors_with_high_returns": 0,
        "total_inventory": sum(d["total_inventory"] for d in vendor_data.values()),
        "total_active_styles": sum(d["active"] for d in vendor_data.values()),
        "total_slow_styles": sum(d["slow"] for d in vendor_data.values()),
        "total_stale_styles": sum(d["stale"] for d in vendor_data.values()),
        "total_dead_styles": sum(d["dead"] for d in vendor_data.values()),
    }

    vendor_metrics = {}
    for v, d in vendor_data.items():
        avg_price = round(d["price_sum"] / d["price_count"], 2) if d["price_count"] > 0 else None
        has_compare_at_pct = round(d["compare_at_count"] / max(d["styles"], 1) * 100, 1)
        avg_tags = round(d["tag_count_sum"] / max(d["styles"], 1), 1)
        avg_desc_len = round(d["desc_length_sum"] / max(d["desc_count"], 1), 1) if d["desc_count"] > 0 else None
        zero_variant_styles = d["zero_variant_count"]
        under_tagged_pct = round(d["under_5_tags_count"] / max(d["styles"], 1) * 100, 1)

        dead = d["dead_stock"]
        signals = []

        if avg_desc_len is not None and avg_desc_len < 100 and under_tagged_pct > 30:
            signals.append("listing")
        if has_compare_at_pct < 20 and avg_price is not None and avg_price > 150:
            signals.append("pricing")
        if avg_tags is not None and avg_tags > 6 and avg_desc_len is not None and avg_desc_len >= 100 and avg_price is not None and avg_price <= 150:
            signals.append("demand")
        if dead > 0 and zero_variant_styles > dead * 0.1:
            signals.append("sku_gap")

        if len(signals) == 0:
            diagnosis = None
        elif len(signals) == 1:
            diagnosis = signals[0]
        else:
            diagnosis = "mixed"

        vendor_metrics[v] = {
            "avg_price": avg_price,
            "has_compare_at_pct": has_compare_at_pct,
            "avg_tags": avg_tags,
            "avg_description_length": avg_desc_len,
            "zero_variant_styles": zero_variant_styles,
            "under_tagged_pct": under_tagged_pct,
            "diagnosis": diagnosis,
        }

    ai_payload = {
        "summary": impact_metrics,
        "vendors_with_issues": [
            {
                "vendor": v["vendor"],
                "total_inventory": v["total_inventory"],
                "dead_stock_count": v["dead_stock_count"],
                "velocity": v["velocity"],
                "diagnosis_signals": vendor_metrics.get(v["vendor"], {}),
            }
            for v in sorted(issues, key=lambda x: -x["dead_stock_count"])[:20]
        ],
    }

    system_prompt = (
        f"You are a product inventory analyst. "
        f"Analyze this {days}d vendor-level inventory vs sales data with velocity tiers (active/slow/stale/dead).\n\n"
        "CRITICAL: Each vendor has a 'diagnosis' field under diagnosis_signals that was pre-computed from the data. "
        "You MUST use that exact diagnosis value for each vendor. Do not change it or override it.\n\n"
        "For each vendor, return EXACTLY:\n"
        "{\n"
        '  "diagnosis": use the value from diagnosis_signals.diagnosis (null if none),\n'
        '  "diagnosis_reason": one sentence citing specific metrics from diagnosis_signals,\n'
        '  "action": one specific action with a concrete target (e.g. "Run 20%% clearance on 1,977 Jovani dead styles"),\n'
        '  "priority": one of ["immediate","this_week","this_month"]\n'
        "}\n"
        "If diagnosis is null, set diagnosis_reason to null and do not guess a diagnosis. "
        "Never give generic advice like 'conduct market research' or 'review pricing strategy'. "
        "Return JSON with:\n"
        "- headline: one-line summary of overall inventory health\n"
        "- vendor_patterns: list of {vendor, dead_stock_count, velocity_breakdown, diagnosis, diagnosis_reason, action, priority}\n"
    )

    ai_result = _call_ai(system_prompt, json.dumps(ai_payload), skip=skip_ai)

    severity_breakdown = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    for item in issues:
        sev = item.get("severity", "low")
        if sev in severity_breakdown:
            severity_breakdown[sev] += 1

    return {
        "audit_type": "inventory_sales",
        "window_days": days,
        "local": {"impact_metrics": impact_metrics, "vendor_data": vendor_data},
        "flagged_items": issues,
        "flagged_count": len(issues),
        "impact_metrics": impact_metrics,
        "severity_breakdown": severity_breakdown,
        "vendor_ranking": [
            {
                "vendor": v["vendor"],
                "issue_count": len(v["issues"]),
                "product_count": v["total_styles"],
                "dead_stock_styles": v["dead_stock_count"],
                "inventory_at_risk": v["total_inventory"],
                "velocity": v["velocity"],
            }
            for v in sorted(issues, key=lambda x: -x["dead_stock_count"])[:20]
        ],
        "ai_analysis": ai_result,
    }


# ─────────────────────────────────────────────────────────────
#  Audit 2: SKU Coverage — Variant/SKU Health Analysis
# ─────────────────────────────────────────────────────────────

def audit_sku_coverage(days: int = 180, skip_ai: bool = False) -> dict[str, Any]:
    sales_col = _sales_col(days)
    with get_db() as conn:
        rows = conn.execute(f"""
            SELECT style, vendor, total_inventory, {sales_col} AS units_sold_window, variants_json
            FROM vendor_audit_data
            WHERE tdo_product_id IS NOT NULL AND tdo_product_id != ''
              AND vendor IS NOT NULL AND vendor != ''
        """).fetchall()

    vendor_stats = {}
    flagged = []

    for r in rows:
        v = r["vendor"]
        if v not in vendor_stats:
            vendor_stats[v] = {
                "styles": 0, "no_variants": 0, "low_variants": 0, "oos": 0,
                "dead_skus": 0, "healthy_styles": 0,
            }
        vendor_stats[v]["styles"] += 1
        inv = r["total_inventory"] or 0
        s_window = r["units_sold_window"] or 0

        variants = []
        try:
            variants = json.loads(r["variants_json"]) if r["variants_json"] else []
        except (json.JSONDecodeError, TypeError):
            pass

        variant_count = len(variants)
        total_var_inv = sum(int(v.get("inventory") or 0) for v in variants)

        product_issues = []

        if variant_count == 0 or (variant_count == 1 and not variants[0].get("sku")):
            product_issues.append("No variants — missing size/color options")
            vendor_stats[v]["no_variants"] += 1
        elif variant_count < 3:
            product_issues.append(f"Only {variant_count} variant(s) — likely missing size range")
            vendor_stats[v]["low_variants"] += 1

        if total_var_inv == 0:
            product_issues.append("All variants out of stock")
            vendor_stats[v]["oos"] += 1

        if s_window == 0 and variant_count >= 3 and total_var_inv > 0:
            product_issues.append(f"SKUs exist but nothing sold in {days}d — listing or pricing issue")
            vendor_stats[v]["dead_skus"] += 1
        elif s_window == 0 and variant_count >= 3:
            pass  # OOS case already caught above

        if not product_issues:
            vendor_stats[v]["healthy_styles"] += 1

        if product_issues:
            sev = "high" if any("No variants" in p or "out of stock" in p for p in product_issues) else "medium"
            flagged.append({
                "vendor": v,
                "style": r["style"],
                "variant_count": variant_count,
                "total_inventory": inv,
                "units_sold_window": s_window,
                "issues": product_issues,
                "issue": " | ".join(product_issues),
                "severity": sev,
            })

    impact_metrics = {
        "total_styles_analysed": sum(s["styles"] for s in vendor_stats.values()),
        "total_vendors": len(vendor_stats),
        "vendors_with_sku_issues": sum(1 for s in vendor_stats.values() if s["no_variants"] + s["low_variants"] + s["oos"] + s["dead_skus"] > 0),
        "total_no_variants": sum(s["no_variants"] for s in vendor_stats.values()),
        "total_low_variants": sum(s["low_variants"] for s in vendor_stats.values()),
        "total_out_of_stock": sum(s["oos"] for s in vendor_stats.values()),
        "total_dead_skus": sum(s["dead_skus"] for s in vendor_stats.values()),
        "total_healthy": sum(s["healthy_styles"] for s in vendor_stats.values()),
    }

    ai_payload = {
        "summary": impact_metrics,
        "vendors_with_gaps": [
            {
                "vendor": v,
                "total_styles": d["styles"],
                "no_variants": d["no_variants"],
                "low_variants": d["low_variants"],
                "out_of_stock": d["oos"],
                "dead_skus": d["dead_skus"],
            }
            for v, d in sorted(vendor_stats.items(), key=lambda x: -(x[1]["no_variants"] + x[1]["low_variants"] + x[1]["oos"] + x[1]["dead_skus"]))[:30]
        ],
    }

    system_prompt = (
        "You are a merchandising analyst. "
        f"Analyze this {days}d SKU variant audit data. Distinguish between:\n"
        "- structural SKU gaps (no variants, low variant count — the product listing is incomplete)\n"
        f"- stale SKUs (variants exist, inventory exists, but nothing sold in {days}d — needs repricing or removal)\n\n"
        "For each vendor with issues, return:\n"
        "- issue_type: \"structural\" or \"stale\"\n"
        "- count: exact number from data\n"
        "- suggestion: one concrete action (e.g. \"Add color/size variants to 453 Jovani products\")\n\n"
        "Never give generic advice like 'increase variant offerings'. "
        "If you cannot provide a specific suggestion from the data, set suggestion to null.\n\n"
        "Return JSON with:\n"
        "- headline: one-line summary\n"
        "- vendor_patterns: list of {vendor, issue_type, count, suggestion}\n"
        "- recommendations: list of {action, expected_impact, priority} (max 5)\n"
        "  Every action must name a concrete target — e.g. 'Add variants to 453 Jovani products with <3 variants'\n"
    )

    ai_result = _call_ai(system_prompt, json.dumps(ai_payload), skip=skip_ai)

    severity_breakdown = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    for item in flagged:
        sev = item.get("severity", "low")
        if sev in severity_breakdown:
            severity_breakdown[sev] += 1

    return {
        "audit_type": "sku_coverage",
        "window_days": days,
        "local": impact_metrics,
        "flagged_items": flagged[:200],
        "flagged_count": len(flagged),
        "impact_metrics": impact_metrics,
        "severity_breakdown": severity_breakdown,
        "vendor_ranking": [
            {
                "vendor": v,
                "issue_count": d["no_variants"] + d["low_variants"] + d["oos"] + d["dead_skus"],
                "product_count": d["styles"],
                "no_variants": d["no_variants"],
                "low_variants": d["low_variants"],
                "dead_skus": d["dead_skus"],
            }
            for v, d in sorted(vendor_stats.items(), key=lambda x: -(x[1]["no_variants"] + x[1]["low_variants"] + x[1]["oos"] + x[1]["dead_skus"]))[:30]
        ],
        "ai_analysis": ai_result,
    }


# ─────────────────────────────────────────────────────────────
#  Audit 3: Tagging & Categorization — with tag category analysis
# ─────────────────────────────────────────────────────────────

def _parse_tags(tags_raw: str) -> set[str]:
    if not tags_raw:
        return set()
    return set(t.strip().lower() for t in tags_raw.split(",") if t.strip())

def audit_tagging(days: int = 180, skip_ai: bool = False) -> dict[str, Any]:
    sales_col = _sales_col(days)
    with get_db() as conn:
        rows = conn.execute(f"""
            SELECT vendor, style, tags, {sales_col} AS units_sold_window, total_inventory
            FROM vendor_audit_data
            WHERE tdo_product_id IS NOT NULL AND tdo_product_id != ''
              AND vendor IS NOT NULL AND vendor != ''
        """).fetchall()

    vendor_stats = {}
    flagged = []

    for r in rows:
        v = r["vendor"]
        if v not in vendor_stats:
            vendor_stats[v] = {
                "styles": 0, "untagged": 0, "under_tagged": 0,
                "no_size_tags": 0, "no_occasion_tags": 0,
                "selling_but_under_tagged": 0,
            }
        vendor_stats[v]["styles"] += 1
        s_window = r["units_sold_window"] or 0
        inv = r["total_inventory"] or 0

        tag_set = _parse_tags(r["tags"])
        tag_count = len(tag_set)

        product_issues = []

        if tag_count == 0:
            product_issues.append("No tags")
            vendor_stats[v]["untagged"] += 1
        elif tag_count < 5:
            product_issues.append(f"Under-tagged ({tag_count} tags)")
            vendor_stats[v]["under_tagged"] += 1

        has_size = bool(tag_set & SIZE_TAGS)
        has_occasion = bool(tag_set & OCCASION_TAGS)

        if tag_count > 0 and not has_size:
            product_issues.append("Missing size tags")
            vendor_stats[v]["no_size_tags"] += 1
        if tag_count > 0 and not has_occasion:
            product_issues.append("Missing occasion/style tags")
            vendor_stats[v]["no_occasion_tags"] += 1

        if s_window > 0 and (tag_count < 5 or tag_count == 0):
            product_issues.append(f"Selling ({s_window} units in {days}d) despite poor tags — better tagging would boost visibility")
            vendor_stats[v]["selling_but_under_tagged"] += 1

        if product_issues:
            sev = "critical" if tag_count == 0 else "high" if tag_count < 5 else "medium"
            flagged.append({
                "vendor": v,
                "style": r["style"],
                "tag_count": tag_count,
                "units_sold_window": s_window,
                "total_inventory": inv,
                "has_size_tags": has_size,
                "has_occasion_tags": has_occasion,
                "issues": product_issues,
                "issue": " | ".join(product_issues),
                "severity": sev,
            })

    impact_metrics = {
        "total_styles_analysed": sum(s["styles"] for s in vendor_stats.values()),
        "total_vendors": len(vendor_stats),
        "vendors_with_tagging_issues": sum(1 for s in vendor_stats.values() if s["untagged"] + s["under_tagged"] > 0),
        "total_untagged": sum(s["untagged"] for s in vendor_stats.values()),
        "total_under_tagged": sum(s["under_tagged"] for s in vendor_stats.values()),
        "total_no_size_tags": sum(s["no_size_tags"] for s in vendor_stats.values()),
        "total_no_occasion_tags": sum(s["no_occasion_tags"] for s in vendor_stats.values()),
        "total_selling_but_under_tagged": sum(s["selling_but_under_tagged"] for s in vendor_stats.values()),
    }

    ai_payload = {
        "summary": impact_metrics,
        "vendors_with_gaps": [
            {
                "vendor": v,
                "styles": d["styles"],
                "tagging_gaps": {
                    "under_tagged": d["under_tagged"],
                    "missing_size_tags": d["no_size_tags"],
                    "missing_occasion_tags": d["no_occasion_tags"],
                },
                "selling_but_under_tagged": d["selling_but_under_tagged"],
            }
            for v, d in sorted(vendor_stats.items(), key=lambda x: -(x[1]["untagged"] + x[1]["under_tagged"]))[:30]
        ],
    }

    system_prompt = (
        "You are a product tagging specialist for a fashion ecommerce site. "
        f"Analyze this {days}d tagging audit data. Tag categories checked:\n"
        "- Size tags (XS, S, M, L, XL, numeric 0-30, etc.)\n"
        "- Occasion/style tags (wedding, prom, cocktail, formal, bridesmaid, etc.)\n"
        "For each vendor, identify which tag categories are missing and prioritize by sales potential vs tagging gap.\n\n"
        "Each vendor has a 'tagging_gaps' object with three counts:\n"
        "- under_tagged: styles with fewer than 5 total tags\n"
        "- missing_size_tags: styles missing any size tag\n"
        "- missing_occasion_tags: styles missing any occasion/style tag\n\n"
        "CRITICAL: Generate action targeting the LARGEST gap among the three counts above. "
        "If missing_size_tags or missing_occasion_tags exceed under_tagged, "
        "target those specifically with exact counts (e.g. 'Add size tags to 847 styles missing size representation'). "
        "Do NOT limit actions to under_tagged count alone.\n\n"
        "For each vendor return EXACTLY:\n"
        "{\n"
        '  "missing_categories": list of specific missing tag category names,\n'
        '  "under_tagged_count": exact count from data,\n'
        '  "missing_size_tags_count": exact count from data,\n'
        '  "missing_occasion_tags_count": exact count from data,\n'
        '  "selling_while_under_tagged": exact count,\n'
        '  "priority": number (1=highest),\n'
        '  "suggested_tags": list of specific tag strings to add (e.g. ["XS","S","M","L","XL","wedding","formal"]),\n'
        '  "action": one concrete action targeting the LARGEST gap with its exact count\n'
        "}\n"
        "If you cannot determine a value from the data, set it to null. "
        "Never give generic advice like 'implement comprehensive tagging'.\n\n"
        "Return JSON with:\n"
        "- headline: one-line summary\n"
        "- vendor_patterns: list of {vendor, missing_categories, under_tagged_count, missing_size_tags_count, missing_occasion_tags_count, selling_while_under_tagged, priority, suggested_tags, action}\n"
        "- recommendations: list of {action, expected_impact, priority} (max 5, sorted by impact)\n"
        "  Every action must name a concrete target vendor and count.\n"
    )

    ai_result = _call_ai(system_prompt, json.dumps(ai_payload), skip=skip_ai)

    severity_breakdown = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    for item in flagged:
        sev = item.get("severity", "low")
        if sev in severity_breakdown:
            severity_breakdown[sev] += 1

    return {
        "audit_type": "tagging",
        "window_days": days,
        "local": impact_metrics,
        "flagged_items": flagged[:200],
        "flagged_count": len(flagged),
        "impact_metrics": impact_metrics,
        "severity_breakdown": severity_breakdown,
        "vendor_ranking": [
            {
                "vendor": v,
                "issue_count": d["untagged"] + d["under_tagged"] + d["no_size_tags"] + d["no_occasion_tags"],
                "product_count": d["styles"],
                "missing_size_tags": d["no_size_tags"],
                "missing_occasion_tags": d["no_occasion_tags"],
                "selling_but_under_tagged": d["selling_but_under_tagged"],
            }
            for v, d in sorted(vendor_stats.items(), key=lambda x: -(x[1]["untagged"] + x[1]["under_tagged"]))[:30]
        ],
        "ai_analysis": ai_result,
    }


# ─────────────────────────────────────────────────────────────
#  Audit 4: Price Anomalies
# ─────────────────────────────────────────────────────────────

def audit_price_anomalies(days: int = 30, skip_ai: bool = False) -> dict[str, Any]:
    sales_col = _sales_col(days)
    with get_db() as conn:
        rows = conn.execute(f"""
            SELECT style, vendor, title, price, compare_at_price,
                   {sales_col} AS units_sold_window, total_inventory, tags
            FROM vendor_audit_data
            WHERE vendor IS NOT NULL AND vendor != ''
        """).fetchall()

    vendor_price_lists: dict[str, list[float]] = {}
    for r in rows:
        p = r["price"]
        if p is not None:
            try:
                fp = float(p)
                if fp > 0:
                    vendor_price_lists.setdefault(r["vendor"], []).append(fp)
            except (ValueError, TypeError):
                pass

    vendor_median: dict[str, float] = {}
    for v, prices in vendor_price_lists.items():
        sp = sorted(prices)
        n = len(sp)
        if n == 0:
            continue
        if n % 2 == 0:
            vendor_median[v] = (sp[n // 2 - 1] + sp[n // 2]) / 2
        else:
            vendor_median[v] = sp[n // 2]

    issues = []
    severity_breakdown = {"critical": 0, "high": 0, "medium": 0, "low": 0}

    for r in rows:
        style = r["style"]
        vendor = r["vendor"]
        title = r["title"]
        price_raw = r["price"]
        cap_raw = r["compare_at_price"]
        sold_window = r["units_sold_window"] or 0

        price = None
        if price_raw is not None:
            try:
                price = float(price_raw)
            except (ValueError, TypeError):
                pass

        compare_at_price = None
        if cap_raw is not None:
            try:
                compare_at_price = float(cap_raw)
            except (ValueError, TypeError):
                pass

        item_issues = []
        item_severity = "low"

        if compare_at_price is not None and price is not None and compare_at_price < price:
            item_issues.append(
                f"Inverted discount: compare_at_price (${compare_at_price:.2f}) < price (${price:.2f})"
            )
            item_severity = "high"

        if price is None or price == 0:
            item_issues.append("Price is missing or zero")
            item_severity = "critical"

        med = vendor_median.get(vendor)
        if med is not None and med > 0 and price is not None and price > 0:
            ratio = price / med
            if ratio > 3:
                item_issues.append(
                    f"Price (${price:.2f}) is {ratio:.1f}x vendor median (${med:.2f})"
                )
                if item_severity == "low":
                    item_severity = "medium"

        if sold_window > 5 and compare_at_price is None:
            item_issues.append(
                f"Active seller ({sold_window} sold in {days}d), no sale badge (compare_at_price missing)"
            )
            if item_severity == "low":
                item_severity = "low"

        if item_issues:
            severity_breakdown[item_severity] = severity_breakdown.get(item_severity, 0) + 1
            issues.append({
                "vendor": vendor,
                "style": style,
                "title": title,
                "price": price,
                "compare_at_price": compare_at_price,
                "units_sold_window": sold_window,
                "total_inventory": r["total_inventory"],
                "issues": item_issues,
                "issue": " | ".join(item_issues),
                "severity": item_severity,
                "vendor_median_price": med,
            })

    issues.sort(key=lambda x: {"critical": 0, "high": 1, "medium": 2, "low": 3}.get(x["severity"], 4))

    impact_metrics = {
        "total_styles_analysed": len(rows),
        "total_price_anomalies": len(issues),
        "inverted_discounts": sum(1 for i in issues if "Inverted discount" in i["issue"]),
        "missing_or_zero_price": sum(1 for i in issues if "missing or zero" in i["issue"].lower()),
        "above_3x_median": sum(1 for i in issues if "3x" in i["issue"] or "median" in i["issue"].lower()),
        "no_sale_badge_active": sum(1 for i in issues if "sale badge" in i["issue"]),
    }

    vendor_issue_counts: dict[str, int] = {}
    for i in issues:
        v = i["vendor"]
        vendor_issue_counts[v] = vendor_issue_counts.get(v, 0) + 1

    vendor_ranking = [
        {"vendor": v, "issue_count": c}
        for v, c in sorted(vendor_issue_counts.items(), key=lambda x: -x[1])[:30]
    ]

    ai_payload = {
        "summary": impact_metrics,
        "flagged_items": [
            {
                "vendor": i["vendor"],
                "style": i["style"],
                "price": i["price"],
                "compare_at_price": i["compare_at_price"],
                "issues": i["issues"],
                "severity": i["severity"],
            }
            for i in issues[:40]
        ],
    }

    system_prompt = (
        "You are a pricing analyst for a fashion ecommerce business. "
        "Analyze these price anomaly findings.\n\n"
        "CRITICAL: For 'inverted discount' (compare_at_price < price), the compare_at_price is "
        "a stale/invalid 'was' price that is LOWER than the selling price. "
        "The correct fix is to REMOVE the compare_at_price value entirely. "
        "Never recommend lowering the selling price to fix an inverted discount.\n\n"
        "For 'missing or zero price', the fix is to set a valid selling price.\n"
        "For 'above 3x vendor median', the product is overpriced vs vendor peers.\n"
        "For 'no sale badge active' (selling well without compare_at), add a compare_at_price to show a discount.\n\n"
        "Return JSON with:\n"
        "- headline: one-line summary of pricing health\n"
        "- vendor_patterns: list of {vendor, issue_type, suggestion}\n"
        "- recommendations: list of {action, expected_impact, priority} (max 5, sorted by impact)\n"
        "Every action must be a concrete, specific fix (e.g. 'Remove compare_at $28.73 from RM3303'). "
        "Never give generic advice like 'review pricing strategy' — if no specific fix exists, omit that item.\n"
    )

    ai_result = _call_ai(system_prompt, json.dumps(ai_payload), skip=skip_ai)

    return {
        "audit_type": "price_anomalies",
        "window_days": days,
        "local": {
            "total_styles_analysed": impact_metrics["total_styles_analysed"],
            "total_price_anomalies": impact_metrics["total_price_anomalies"],
            "vendors_with_issues": len(vendor_issue_counts),
        },
        "flagged_items": issues,
        "flagged_count": len(issues),
        "impact_metrics": impact_metrics,
        "severity_breakdown": severity_breakdown,
        "vendor_ranking": vendor_ranking,
        "ai_analysis": ai_result,
    }

# ─────────────────────────────────────────────────────────────
#  Registry + Runner
# ─────────────────────────────────────────────────────────────

def audit_product_performance(days: int = 30, skip_ai: bool = False) -> dict[str, Any]:
    """
    Product Performance Matrix — revenue, Pareto, dead stock, sell-through,
    return rates, AOV by category, cross-store coverage, conversion proxy.
    """
    import json as _json

    with get_db() as conn:
        products = conn.execute("""
            SELECT style, vendor, title, price, compare_at_price,
                   total_inventory, units_sold_7d, units_sold_30d, units_sold_90d,
                   revenue_30d, revenue_90d, sell_through_90d, days_of_stock,
                   return_count_30d, return_rate_30d, description_word_count,
                   has_size_option, has_color_option, tdo_product_id,
                   product_type, category_normalized,
                   conversion_rate_30d, store_count,
                   oos_sizes, oos_colors,
                   COALESCE(revenue_actual_30d, revenue_30d) AS revenue_best_30d,
                   COALESCE(revenue_actual_90d, revenue_90d) AS revenue_best_90d,
                   revenue_actual_30d, orders_count_30d,
                   reviews_count, reviews_avg,
                   pageviews_30d, pageviews_90d,
                   units_returned_30d,
                   most_sold_color_90d, most_sold_size_90d,
                   variant_count, active_variant_count,
                   image_url
            FROM vendor_audit_data
            ORDER BY COALESCE(revenue_actual_30d, revenue_30d) DESC NULLS LAST
        """).fetchall()

    if not products:
        return {"audit_type": "product_performance", "window_days": days, "flagged_count": 0, "flagged_items": []}

    all_products = [dict(p) for p in products]
    # Use actual revenue (from orders) where available, fall back to units x price approximation
    revenue_is_actual = sum(1 for p in all_products if p.get("revenue_actual_30d") is not None and p.get("revenue_actual_30d") > 0)
    total_revenue = sum(p.get("revenue_best_30d") or 0 for p in all_products)
    total_products = len(all_products)

    # ── Pareto (top N products = 80% revenue) ─────────────────────
    cumulative = 0
    pareto_threshold = total_revenue * 0.80
    top_pareto_count = 0
    for p in all_products:
        cumulative += p.get("revenue_best_30d") or 0
        top_pareto_count += 1
        if cumulative >= pareto_threshold:
            break
    pareto_pct = round(top_pareto_count / max(total_products, 1) * 100, 1)

    # ── Dead stock ────────────────────────────────────────────────
    dead_stock = [
        p for p in all_products
        if (p.get("units_sold_90d") or 0) == 0 and (p.get("total_inventory") or 0) > 0
    ]
    dead_stock_pct = round(len(dead_stock) / max(total_products, 1) * 100, 1)

    # ── Low sell-through ──────────────────────────────────────────
    low_st = [
        p for p in all_products
        if p.get("sell_through_90d") is not None and p.get("sell_through_90d") < 60
        and (p.get("total_inventory") or 0) > 0
    ]

    # ── Overstocked (>180 days of stock, not absurd) ──────────────
    overstocked = [
        p for p in all_products
        if p.get("days_of_stock") is not None and 180 < p.get("days_of_stock") < 50000
        and (p.get("units_sold_7d") or 0) > 0
    ]

    # ── High return rate (>8% threshold per KPI doc) ──────────────
    # Prefer return_rate_30d (computed from data.db units_returned_30d) over title-match count
    high_returns = [
        p for p in all_products
        if (p.get("return_rate_30d") or 0) > 0.08
        or (
            (p.get("return_count_30d") or 0) > 0
            and (p.get("units_sold_30d") or 0) > 0
            and (p.get("return_count_30d") or 0) / max(p.get("units_sold_30d") or 1, 1) > 0.08
        )
    ]

    # ── Reviews coverage ──────────────────────────────────────────
    has_reviews = [p for p in all_products if (p.get("reviews_count") or 0) > 0]
    no_reviews  = [p for p in all_products
                   if (p.get("reviews_count") or 0) == 0
                   and (p.get("units_sold_30d") or 0) > 0]  # selling but no reviews

    # ── Vendor concentration ───────────────────────────────────────
    vendor_revenue: dict[str, float] = {}
    vendor_units:   dict[str, int]   = {}
    for p in all_products:
        v = p.get("vendor") or "Unknown"
        vendor_revenue[v] = vendor_revenue.get(v, 0) + (p.get("revenue_best_30d") or 0)
        vendor_units[v]   = vendor_units.get(v, 0)   + (p.get("units_sold_30d") or 0)
    top_vendor = max(vendor_revenue, key=vendor_revenue.get) if vendor_revenue else "Unknown"
    top_vendor_pct = round(vendor_revenue.get(top_vendor, 0) / max(total_revenue, 1) * 100, 1)

    # ── Price point distribution ───────────────────────────────────
    entry   = sum(1 for p in all_products if (p.get("price") or 0) < 75)
    mid     = sum(1 for p in all_products if 75 <= (p.get("price") or 0) < 150)
    premium = sum(1 for p in all_products if (p.get("price") or 0) >= 150)

    # ── Category breakdown (AOV by category) ─────────────────────
    cat_revenue: dict[str, float] = {}
    cat_units:   dict[str, int]   = {}
    cat_count:   dict[str, int]   = {}
    for p in all_products:
        cat = p.get("category_normalized") or "other"
        cat_revenue[cat] = cat_revenue.get(cat, 0) + (p.get("revenue_best_30d") or 0)
        cat_units[cat]   = cat_units.get(cat, 0)   + (p.get("units_sold_30d") or 0)
        cat_count[cat]   = cat_count.get(cat, 0)   + 1
    category_aov = []
    for cat in sorted(cat_revenue, key=cat_revenue.get, reverse=True):
        units = cat_units.get(cat, 0)
        aov = round(cat_revenue[cat] / units, 2) if units > 0 else None
        category_aov.append({
            "category": cat,
            "revenue_30d": round(cat_revenue[cat], 2),
            "units_30d": units,
            "aov": aov,
            "product_count": cat_count.get(cat, 0),
            "revenue_pct": round(cat_revenue[cat] / max(total_revenue, 1) * 100, 1),
        })

    # ── Cross-store coverage ───────────────────────────────────────
    single_store = [p for p in all_products if (p.get("store_count") or 0) == 1
                    and (p.get("units_sold_30d") or 0) > 0]
    multi_store  = [p for p in all_products if (p.get("store_count") or 0) > 1]
    not_listed   = [p for p in all_products if (p.get("store_count") or 0) == 0
                    and (p.get("units_sold_30d") or 0) > 0]

    # ── Conversion proxy (where data exists) ──────────────────────
    conv_products = [p for p in all_products if p.get("conversion_rate_30d") is not None]
    low_conv = sorted(
        [p for p in conv_products
         if (p.get("conversion_rate_30d") or 0) < 0.02
         and (p.get("revenue_30d") or 0) > 0],
        key=lambda x: x.get("revenue_30d") or 0, reverse=True
    )[:20]
    avg_conv = (sum(p.get("conversion_rate_30d") or 0 for p in conv_products)
                / max(len(conv_products), 1))

    # ── OOS size gap analysis ─────────────────────────────────────
    # Products with revenue > 0 but have OOS sizes (losing sales)
    oos_gap_products = [
        p for p in all_products
        if (p.get("revenue_30d") or 0) > 0 and p.get("oos_sizes")
    ]

    # ── Flagged items ─────────────────────────────────────────────
    flagged: list[dict] = []
    flagged_styles: set[str] = set()

    # 1. Dead stock (by inventory value)
    for p in sorted(dead_stock, key=lambda x: (x.get("total_inventory") or 0) * (x.get("price") or 0), reverse=True)[:100]:
        inv_value = round((p.get("total_inventory") or 0) * (p.get("price") or 0), 2)
        flagged.append({
            "style": p["style"], "vendor": p.get("vendor", ""),
            "title": p.get("title", ""), "category": p.get("category_normalized"),
            "issue": "dead_stock", "severity": "high",
            "units_sold_90d": p.get("units_sold_90d") or 0,
            "stock": p.get("total_inventory") or 0,
            "inventory_value": inv_value,
            "sell_through": p.get("sell_through_90d"),
            "days_of_stock": p.get("days_of_stock"),
            "price": p.get("price"),
            "store_count": p.get("store_count") or 0,
            "action": "Markdown 40-50% or remove from site. Zero sales 90+ days.",
        })
        flagged_styles.add(p["style"])

    # 2. Low sell-through (selling but slow)
    for p in sorted(low_st, key=lambda x: (x.get("revenue_best_30d") or 0), reverse=True)[:50]:
        if p["style"] in flagged_styles:
            continue
        flagged.append({
            "style": p["style"], "vendor": p.get("vendor", ""),
            "title": p.get("title", ""), "category": p.get("category_normalized"),
            "issue": "low_sell_through", "severity": "medium",
            "sell_through_90d": p.get("sell_through_90d"),
            "units_sold_90d": p.get("units_sold_90d") or 0,
            "stock": p.get("total_inventory") or 0,
            "revenue_30d": p.get("revenue_best_30d"),
            "store_count": p.get("store_count") or 0,
            "action": "Review pricing and listing quality. Consider promotion or bundle.",
        })
        flagged_styles.add(p["style"])

    # 3. High-revenue single-store (expansion opportunity)
    for p in sorted(single_store, key=lambda x: (x.get("revenue_best_30d") or 0), reverse=True)[:30]:
        if p["style"] in flagged_styles:
            continue
        flagged.append({
            "style": p["style"], "vendor": p.get("vendor", ""),
            "title": p.get("title", ""), "category": p.get("category_normalized"),
            "issue": "single_store_seller", "severity": "low",
            "revenue_30d": p.get("revenue_best_30d"),
            "units_sold_30d": p.get("units_sold_30d"),
            "store_count": p.get("store_count") or 0,
            "action": "Selling well on TDO — list on WDO/KOS/IM to multiply revenue.",
        })
        flagged_styles.add(p["style"])

    impact_metrics = {
        "total_products": total_products,
        "total_revenue_30d": round(total_revenue, 2),
        "revenue_source": "actual_orders" if revenue_is_actual > 500 else "units_x_price_approx",
        "revenue_actual_coverage": revenue_is_actual,
        "pareto_products": top_pareto_count,
        "pareto_pct_of_catalog": pareto_pct,
        "dead_stock_count": len(dead_stock),
        "dead_stock_pct": dead_stock_pct,
        "low_sell_through_count": len(low_st),
        "overstocked_count": len(overstocked),
        "high_return_products": len(high_returns),
        "top_vendor": top_vendor,
        "top_vendor_concentration_pct": top_vendor_pct,
        "price_entry_count": entry,
        "price_mid_count": mid,
        "price_premium_count": premium,
        "single_store_sellers": len(single_store),
        "multi_store_products": len(multi_store),
        "not_listed_but_selling": len(not_listed),
        "avg_conversion_rate": round(avg_conv * 100, 2),
        "low_conversion_products": len(low_conv),
        "products_with_oos_gaps": len(oos_gap_products),
        "conversion_data_coverage": len(conv_products),
        # new from enrichment
        "products_with_reviews": len(has_reviews),
        "selling_without_reviews": len(no_reviews),
    }

    severity_breakdown = {
        "critical": 0,
        "high": len(dead_stock),
        "medium": len(low_st),
        "low": len(overstocked) + len(single_store),
    }

    local = {
        "dead_stock_sample": [
            {"style": p["style"], "vendor": p.get("vendor"), "stock": p.get("total_inventory"),
             "price": p.get("price"), "category": p.get("category_normalized")}
            for p in dead_stock[:10]
        ],
        "top_revenue_products": [
            {"style": p["style"], "title": p.get("title", "")[:40],
             "revenue_30d": p.get("revenue_best_30d"),
             "revenue_source": "actual" if p.get("revenue_actual_30d") else "approx",
             "vendor": p.get("vendor"),
             "category": p.get("category_normalized"),
             "store_count": p.get("store_count"),
             "reviews_count": p.get("reviews_count") or 0,
             "most_sold_color": p.get("most_sold_color_90d"),
             "most_sold_size": p.get("most_sold_size_90d")}
            for p in all_products[:10]
        ],
        "top_vendor_revenue": dict(sorted(vendor_revenue.items(), key=lambda x: x[1], reverse=True)[:10]),
        "category_aov": category_aov,
        "low_conversion_sample": [
            {"style": p["style"], "vendor": p.get("vendor"),
             "conv_pct": round((p.get("conversion_rate_30d") or 0) * 100, 2),
             "revenue_30d": p.get("revenue_best_30d"), "category": p.get("category_normalized"),
             "pageviews_30d": p.get("pageviews_30d")}
            for p in low_conv[:10]
        ],
        "cross_store": {
            "tdo_only_selling": len(single_store),
            "multi_store": len(multi_store),
            "sample_expansion_candidates": [
                {"style": p["style"], "vendor": p.get("vendor"),
                 "revenue_30d": p.get("revenue_best_30d"), "category": p.get("category_normalized")}
                for p in sorted(single_store, key=lambda x: x.get("revenue_best_30d") or 0, reverse=True)[:5]
            ],
        },
        "reviews_summary": {
            "products_with_reviews": len(has_reviews),
            "selling_without_reviews": len(no_reviews),
            "top_reviewed": [
                {"style": p["style"], "vendor": p.get("vendor"),
                 "reviews_count": p.get("reviews_count"), "reviews_avg": p.get("reviews_avg")}
                for p in sorted(has_reviews, key=lambda x: x.get("reviews_count") or 0, reverse=True)[:5]
            ],
        },
        "revenue_accuracy": {
            "actual_revenue_total": round(sum(p.get("revenue_actual_30d") or 0 for p in all_products), 2),
            "approx_revenue_total": round(sum(p.get("revenue_30d") or 0 for p in all_products), 2),
            "products_with_actual": revenue_is_actual,
            "note": "actual = from Shopify orders with discounts; approx = units_sold x list_price",
        },
    }

    ai_analysis: dict = {}
    if not skip_ai:
        # Build category summary string
        cat_lines = "\n".join(
            f"- {c['category']}: ${c['revenue_30d']:,.0f} rev, {c['units_30d']} units, AOV=${c['aov'] or 0}"
            for c in category_aov[:8]
        )
        system_prompt = """You are a senior ecommerce merchandise analyst for a fashion retailer (40k+ dress catalog).
Analyze the product performance data and return actionable JSON insights.

Return exactly this schema:
{
  "headline": "string",
  "key_findings": ["string", ...],
  "dead_stock_diagnosis": "string",
  "pareto_insight": "string",
  "vendor_risk": "string",
  "category_opportunity": "string — which category has the best AOV/growth opportunity",
  "cross_store_opportunity": "string — revenue upside from multi-store expansion",
  "top_actions": [
    {"action": "string", "impact": "high|medium", "timeframe": "string", "expected_outcome": "string"}
  ],
  "kpi_assessment": {
    "sell_through_status": "on_track|at_risk|critical",
    "dead_stock_status": "on_track|at_risk|critical",
    "vendor_concentration_status": "on_track|at_risk|critical",
    "return_rate_status": "on_track|at_risk|critical"
  }
}"""
        rev_note = f"actual from {revenue_is_actual} orders" if revenue_is_actual > 100 else "units x price approx"
        user_prompt = f"""Product Performance Audit (30-day window, {total_products} products):

REVENUE & PARETO:
- Total revenue ({rev_note}): ${total_revenue:,.0f}
- Top {top_pareto_count} products ({pareto_pct}% of catalog) = 80% of revenue

INVENTORY HEALTH:
- Dead stock (0 sales 90d, has stock): {len(dead_stock)} ({dead_stock_pct}%) — KPI target <15%
- Low sell-through (<60%): {len(low_st)} products
- Overstocked (>180 days supply): {len(overstocked)} products

VENDOR CONCENTRATION:
- Top vendor: {top_vendor} = {top_vendor_pct}% of revenue — KPI target <20%
- Price mix: Entry(<$75)={entry} | Mid($75-150)={mid} | Premium(>$150)={premium}

CATEGORY AOV:
{cat_lines}

CROSS-STORE:
- Products selling on TDO only (not listed elsewhere): {len(single_store)}
- Products on 2+ stores: {len(multi_store)}

CONVERSION (pageview data on {len(conv_products)} products):
- Avg conversion rate: {round(avg_conv*100,2)}%
- Products with <2% conversion but generating revenue: {len(low_conv)}

RETURNS:
- Products with >8% return rate: {len(high_returns)} — KPI target <8%

REVIEWS (from Yotpo metafields):
- Products with at least 1 review: {len(has_reviews)}
- Selling products with zero reviews: {len(no_reviews)}

Provide JSON analysis."""
        ai_analysis = _call_ai(system_prompt, user_prompt, skip=skip_ai)

    return {
        "audit_type": "product_performance",
        "window_days": days,
        "flagged_count": len(flagged),
        "flagged_items": flagged,
        "impact_metrics": impact_metrics,
        "severity_breakdown": severity_breakdown,
        "vendor_ranking": sorted(
            [{"vendor": k, "revenue_30d": round(v, 2), "units_30d": vendor_units.get(k, 0)}
             for k, v in vendor_revenue.items()],
            key=lambda x: x["revenue_30d"], reverse=True
        )[:20],
        "category_breakdown": category_aov,
        "ai_analysis": ai_analysis,
        "local": local,
    }


def check_meta_description(meta_desc: str, body_desc: str) -> list[str]:
    meta_desc = (meta_desc or "").strip()
    if not meta_desc:
        return ["Meta description is missing for search engine listings"]
    
    issues = []
    meta_len = len(meta_desc)
    if meta_len < 50:
        issues.append(f"Meta description is too short ({meta_len} characters, optimal range is 50-155 characters)")
    elif meta_len > 155:
        issues.append(f"Meta description is too long ({meta_len} characters, maximum allowed is 155 characters)")
    
    # Suffix check
    suffix = "shop now at the dress outlet. free shipping available."
    normalized_meta = " ".join(meta_desc.lower().split())
    if not normalized_meta.endswith(suffix):
        issues.append("Meta description must end with exactly: 'Shop now at The Dress Outlet. Free shipping available.'")
        
    # Occasion check
    has_occasion = any(occ in normalized_meta for occ in OCCASION_TAGS)
    if not has_occasion:
        issues.append("Meta description is missing the occasion name (e.g. wedding, prom, cocktail, formal)")
        
    # Dress description check
    desc_keywords = {"dress", "gown", "maxi", "mini", "midi", "lace", "sequin", "bead", "satin", "tulle", "crepe", "chiffon", "jersey", "silhouette", "neckline", "sleeve", "style", "design", "floral", "print", "fabric", "material"}
    has_desc = any(word in normalized_meta for word in desc_keywords)
    if not has_desc:
        issues.append("Meta description is missing details describing the dress")

    # Copy paste check
    def clean_text(text: str) -> str:
        text_no_html = re.sub(r'<[^>]*>', ' ', text or "")
        return re.sub(r'\s+', '', text_no_html).lower()
    c_meta = clean_text(meta_desc)
    c_body = clean_text(body_desc)
    if c_meta and c_body and c_body.startswith(c_meta):
        issues.append("Meta description is copy-pasted from the product description")

    return issues
