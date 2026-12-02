# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def check_product_description(body_desc: str) -> list[str]:
    body_desc = (body_desc or "").strip()
    if not body_desc:
        return ["Product description is missing"]
    
    # Strip HTML tag elements and split words
    clean_desc = re.sub(r'<[^>]+>', ' ', body_desc)
    words = clean_desc.split()
    word_count = len(words)
    
    issues = []
    if word_count < 50:
        issues.append(f"Product description is too thin ({word_count} words, minimum 50 words required)")
        
    desc_lower = clean_desc.lower()
    
    # Section 1: Key Features (fabric, fit, silhouette)
    has_features = re.search(r'key\s*features', desc_lower) is not None
    has_subterms = any(term in desc_lower for term in ["fabric", "fit", "silhouette"])
    if not (has_features or has_subterms):
        issues.append("Product description is missing 'Key Features' section (fabric, fit, silhouette)")
        
    # Section 2: Available Colors
    has_colors = re.search(r'available\s*colors?|colors?\s*available|color\s*options?|available\s*colours?', desc_lower) is not None
    if not has_colors:
        issues.append("Product description is missing 'Available Colors' section")
        
    # Section 3: Perfect for Special Occasions
    has_occasions = (re.search(r'perfect\s*for|special\s*occasions?|occasions?', desc_lower) is not None) or any(occ in desc_lower for occ in OCCASION_TAGS)
    if not has_occasions:
        issues.append("Product description is missing 'Perfect for Special Occasions' section")
        
    # Section 4: Key Details / Specification Table
    has_details = any(term in desc_lower for term in ["key details", "specification", "spec table", "neckline", "sleeve", "length", "zipper", "waist"]) or re.search(r'key\s*details|spec\s*table', desc_lower) is not None
    if not has_details:
        issues.append("Product description is missing 'Key Details / Specification Table' section (neckline, sleeve, length, etc.)")
        
    # Section 5: Care & Handling instructions
    has_care = any(term in desc_lower for term in ["care", "handling", "clean", "wash", "instructions", "steam", "iron"])
    if not has_care:
        issues.append("Product description is missing 'Care & Handling instructions'")
        
    # Typo check
    COMMON_TYPOS = {
        "recieve": "receive", 
        "seperate": "separate", 
        "definately": "definitely", 
        "untill": "until", 
        "comming": "coming", 
        "tommorow": "tomorrow", 
        "occassion": "occasion", 
        "occassions": "occasions", 
        "silhoutte": "silhouette", 
        "silouette": "silhouette",
        "avaliable": "available"
    }
    found_typos = []
    for typo, correct in COMMON_TYPOS.items():
        if re.search(r'\b' + typo + r'\b', desc_lower):
            found_typos.append(f"'{typo}' (should be '{correct}')")
            
    if found_typos:
        issues.append(f"Product description contains typos: {', '.join(found_typos)}")
        
    return issues


def audit_listing_quality(days: int = 30, skip_ai: bool = False) -> dict[str, Any]:
    """
    Listing Quality Audit — description quality, size/color options, OOS gaps,
    size chart presence, image count, tags, compare-at price.
    Scoring per KPI doc: Images 20pts, Description 20pts, Size chart 15pts,
    Variant completeness 15pts, Tags 15pts, Structured data/price 15pts.
    """
    import json as _json

    with get_db() as conn:
        products = conn.execute("""
            SELECT v.style, v.vendor, v.title,
                   v.description_word_count,
                   v.has_size_option, v.has_color_option,
                   v.tags, v.price, v.compare_at_price,
                   v.total_inventory, v.units_sold_30d,
                   COALESCE(v.revenue_actual_30d, v.revenue_30d) AS revenue_30d,
                   v.revenue_actual_30d,
                   v.tdo_description, v.return_count_30d, v.tdo_product_id,
                   COALESCE(v.image_count, 0) as image_count,
                   v.has_size_chart,
                   v.category_normalized, v.product_type,
                   v.conversion_rate_30d,
                   v.oos_sizes, v.oos_colors,
                   v.variant_count, v.active_variant_count,
                   COALESCE(v.reviews_count, 0) as reviews_count,
                   v.reviews_avg,
                   v.pageviews_30d, v.pageviews_90d,
                   v.image_url,
                   v.images_json, v.has_video,
                   v.has_structured_description, v.has_material_care,
                   v.image_quality_json, v.image_quality_last_audited,
                   v.add_to_cart_rate, v.bounce_rate,
                   v.manual_size_chart_verified, v.manual_brand_voice_verified,
                   v.manual_photography_verified, v.description_source,
                   v.tdo_meta_description,
                   v.created_at,
                   p.status AS tdo_status
            FROM vendor_audit_data v
            INNER JOIN products p ON v.tdo_product_id = p.product_id AND p.store_name = 'TDO'
            WHERE v.tdo_product_id IS NOT NULL AND v.tdo_product_id != ''
              AND p.status IN ('active', 'draft')
        """).fetchall()

    if not products:
        return {"audit_type": "listing_quality", "window_days": days, "flagged_count": 0, "flagged_items": []}

    import re
    import collections
    def clean_text(text: str) -> str:
        text_no_html = re.sub(r'<[^>]*>', ' ', text or "")
        return re.sub(r'\s+', '', text_no_html).lower()

    all_products = [dict(p) for p in products]
    # Dynamically compute the actual description word count from the latest tdo_description text
    for p in all_products:
        desc = p.get("tdo_description") or ""
        clean_desc = re.sub(r'<[^>]+>', ' ', desc)
        p["description_word_count"] = len(clean_desc.split())

    # ── Draft statistics (on all products loaded) ──────────────────
    total_draft_count = sum(1 for p in all_products if p.get("tdo_status") == "draft")
    draft_count_since_2023 = sum(1 for p in all_products if p.get("tdo_status") == "draft" and p.get("created_at") and p.get("created_at") >= '2023-01-01')
    
    draft_vendors = [p.get("vendor") for p in all_products if p.get("tdo_status") == "draft" and p.get("vendor")]
    if draft_vendors:
        draft_vendor_counter = collections.Counter(draft_vendors)
        most_draft_vendor, most_draft_vendor_count = draft_vendor_counter.most_common(1)[0]
    else:
        most_draft_vendor, most_draft_vendor_count = "", 0

    # ── Find duplicate products based on style number (on TDO active/draft products in products table) ──
    duplicates_map = {}
    with get_db() as conn:
        tdo_products_rows = conn.execute("""
            SELECT product_id, sku, title, vendor, status
            FROM products
            WHERE store_name = 'TDO' AND status IN ('active', 'draft')
        """).fetchall()
        
    style_to_products = {}
    for r in tdo_products_rows:
        sku = r["sku"]
        title = r["title"]
        pid = r["product_id"]
        vendor = r["vendor"]
        status = r["status"]
        
        if not sku:
            if title:
                style = title.strip().split(" ")[0].upper()
            else:
                continue
        else:
            style = sku.strip().split("-")[0].upper()
            
        style_to_products.setdefault(style, []).append({
            "product_id": pid,
            "title": title,
            "vendor": vendor,
            "status": status
        })
        
    for style, plist in style_to_products.items():
        unique_pids = {}
        for p_item in plist:
            pid = p_item["product_id"]
            if pid not in unique_pids:
                unique_pids[pid] = p_item
        if len(unique_pids) > 1:
            duplicates_map[style] = list(unique_pids.values())

    # ── Filter audited_products for listing quality checks (created since 2023) ──
    audited_products = [p for p in all_products if p.get("created_at") and p.get("created_at") >= '2023-01-01']
    total = len(audited_products)

    # ── Basic coverage checks ─────────────────────────────────────
    thin_desc    = [p for p in audited_products if (p.get("description_word_count") or 0) < 50]
    no_desc      = [p for p in audited_products if (p.get("description_word_count") or 0) == 0]
    no_size      = [p for p in audited_products if not p.get("has_size_option")]
    no_color     = [p for p in audited_products if not p.get("has_color_option")]
    no_tags      = [p for p in audited_products if not p.get("tags") or p.get("tags") == ""]
    no_compare   = [p for p in audited_products if not p.get("compare_at_price") or (p.get("compare_at_price") or 0) == 0]
    no_images    = [p for p in audited_products if (p.get("image_count") or 0) == 0]
    single_image = [p for p in audited_products if (p.get("image_count") or 0) == 1]
    few_images   = [p for p in audited_products if (p.get("image_count") or 0) < 3]
    no_size_chart = [p for p in audited_products if not p.get("has_size_chart")]
    # Reviews: only check where metafields sync has run (reviews_count is not null)
    has_reviews_data = [p for p in audited_products if p.get("reviews_count") is not None]
    no_reviews_selling = [
        p for p in has_reviews_data
        if (p.get("reviews_count") or 0) == 0 and (p.get("units_sold_30d") or 0) > 0
    ]
    reviews_synced_count = len(has_reviews_data)

    # Calculate duplicate count for audited products
    duplicate_products_count = sum(1 for p in audited_products if p.get("style") in duplicates_map)

    # ── High-opportunity: all products since 2023 with any copy quality or style duplicate issue ──
    selling_thin = []
    for p in audited_products:
        meta_desc = (p.get("tdo_meta_description") or "").strip()
        body_desc = (p.get("tdo_description") or "").strip()
        style_num = p.get("style")
        
        desc_issues = check_product_description(body_desc)
        meta_issues = check_meta_description(meta_desc, body_desc)
        is_dup = style_num in duplicates_map
        
        if desc_issues or meta_issues or is_dup:
            selling_thin.append(p)

    # ── Listing score (0-100) per Focused Audit requirements ────────────────────────
    # Description copy scoring: 50 pts
    # Meta description scoring: 50 pts
    # Duplicate style deduction: -30 pts
    def score_product(p: dict) -> int:
        body_desc = p.get("tdo_description") or ""
        p_issues = check_product_description(body_desc)
        if "Product description is missing" in p_issues:
            desc_score = 0
        else:
            desc_score = 50
            if any("too thin" in iss for iss in p_issues):
                desc_score -= 15
            # Deduct 7 points for each missing section (checked by contains 'missing')
            missing_sections = sum(1 for iss in p_issues if "missing" in iss.lower() and "too thin" not in iss.lower())
            desc_score -= missing_sections * 7
            # Deduct 5 points for typos
            if any("typos" in iss for iss in p_issues):
                desc_score -= 5
            desc_score = max(0, desc_score)
        
        # Meta description scoring (50 pts max)
        meta_desc = p.get("tdo_meta_description") or ""
        m_issues = check_meta_description(meta_desc, body_desc)
        if "Meta description is missing for search engine listings" in m_issues:
            meta_score = 0
        else:
            meta_score = 50
            if any("too short" in iss or "too long" in iss for iss in m_issues):
                meta_score -= 10
            if any("must end with exactly" in iss for iss in m_issues):
                meta_score -= 15
            if any("missing the occasion name" in iss for iss in m_issues):
                meta_score -= 10
            if any("missing details describing" in iss for iss in m_issues):
                meta_score -= 10
            if any("copy-pasted" in iss for iss in m_issues):
                meta_score -= 10
            meta_score = max(0, meta_score)

        s = desc_score + meta_score
        
        # Deduct for duplicate styling
        if p.get("style") in duplicates_map:
            s = max(0, s - 30)
            
        return s

    scores = [(p, score_product(p)) for p in audited_products]
    avg_score   = round(sum(s for _, s in scores) / max(total, 1), 1)
    poor_score  = [(p, s) for p, s in scores if s < 60]
    good_score  = [(p, s) for p, s in scores if s >= 60]

    # ── Category-level quality breakdown ─────────────────────────
    cat_scores: dict[str, list[int]] = {}
    for p, s in scores:
        cat = p.get("category_normalized") or "other"
        cat_scores.setdefault(cat, []).append(s)
    category_quality = sorted([
        {"category": cat,
         "avg_score": round(sum(sl) / max(len(sl), 1), 1),
         "count": len(sl),
         "poor_count": sum(1 for x in sl if x < 60)}
        for cat, sl in cat_scores.items()
    ], key=lambda x: x["avg_score"])

    # ── Flagged items ─────────────────────────────────────────────
    flagged: list[dict] = []
    flagged_styles: set[str] = set()

    # Sort by traffic (pageviews) * score gap, falling back to revenue
    def get_sort_key(p):
        s = score_product(p)
        gap = 100 - s
        pvs = p.get("pageviews_30d") or 0
        opp = pvs * gap
        rev = p.get("revenue_30d") or 0
        return (opp, rev)

    for p in sorted(selling_thin, key=get_sort_key, reverse=True):
        issues = []
        body_desc = p.get("tdo_description") or ""
        issues.extend(check_product_description(body_desc))

        # Meta description issues
        meta_desc = p.get("tdo_meta_description") or ""
        issues.extend(check_meta_description(meta_desc, body_desc))

        style_num = p.get("style")
        if style_num in duplicates_map:
            dup_list = duplicates_map[style_num]
            shared_info = []
            for dp in dup_list:
                t = (dp.get("title") or "").strip()
                v = (dp.get("vendor") or "").strip()
                if len(t) > 60:
                    t = t[:60] + "..."
                shared_info.append(f"'{t}' ({v})")
            issues.append(f"Duplicate style number: this style came {len(dup_list)} times (shared between: {', '.join(shared_info)})")

        pvs = p.get("pageviews_30d") or 0
        s = score_product(p)
        flagged.append({
            "style": p["style"], "vendor": p.get("vendor", ""),
            "title": p.get("title", ""),
            "category": p.get("category_normalized"),
            "issue": "quality_gap", "severity": "high" if s < 60 else "medium",
            "description_words": p.get("description_word_count") or 0,
            "score": s,
            "pageviews_30d": pvs,
            "score_gap": 100 - s,
            "opportunity_score": pvs * (100 - s),
            "issues": issues,
            "description_source": p.get("description_source") or "unknown",
            "action": "Fix description core sections/typos, review meta length/copy-paste, or resolve duplicate style mapping.",
            "description": p.get("tdo_description") or "",
            "meta_description": p.get("tdo_meta_description") or "",
        })
        flagged_styles.add(p["style"])

    # Calculate meta description counters across audited products (created since 2023)
    missing_meta_count = 0
    lazy_copy_count = 0
    meta_too_long_count = 0
    meta_too_short_count = 0
    for p in audited_products:
        m_desc = (p.get("tdo_meta_description") or "").strip()
        b_desc = (p.get("tdo_description") or "").strip()
        if not m_desc:
            missing_meta_count += 1
        else:
            m_len = len(m_desc)
            if m_len < 50:
                meta_too_short_count += 1
            elif m_len > 160:
                meta_too_long_count += 1
            
            c_m = clean_text(m_desc)
            c_b = clean_text(b_desc)
            if c_m and c_b and c_b.startswith(c_m):
                lazy_copy_count += 1

    thin_desc = [p for p in audited_products if (p.get("description_word_count") or 0) < 50]
    no_desc = [p for p in audited_products if (p.get("description_word_count") or 0) == 0]

    impact_metrics = {
        "total_products_audited": total,
        "avg_listing_score": avg_score,
        "score_includes_reviews": False,
        # description
        "thin_description_count": len(thin_desc),
        "thin_description_pct": round(len(thin_desc) / max(total, 1) * 100, 1),
        "no_description_count": len(no_desc),
        "selling_with_thin_desc": len(flagged),
        # meta description metrics
        "missing_meta_description_count": missing_meta_count,
        "lazy_copy_paste_count": lazy_copy_count,
        "meta_too_long_count": meta_too_long_count,
        "meta_too_short_count": meta_too_short_count,
        "meta_description_coverage_pct": round((total - missing_meta_count) / max(total, 1) * 100, 1),
        # draft & duplicate metrics
        "total_draft_count": total_draft_count,
        "draft_count_since_2023": draft_count_since_2023,
        "most_draft_vendor": most_draft_vendor,
        "most_draft_vendor_count": most_draft_vendor_count,
        "duplicate_products_count": duplicate_products_count,
    }

    severity_breakdown = {
        "critical": sum(1 for p in flagged if p.get("score", 100) < 40),
        "high": sum(1 for p in flagged if 40 <= p.get("score", 100) < 60),
        "medium": sum(1 for p in flagged if 60 <= p.get("score", 100) < 80),
        "low": sum(1 for p in flagged if p.get("score", 100) >= 80),
    }

    ai_analysis: dict = {}
    if not skip_ai:
        prev_ai_analysis = None
        use_cached_ai = False
        try:
            with get_db() as conn:
                prev_row = conn.execute(
                    """SELECT summary_json, flagged_items FROM listing_audit_results
                       WHERE audit_type = 'listing_quality' AND window_days = ? AND status = 'completed'
                       ORDER BY completed_at DESC LIMIT 1""",
                    (days,)
                ).fetchone()
                if prev_row:
                    prev_flags = json.loads(prev_row["flagged_items"]) if prev_row["flagged_items"] else []
                    prev_ai_analysis = json.loads(prev_row["summary_json"]) if prev_row["summary_json"] else {}
                    
                    # Create comparison keys based on style and issues
                    prev_keys = set((f.get("style"), tuple(sorted(f.get("issues", [])))) for f in prev_flags if f.get("style"))
                    new_keys = set((f.get("style"), tuple(sorted(f.get("issues", [])))) for f in flagged if f.get("style"))
                    
                    if prev_keys == new_keys and prev_ai_analysis:
                        use_cached_ai = True
        except Exception:
            pass

        if use_cached_ai and prev_ai_analysis:
            ai_analysis = prev_ai_analysis
        else:
            cat_quality_lines = "\n".join(
                f"- {c['category']}: avg score {c['avg_score']}/100, {c['poor_count']} poor listings out of {c['count']}"
                for c in category_quality[:6]
            )
            system_prompt = """You are an expert ecommerce listing quality analyst for a fashion retailer (40k product catalog).
Return JSON analysis exactly matching this schema:
{
  "headline": "string",
  "biggest_conversion_killer": "string",
  "meta_description_finding": "string — interpret meta description issues (missing, incorrect length, or lazy copy-paste)",
  "oos_finding": "string — interpret OOS size gaps on selling products",
  "quick_wins": ["string", "string", "string"],
  "description_strategy": "string",
  "category_priority": "string — which category needs most urgent listing fixes",
  "top_actions": [
    {"action": "string", "products_affected": number, "effort": "low|medium|high", "impact": "high|medium|low"}
  ]
}"""
            user_prompt = f"""Listing Quality Audit ({total} active products):
- Average listing score: {avg_score}/100 (target: aim for >70 across catalog)
- Thin descriptions (<50 words): {len(thin_desc)} ({round(len(thin_desc)/max(total,1)*100,1)}%)
- SELLING products with thin descriptions or meta issues: {len(selling_thin)}
- No description: {len(no_desc)}
- Missing meta descriptions: {missing_meta_count} ({round(missing_meta_count/max(total,1)*100,1)}%)
- Copy-pasted meta descriptions: {lazy_copy_count} ({round(lazy_copy_count/max(total,1)*100,1)}%)
- Meta descriptions too short (<50 chars): {meta_too_short_count}
- Meta descriptions too long (>160 chars): {meta_too_long_count}
- Duplicate products: {duplicate_products_count}

Category quality (worst first):
{cat_quality_lines}

Top 5 products needing fixes:
{chr(10).join(f"- {p['style']} ({p.get('vendor','')}): ${float(p.get('revenue_30d') or 0):.0f} revenue, {p.get('description_word_count',0)} words" for p in sorted(selling_thin, key=lambda x: x.get('revenue_30d') or 0, reverse=True)[:5])}

Provide JSON."""
            ai_analysis = _call_ai(system_prompt, user_prompt, skip=skip_ai)

    # Vendor ranking by issue count
    vendor_issues: dict[str, int] = {}
    for p in flagged:
        v = p.get("vendor") or "Unknown"
        vendor_issues[v] = vendor_issues.get(v, 0) + 1

    # Count total copy/meta/duplicate-flagged items
    impact_metrics["copy_flagged_count"] = len(flagged)

    # Redefine severity breakdown based on score
    severity_breakdown = {
        "critical": sum(1 for p in flagged if p.get("score", 100) < 40),
        "high": sum(1 for p in flagged if 40 <= p.get("score", 100) < 60),
        "medium": sum(1 for p in flagged if 60 <= p.get("score", 100) < 80),
        "low": sum(1 for p in flagged if p.get("score", 100) >= 80),
    }

    # Cap stored flagged_items to top 500 by opportunity score to keep DB manageable
    # (flagged_count retains the real total count for KPI display)
    MAX_STORED_FLAGGED = 500
    stored_flagged = sorted(
        flagged,
        key=lambda x: (x.get("opportunity_score") or 0, x.get("revenue_30d") or 0),
        reverse=True
    )[:MAX_STORED_FLAGGED]

    return {
        "audit_type": "listing_quality",
        "window_days": days,
        "flagged_count": len(flagged),
        "flagged_items": stored_flagged,
        "impact_metrics": impact_metrics,
        "severity_breakdown": severity_breakdown,
        "vendor_ranking": sorted(
            [{"vendor": k, "issues": v} for k, v in vendor_issues.items()],
            key=lambda x: x["issues"], reverse=True
        )[:20],
        "category_quality": category_quality,
        "ai_analysis": ai_analysis,
        "local": {
            "avg_score": avg_score,
            "score_distribution": {
                "excellent": sum(1 for _, s in scores if s >= 80),
                "good": sum(1 for _, s in scores if 60 <= s < 80),
                "poor": sum(1 for _, s in scores if s < 60),
            },
            "size_chart_coverage_pct": round(sum(1 for p in audited_products if p.get("has_size_chart")) / max(total, 1) * 100, 1),
            "duplicates": [
                {
                    "style": style,
                    "vendor": plist[0]["vendor"],
                    "title": plist[0]["title"],
                    "products": plist
                }
                for style, plist in duplicates_map.items()
            ],
            "drafts": [
                {
                    "style": p.get("style"),
                    "vendor": p.get("vendor"),
                    "title": p.get("title"),
                    "created_at": p.get("created_at")
                }
                for p in all_products if p.get("tdo_status") == "draft"
            ]
        },
    }


AUDIT_FUNCTIONS = {
    "inventory_sales": audit_inventory_sales,
    "sku_coverage": audit_sku_coverage,
    "price_anomalies": audit_price_anomalies,
    "tagging": audit_tagging,
    "product_performance": audit_product_performance,
    "listing_quality": audit_listing_quality,
}

def _store_result(conn, result: dict, ai_analysis: dict | None = None):
    is_update = result.get("audit_id") is not None
    summary = ai_analysis if ai_analysis is not None else result.get("ai_analysis", {})
    if is_update:
        conn.execute(
            """UPDATE listing_audit_results
               SET status = 'completed',
                   summary_json = ?, flagged_items = ?, flagged_count = ?, ai_model = ?,
                   impact_metrics = ?, severity_breakdown = ?, vendor_ranking = ?, local_json = ?,
                   completed_at = datetime('now')
               WHERE id = ?""",
            (
                json.dumps(summary), json.dumps(result.get("flagged_items", [])),
                result.get("flagged_count", 0), settings.OPENAI_MODEL,
                json.dumps(result.get("impact_metrics", {})), json.dumps(result.get("severity_breakdown", {})),
                json.dumps(result.get("vendor_ranking", [])), json.dumps(result.get("local", {})),
                result["audit_id"],
            ),
        )
    else:
        cur = conn.execute(
            """INSERT INTO listing_audit_results
               (audit_type, window_days, status, summary_json, flagged_items,
                flagged_count, ai_model, impact_metrics, severity_breakdown,
                vendor_ranking, local_json, completed_at)
               VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))""",
            (
                result["audit_type"], result["window_days"], json.dumps(summary),
                json.dumps(result.get("flagged_items", [])), result.get("flagged_count", 0),
                settings.OPENAI_MODEL, json.dumps(result.get("impact_metrics", {})),
                json.dumps(result.get("severity_breakdown", {})), json.dumps(result.get("vendor_ranking", [])),
                json.dumps(result.get("local", {})),
            ),
        )
        result["audit_id"] = cur.lastrowid

def run_audit(audit_type: str, days: int = 7, skip_ai: bool = False) -> dict[str, Any]:
    fn = AUDIT_FUNCTIONS.get(audit_type)
    if not fn:
        raise ValueError(f"Unknown audit type: {audit_type}")

    with get_db() as conn:
        cur = conn.execute(
            "INSERT INTO listing_audit_results (audit_type, window_days, status, started_at) VALUES (?, ?, 'running', datetime('now'))",
            (audit_type, days),
        )
        audit_id = cur.lastrowid

    try:
        result = fn(days, skip_ai=skip_ai)
        with get_db() as conn:
            _store_result(conn, {**result, "audit_id": audit_id})
            # Clean up older audit results of this type
            conn.execute("DELETE FROM listing_audit_results WHERE audit_type = ? AND id != ?", (audit_type, audit_id))
            conn.commit()
        result["audit_id"] = audit_id
        result["status"] = "completed"
        return result
    except Exception as e:
        with get_db() as conn:
            conn.execute(
                "UPDATE listing_audit_results SET status = 'failed', error = ?, completed_at = datetime('now') WHERE id = ?",
                (str(e), audit_id),
            )
            # Clean up failed audit attempt or other failed ones to prevent pollution
            conn.execute("DELETE FROM listing_audit_results WHERE audit_type = ? AND status = 'failed' AND id != ?", (audit_type, audit_id))
            conn.commit()
        return {"audit_id": audit_id, "audit_type": audit_type, "status": "failed", "error": str(e)}
