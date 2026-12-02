# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


# ── Audit ────────────────────────────────────────────────

def get_audit(start: str, end: str) -> dict:
    ck = _cache_key("audit", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    overview = get_overview(start, end)
    campaigns = overview.get("campaigns", [])

    issues: list[dict] = []

    from datetime import date, timedelta
    from concurrent.futures import ThreadPoolExecutor
    from services.ads.ads_audit_service import fetch_all_landing_pages, check_campaign_landing_pages
    from services.ads_service import fetch_campaign_top_products

    # 1. WoW CTR Drop Calculation Setup
    days = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
    prev_end_d = date.fromisoformat(start) - timedelta(days=1)
    prev_start_d = prev_end_d - timedelta(days=days - 1)
    try:
        prev_overview = get_overview(prev_start_d.isoformat(), prev_end_d.isoformat())
        prev_campaigns = {c["name"].lower(): c for c in prev_overview.get("campaigns", [])}
    except Exception:
        prev_campaigns = {}

    # 2. GA4 Landing Page Setup
    try:
        ga4_landings = fetch_all_landing_pages(date.fromisoformat(start), date.fromisoformat(end))
        ga4_landings_lookup = {k.lower(): v for k, v in ga4_landings.items()}
    except Exception:
        ga4_landings_lookup = {}

    # 3. Shopify Product Inventory Setup
    top_spend_campaigns = [c for c in campaigns if c.get("spend", 0) > 100]
    campaign_products = {}
    seen_keys = set()
    all_products = []

    if top_spend_campaigns:
        import sqlite3
        from services.shopify_service import get_creds_with_valid_token

        def _build_store_domains() -> dict[str, str]:
            domains: dict[str, str] = {}
            for store_key in ("tdo", "wdo", "kos", "im"):
                try:
                    creds = get_creds_with_valid_token(store_key)
                    domains[store_key] = creds.get("shop_domain") or store_key
                except Exception:
                    domains[store_key] = store_key
            return domains

        store_domains = _build_store_domains()

        def batch_lookup_products_from_db(products_list: list[tuple[str, str]], store_domains: dict[str, str]) -> dict[str, list[dict]]:
            if not products_list:
                return {}
            skus = [p[0] for p in products_list if p[0]]
            titles = [p[1] for p in products_list if p[1]]
            results = {}
            if not skus and not titles:
                return results
            try:
                conn = sqlite3.connect(settings.DATA_DB_PATH)
                conn.row_factory = sqlite3.Row
                cursor = conn.cursor()
                chunk_size = 500
                for i in range(0, len(skus), chunk_size):
                    chunk = skus[i:i+chunk_size]
                    placeholders = ",".join("?" for _ in chunk)
                    cursor.execute(
                        f"SELECT product_id, store_name, sku, handle, title, status, total_inventory, image_url "
                        f"FROM products WHERE sku IN ({placeholders})",
                        chunk
                    )
                    for row in cursor.fetchall():
                        store = (row["store_name"] or "").lower().strip()
                        domain = store_domains.get(store) or store or "thedressoutlet.com"
                        prod_data = {
                            "id": str(row["product_id"]) if row["product_id"] else "",
                            "handle": row["handle"] or "",
                            "title": row["title"] or "",
                            "status": row["status"] or "",
                            "total_inventory": row["total_inventory"],
                            "online_url": f"https://{domain}/products/{row['handle']}" if row["handle"] else "",
                            "image_url": row["image_url"] or "",
                            "store": store,
                        }
                        if row["sku"]:
                            results.setdefault(row["sku"].strip(), []).append(prod_data)
                        if row["title"]:
                            results.setdefault(row["title"].strip(), []).append(prod_data)
                for i in range(0, len(titles), chunk_size):
                    chunk = titles[i:i+chunk_size]
                    placeholders = ",".join("?" for _ in chunk)
                    cursor.execute(
                        f"SELECT product_id, store_name, sku, handle, title, status, total_inventory, image_url "
                        f"FROM products WHERE title IN ({placeholders})",
                        chunk
                    )
                    for row in cursor.fetchall():
                        store = (row["store_name"] or "").lower().strip()
                        domain = store_domains.get(store) or store or "thedressoutlet.com"
                        prod_data = {
                            "id": str(row["product_id"]) if row["product_id"] else "",
                            "handle": row["handle"] or "",
                            "title": row["title"] or "",
                            "status": row["status"] or "",
                            "total_inventory": row["total_inventory"],
                            "online_url": f"https://{domain}/products/{row['handle']}" if row["handle"] else "",
                            "image_url": row["image_url"] or "",
                            "store": store,
                        }
                        if row["sku"]:
                            results.setdefault(row["sku"].strip(), []).append(prod_data)
                        if row["title"]:
                            results.setdefault(row["title"].strip(), []).append(prod_data)
                conn.close()
            except Exception as e:
                print(f"[Meta/Audit] Database product lookup failed: {e}")
            return results

        for c in top_spend_campaigns:
            name = c["name"]
            try:
                prods = fetch_campaign_top_products(name, date.fromisoformat(start), date.fromisoformat(end), 50)
            except Exception as e:
                print(f"[Meta/Audit] GA4 campaign products query failed for {name}: {e}")
                prods = []
            campaign_products[name] = prods
            for product in prods:
                sku = str(product.get("sku") or "").strip()
                title = str(product.get("name") or "").strip()
                key = sku or title
                if key and key not in seen_keys:
                    seen_keys.add(key)
                    all_products.append((key, sku, title))

        # Local Database lookup only (no Shopify live fallback)
        db_products_list = [(sku, title) for (_, sku, title) in all_products]
        product_lookup_cache = batch_lookup_products_from_db(db_products_list, store_domains)
        db_hits = sum(1 for v in product_lookup_cache.values() if v)
        print(f"[Meta/Audit] Local DB lookup complete: {db_hits} found from {len(all_products)} unique products")

    def infer_store_from_campaign(campaign_name: str) -> str:
        # All campaigns driving traffic to the GA4 property/ad account are for TDO store products
        return "tdo"

    def shopify_product_info(product: dict, campaign_name: str) -> dict | None:
        """Return pre-fetched Shopify info from parallel lookup cache, matching by store context."""
        sku   = str(product.get("sku")  or "").strip()
        title = str(product.get("name") or "").strip()
        target_store = infer_store_from_campaign(campaign_name)
        
        matches = []
        if sku:
            matches.extend(product_lookup_cache.get(sku.strip()) or [])
        if title:
            matches.extend(product_lookup_cache.get(title.strip()) or [])
            
        if not matches:
            return None
            
        # Try to find store match
        for match in matches:
            if match.get("store") == target_store:
                return match
                
        # Try to find 'tdo' fallback
        for match in matches:
            if match.get("store") == "tdo":
                return match
                
        return matches[0]

    # 4. Perform Campaign Auditing Checks
    for c in campaigns:
        spend = c.get("spend", 0.0)
        purchases = c.get("purchases", 0)
        add_to_cart = c.get("add_to_cart", 0)

        # Checkout Flow Issue Check (ATC vs Purchases drop-off)
        if add_to_cart > 100:
            cart_conv_rate = (purchases / add_to_cart) * 100 if add_to_cart > 0 else 0.0
            if cart_conv_rate < 5.0:
                issues.append({
                    "type": "checkout_flow_issue",
                    "severity": "critical",
                    "campaign": c["name"],
                    "metric": "Cart-to-Purchase Conversion",
                    "value": f"{cart_conv_rate:.1f}%",
                    "recommendation": f"Checkout Flow Friction: Campaign generated {add_to_cart} Add to Carts but only {purchases} purchases (conversion rate {cart_conv_rate:.1f}%). Verify checkout usability, test payment gateways on mobile/desktop, or review shipping/tax rates for unexpected surcharges.",
                })
        purchase_value = c.get("purchase_value", 0.0)
        ctr = c.get("ctr", 0.0)
        frequency = c.get("frequency", 0.0)
        impressions = c.get("impressions", 0)

        # Wasted Spend Check
        if spend > 200 and purchases == 0:
            issues.append({
                "type": "wasted_spend",
                "severity": "critical",
                "campaign": c["name"],
                "metric": "spend",
                "value": f"${spend}",
                "recommendation": "Pause campaign — no purchases with significant spend",
            })
        
        # Low ROAS Check
        if spend > 100 and purchases > 0:
            roas = purchase_value / spend
            if roas < 1.5:
                issues.append({
                    "type": "low_roas",
                    "severity": "warning",
                    "campaign": c["name"],
                    "metric": "ROAS",
                    "value": f"{roas:.1f}x",
                    "recommendation": "Lower budget or refresh creative to improve return",
                })
        
        # Low CTR Check
        if impressions > 5000 and ctr < 0.5:
            issues.append({
                "type": "low_ctr",
                "severity": "warning",
                "campaign": c["name"],
                "metric": "CTR",
                "value": f"{ctr}%",
                "recommendation": "Replace ad images and copy — CTR is below 0.5%",
            })

        # Ad Fatigue Check / Smart WoW fatigue check
        prev_c = prev_campaigns.get(c["name"].lower())
        if prev_c and frequency > 3.0:
            curr_ctr = ctr
            prev_ctr = prev_c.get("ctr", 0.0)
            if prev_ctr > 0:
                ctr_drop = (prev_ctr - curr_ctr) / prev_ctr * 100
                if ctr_drop > 35.0:
                    issues.append({
                        "type": "ad_fatigue",
                        "severity": "warning",
                        "campaign": c["name"],
                        "metric": "CTR Drop (WoW)",
                        "value": f"{ctr_drop:.1f}% drop",
                        "recommendation": f"Refresh ad creatives — frequency is {frequency}x and CTR has dropped by {ctr_drop:.1f}% WoW (from {prev_ctr}% to {curr_ctr}%)",
                    })
        elif frequency > 5 and purchases < 5:
            issues.append({
                "type": "ad_fatigue",
                "severity": "warning",
                "campaign": c["name"],
                "metric": "frequency",
                "value": f"{frequency}x",
                "recommendation": "Refresh audience or rotate ads — frequency is high with low conversions",
            })

        # Landing Page Health Check
        if spend > 100:
            c_landings = ga4_landings_lookup.get(c["name"].lower(), [])
            if c_landings:
                paths = [p["landing_page"] for p in c_landings]
                url_statuses = check_campaign_landing_pages(paths)
                for p in c_landings:
                    path = p["landing_page"]
                    br = p.get("bounce_rate", 0.0)
                    status = url_statuses.get(path, {"is_404": False, "status_code": 200})
                    
                    full_url = path
                    if full_url.startswith("/"):
                        full_url = f"https://thedressoutlet.com{full_url}"

                    if status["is_404"]:
                        issues.append({
                            "type": "broken_landing_page",
                            "severity": "critical",
                            "campaign": c["name"],
                            "metric": "Status Code",
                            "value": "404 Not Found",
                            "recommendation": f"Landing page '{path}' returns a 404 error. Pause campaign or update landing page URL.",
                            "url": full_url,
                        })
                        break
                    elif br > 90.0:
                        issues.append({
                            "type": "broken_landing_page",
                            "severity": "critical",
                            "campaign": c["name"],
                            "metric": "Bounce Rate",
                            "value": f"{br}%",
                            "recommendation": f"Landing page '{path}' bounce rate is {br}%. Pause campaign or optimize page layout and speed.",
                            "url": full_url,
                        })
                        break

        # Low-Stock campaign alert
        if spend > 100:
            prods = campaign_products.get(c["name"], [])
            low_stock_details = []
            first_online_url = None
            first_shopify_url = None
            for product in prods:
                sku = str(product.get("sku") or "").strip()
                title = str(product.get("name") or "").strip()
                info = shopify_product_info(product, c["name"])
                if info:
                    inv = info.get("total_inventory")
                    if isinstance(inv, int) and inv < 5:
                        low_stock_details.append(f"{product.get('name')} (SKU: {product.get('sku')}, stock: {inv})")
                        if not first_online_url:
                            first_online_url = info.get("online_url")
                            from services.shopify_service import get_store_creds
                            try:
                                creds = get_store_creds(info["store"])
                                shop_domain = creds.get("shop_domain")
                                if shop_domain and info.get("id"):
                                    first_shopify_url = f"https://{shop_domain}/admin/products/{info['id']}"
                            except Exception:
                                pass
            if low_stock_details:
                issues.append({
                    "type": "low_stock_campaign",
                    "severity": "warning",
                    "campaign": c["name"],
                    "metric": "Stock Level",
                    "value": f"{len(low_stock_details)} product(s) low stock",
                    "recommendation": f"Pause campaign or adjust targeting — high spend on products with low stock: {', '.join(low_stock_details[:2])}",
                    "url": first_online_url,
                    "shopify_url": first_shopify_url,
                })

            # Audience Targeting Mismatch
            clicks = c.get("clicks", 0)
            cpc = c.get("cpc", 0.0)
            cpm = c.get("cpm", 0.0)
            if clicks > 120 and purchases == 0:
                issues.append({
                    "type": "audience_mismatch",
                    "severity": "warning",
                    "campaign": c["name"],
                    "metric": "Conversion Rate",
                    "value": "0.0% (0 / clicks)",
                    "recommendation": f"High clicks ({clicks}) but 0 purchases. The target audience may not be highly intent or creative messaging is misleading.",
                })
            elif clicks > 150 and purchases > 0:
                cr = purchases / clicks
                if cr < 0.005:
                    issues.append({
                        "type": "audience_mismatch",
                        "severity": "warning",
                        "campaign": c["name"],
                        "metric": "Conversion Rate",
                        "value": f"{cr*100:.2f}%",
                        "recommendation": f"Low conversion rate ({cr*100:.2f}%). Traffic is clicking but not converting, indicating a possible target audience misalignment.",
                    })

            # Demographic Age Mismatch check
            demo = c.get("demographics")
            if demo and isinstance(demo, dict) and "age_groups" in demo:
                age_groups = demo["age_groups"]
                total_age_spend = sum(float(g.get("spend", 0.0)) for g in age_groups.values())
                if total_age_spend > 50.0:
                    name_lower = c["name"].lower()
                    is_prom = "prom" in name_lower or "grad" in name_lower or "teen" in name_lower
                    is_mob = "mob" in name_lower or "mother" in name_lower or "grandmother" in name_lower
                    
                    if is_prom:
                        # Target age is 18-24, 25-34
                        mismatch_spend = sum(float(g.get("spend", 0.0)) for age, g in age_groups.items() if age not in ("18-24", "25-34"))
                        mismatch_pct = (mismatch_spend / total_age_spend) * 100
                        if mismatch_pct > 55.0:
                            non_target_ages = [age for age, g in age_groups.items() if age not in ("18-24", "25-34") and float(g.get("spend", 0.0)) > 0.0]
                            issues.append({
                                "type": "audience_mismatch",
                                "severity": "warning",
                                "campaign": c["name"],
                                "metric": "Age Target Mismatch",
                                "value": f"{mismatch_pct:.1f}% mismatch",
                                "recommendation": f"Age Mismatch: Campaign targets Prom/Youth (18-34), but {mismatch_pct:.1f}% of spend went to older groups ({', '.join(non_target_ages)}). Apply age target exclusions in Ads Manager.",
                            })
                    elif is_mob:
                        # Target age is 45-54, 55-64, 65+
                        mismatch_spend = sum(float(g.get("spend", 0.0)) for age, g in age_groups.items() if age not in ("45-54", "55-64", "65+"))
                        mismatch_pct = (mismatch_spend / total_age_spend) * 100
                        if mismatch_pct > 55.0:
                            non_target_ages = [age for age, g in age_groups.items() if age not in ("45-54", "55-64", "65+") and float(g.get("spend", 0.0)) > 0.0]
                            issues.append({
                                "type": "audience_mismatch",
                                "severity": "warning",
                                "campaign": c["name"],
                                "metric": "Age Target Mismatch",
                                "value": f"{mismatch_pct:.1f}% mismatch",
                                "recommendation": f"Age Mismatch: Campaign targets Mother of the Bride / Mature (45-65+), but {mismatch_pct:.1f}% of spend went to younger groups ({', '.join(non_target_ages)}). Adjust campaign targeting or creatives.",
                            })

            # High CPM Saturation Alert
            if spend > 100 and cpm > 45.0:
                issues.append({
                    "type": "high_cpm_saturation",
                    "severity": "info",
                    "campaign": c["name"],
                    "metric": "CPM",
                    "value": f"${cpm:.2f}",
                    "recommendation": f"CPM is very high (${cpm:.2f}), indicating high competition or narrow targeting. Try expanding the audience size.",
                })

            # High CPC click cost alert
            if spend > 100 and cpc > 2.5:
                issues.append({
                    "type": "high_cpc",
                    "severity": "warning",
                    "campaign": c["name"],
                    "metric": "CPC",
                    "value": f"${cpc:.2f}",
                    "recommendation": f"Average click cost is high (${cpc:.2f}). Consider testing new creative concepts or headlines to increase click relevance.",
                })

    # Breakdown-level issues
    breakdowns = get_breakdowns(start, end)
    for p in breakdowns.get("platforms", []):
        if p.get("purchases", 0) > 0:
            platform_roas = p["purchase_value"] / p["spend"] if p["spend"] else 0
            overall_roas = overview.get("overall_roas", 0)
            if overall_roas and platform_roas < overall_roas * 0.5:
                issues.append({
                    "type": "placement_waste",
                    "severity": "info",
                    "campaign": f"Platform: {p['platform']}",
                    "metric": "ROAS",
                    "value": f"{platform_roas:.1f}x",
                    "recommendation": f"{p['platform']} ROAS is half the account average — consider reducing budget",
                })

    # Fetch active ad sets and detect targeting overlaps
    try:
        adset_path = f"{_account_id()}/adsets"
        adset_params = {
            "fields": "id,name,campaign{id,name},effective_status,targeting",
            "limit": 250,
        }
        adset_body = _call_graph(adset_path, adset_params)
        raw_adsets = adset_body.get("data", [])
        active_adsets = [a for a in raw_adsets if a.get("effective_status") == "ACTIVE" and a.get("targeting")]
        
        for idx1, a1 in enumerate(active_adsets):
            for idx2, a2 in enumerate(active_adsets[idx1+1:]):
                overlap_res = _check_audience_overlap(a1, a2)
                if overlap_res:
                    camp_name = a1.get("campaign", {}).get("name") or "Meta Ad Account"
                    issues.append({
                        "type": "audience_overlap",
                        "severity": "warning",
                        "campaign": camp_name,
                        "metric": "Audience Overlap",
                        "value": overlap_res["detail"],
                        "recommendation": f"Audience Overlap found between Ad Set '{a1['name']}' and Ad Set '{a2['name']}' ({overlap_res['detail']}). Combine them or use strict audience exclusions in Meta Ads Manager.",
                    })
    except Exception as e:
        print(f"[Meta/Audit] Failed to fetch targeting overlap: {e}")

    summary = {
        "total_issues": len(issues),
        "wasted_spend": sum(1 for i in issues if i["type"] == "wasted_spend"),
        "low_roas": sum(1 for i in issues if i["type"] == "low_roas"),
        "low_ctr": sum(1 for i in issues if i["type"] == "low_ctr"),
        "ad_fatigue": sum(1 for i in issues if i["type"] == "ad_fatigue"),
        "placement_waste": sum(1 for i in issues if i["type"] == "placement_waste"),
        "broken_landing_page": sum(1 for i in issues if i["type"] == "broken_landing_page"),
        "low_stock_campaign": sum(1 for i in issues if i["type"] == "low_stock_campaign"),
        "audience_mismatch": sum(1 for i in issues if i["type"] == "audience_mismatch"),
        "high_cpm_saturation": sum(1 for i in issues if i["type"] == "high_cpm_saturation"),
        "high_cpc": sum(1 for i in issues if i["type"] == "high_cpc"),
        "audience_overlap": sum(1 for i in issues if i["type"] == "audience_overlap"),
        "checkout_flow_issue": sum(1 for i in issues if i["type"] == "checkout_flow_issue"),
    }

    result = {"summary": summary, "issues": issues}
    _cache_set(ck, result, 900)
    return result


def get_ad_placements(start: str, end: str) -> dict:
    """Return delivered placements independently of creative/demographic lookups."""
    key = _cache_key("ad_placements:v1", start, end)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    fields = "ad_id,spend,impressions,clicks,actions,action_values"
    params = {"level": "ad", "time_range": json.dumps({"since": start, "until": end}),
              "breakdowns": "publisher_platform,platform_position"}
    try:
        rows = _call_meta(ACCOUNT_ID, fields, params)
    except (requests.Timeout, requests.ConnectionError):
        rows = _call_meta(ACCOUNT_ID, fields, params, timeout=60)
    by_ad = {}
    for row in rows:
        ad_id = str(row.get("ad_id") or "")
        if not ad_id:
            continue
        by_ad.setdefault(ad_id, []).append({
            "channel": row.get("publisher_platform") or "unknown",
            "position": row.get("platform_position") or "unknown",
            "spend": float(row.get("spend") or 0),
            "impressions": int(row.get("impressions") or 0),
            "clicks": int(row.get("clicks") or 0),
            "purchases": _action_int(row.get("actions"), "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase"),
            "purchase_value": _get_action_value(row.get("action_values"), "purchase"),
        })
    result = {"placements_by_ad": by_ad}
    _cache_set(key, result, 300)
    return result


def get_meta_gallery(start: str, end: str, summary: bool = False) -> dict:
    """Fetch all ads with thumbnails, placement breakdowns, demographic breakdowns,
    and organic post engagement/comments for the selected date range.
    Cached for 5 minutes.
    """
    ck = _cache_key("meta_gallery:v6:summary" if summary else "meta_gallery:v6", start, end)
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    # 1. Fetch performance & placement splits
    fields = ",".join([
        "campaign_name", "adset_name", "adset_id", "campaign_id", "ad_id", "ad_name",
        "spend", "impressions", "reach", "clicks", "actions", "action_values"
    ])
    def fetch_performance(timeout, with_placements=True):
        return _call_meta(
            ACCOUNT_ID,
            fields,
            {
                "level": "ad",
                "time_range": f'{{"since":"{start}","until":"{end}"}}',
                **({"breakdowns": "publisher_platform,platform_position"} if with_placements else {}),
            },
            timeout=timeout,
        )
    # Required report data must not become a successful empty cached response.
    warnings = []
    try:
        raw_placements = fetch_performance(30, with_placements=not summary)
    except requests.Timeout:
        # Ad totals remain useful when the more expensive placement split times out.
        raw_placements = fetch_performance(60, with_placements=False)
        if not summary:
            warnings.append("Placement breakdown is temporarily unavailable. Ad totals and creatives are shown.")

    # 2. Fetch demographic splits (age, gender)
    try:
        raw_demographics = [] if summary else _call_meta(
            ACCOUNT_ID,
            "ad_id,spend,actions",
            {
                "level": "ad",
                "time_range": f'{{"since":"{start}","until":"{end}"}}',
                "breakdowns": "age,gender",
            },
        )
    except Exception as e:
        print(f"[Meta/Gallery] Failed to fetch demographics: {e}")
        raw_demographics = []

    # Aggregate Placements by Ad ID
    ad_map: dict[str, dict] = {}
    for r in raw_placements:
        ad_id = str(r.get("ad_id") or "")
        if not ad_id:
            continue
        if ad_id not in ad_map:
            ad_map[ad_id] = {
                "id": ad_id,
                "name": r.get("ad_name") or "Unknown Ad",
                "adset_id": str(r.get("adset_id") or ""),
                "campaign_id": str(r.get("campaign_id") or ""),
                "campaign_name": r.get("campaign_name") or "",
                "adset_name": r.get("adset_name") or "",
                "spend": 0.0,
                "impressions": 0,
                "reach": 0,
                "clicks": 0,
                "purchases": 0,
                "purchase_value": 0.0,
                "video_views": 0,
                "placements": [],
                "raw_actions": [],
            }
        
        entry = ad_map[ad_id]
        spend = float(r.get("spend", 0) or 0)
        impressions = int(float(r.get("impressions", 0) or 0))
        reach = int(float(r.get("reach", 0) or 0))
        clicks = int(float(r.get("clicks", 0) or 0))
        purchases = _action_int(r.get("actions"), "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase")
        purchase_value = _get_action_value(r.get("action_values"), "purchase")
        video_views = _action_int(r.get("actions"), "video_view", "video_play")
        raw_actions = r.get("actions") or []

        entry["spend"] += spend
        entry["impressions"] += impressions
        entry["reach"] += reach
        entry["clicks"] += clicks
        entry["purchases"] += purchases
        entry["purchase_value"] += purchase_value
        entry["video_views"] += video_views
        entry["raw_actions"].extend(raw_actions)

        channel = r.get("publisher_platform")
        position = r.get("platform_position")
        if channel:
            entry["placements"].append({
                "channel": channel,
                "position": position or "unknown",
                "spend": round(spend, 2),
                "impressions": impressions,
                "clicks": clicks,
                "purchases": purchases,
                "purchase_value": round(purchase_value, 2)
            })

    ad_ids = list(ad_map.keys())

    # Aggregate Demographics by Ad ID
    ad_demo_map = {}
    for r in raw_demographics:
        ad_id = str(r.get("ad_id") or "")
        if not ad_id or ad_id not in ad_map:
            continue
        gender = r.get("gender", "unknown")
        age = r.get("age", "unknown")
        spend = float(r.get("spend", 0))
        purchases = int(_action_int(r.get("actions"), "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase"))

        if ad_id not in ad_demo_map:
            ad_demo_map[ad_id] = {
                "female": {"spend": 0.0, "purchases": 0},
                "male": {"spend": 0.0, "purchases": 0},
                "other": {"spend": 0.0, "purchases": 0},
                "age_groups": {}
            }
            
        category = "other"
        if gender == "female":
            category = "female"
        elif gender == "male":
            category = "male"
            
        ad_demo_map[ad_id][category]["spend"] += spend
        ad_demo_map[ad_id][category]["purchases"] += purchases
        
        if age not in ad_demo_map[ad_id]["age_groups"]:
            ad_demo_map[ad_id]["age_groups"][age] = {
                "spend": 0.0,
                "purchases": 0,
                "female": 0.0,
                "female_purchases": 0,
                "male": 0.0,
                "male_purchases": 0,
                "other": 0.0,
                "other_purchases": 0,
            }
        ad_demo_map[ad_id]["age_groups"][age]["spend"] += spend
        ad_demo_map[ad_id]["age_groups"][age]["purchases"] += purchases
        ad_demo_map[ad_id]["age_groups"][age][category] += spend
        ad_demo_map[ad_id]["age_groups"][age][f"{category}_purchases"] += purchases

    # Fetch creatives and statuses
    from concurrent.futures import ThreadPoolExecutor, as_completed
    with ThreadPoolExecutor(max_workers=5) as pool:
        f_creatives = pool.submit(_fetch_ad_creatives, ad_ids)
        f_statuses  = pool.submit(_fetch_ad_statuses,  ad_ids)
        
    creative_map = f_creatives.result()
    status_map   = f_statuses.result()
    adset_catalog_media_map = {} if summary else _fetch_adset_catalog_media(
        sorted({entry.get("adset_id", "") for entry in ad_map.values() if entry.get("adset_id")})
    )

    # Fetch organic post engagement/comments for ads that have a story_id
    def _fetch_post_engagement(ad_id: str, story_id: str) -> dict:
        if not story_id:
            return {"likes": 0, "comments_count": 0, "shares": 0, "comments": []}
        try:
            # Call Graph API to get post engagement & recent comments
            fields = "full_picture,picture,attachments{media,subattachments,media_type,type,title,url},comments.limit(10){id,message,created_time,from,like_count},likes.summary(true),shares"
            res = _call_graph(story_id, {"fields": fields})
            
            likes = res.get("likes", {}).get("summary", {}).get("total_count", 0)
            shares = res.get("shares", {}).get("count", 0)
            
            raw_comments = res.get("comments", {}).get("data", [])
            comments = []
            for c in raw_comments:
                comments.append({
                    "id": c.get("id"),
                    "text": c.get("message") or "",
                    "timestamp": c.get("created_time"),
                    "username": c.get("from", {}).get("name") or "User",
                    "like_count": c.get("like_count", 0)
                })
                
            return {
                "likes": likes,
                "comments_count": len(raw_comments),
                "shares": shares,
                "comments": comments,
                "media_url": _first_story_media_url(res),
                "media_urls": _story_media_urls(res),
                "permission_denied": False
            }
        except Exception as e:
            # Post might be deleted, or lacks permissions
            return {
                "likes": 0,
                "comments_count": 0,
                "shares": 0,
                "comments": [],
                "media_url": "",
                "media_urls": [],
                "permission_denied": True
            }

    story_ids_to_fetch = {}
    for ad_id in ([] if summary else ad_ids):
        c_info = creative_map.get(ad_id, {})
        story_id = c_info.get("story_id")
        if story_id:
            story_ids_to_fetch[ad_id] = story_id

    # Fetch post engagement in parallel
    post_engagement_map = {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        futures = {pool.submit(_fetch_post_engagement, ad_id, sid): ad_id for ad_id, sid in story_ids_to_fetch.items()}
        for fut in as_completed(futures):
            ad_id = futures[fut]
            try:
                post_engagement_map[ad_id] = fut.result()
            except Exception:
                post_engagement_map[ad_id] = {
                    "likes": 0,
                    "comments_count": 0,
                    "shares": 0,
                    "comments": [],
                    "media_url": "",
                    "media_urls": [],
                    "permission_denied": True
                }

    allowed_statuses = {"ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW"}
    ads = []
    for ad_id, entry in ad_map.items():
        status_info = status_map.get(ad_id, {})
        status_str = status_info.get("effective_status", "UNKNOWN").upper()
        if status_str != "UNKNOWN" and status_str not in allowed_statuses:
            continue
            
        creative = creative_map.get(ad_id, {})
        ad_demo = ad_demo_map.get(ad_id, {
            "female": {"spend": 0.0, "purchases": 0},
            "male": {"spend": 0.0, "purchases": 0},
            "other": {"spend": 0.0, "purchases": 0},
            "age_groups": {}
        })

        # Round demographic floats
        for key in ad_demo:
            if key == "age_groups":
                for age_grp in ad_demo[key]:
                    ad_demo[key][age_grp]["spend"] = round(ad_demo[key][age_grp]["spend"], 2)
                    ad_demo[key][age_grp]["female"] = round(ad_demo[key][age_grp]["female"], 2)
                    ad_demo[key][age_grp]["male"] = round(ad_demo[key][age_grp]["male"], 2)
                    ad_demo[key][age_grp]["other"] = round(ad_demo[key][age_grp]["other"], 2)
            else:
                ad_demo[key]["spend"] = round(ad_demo[key]["spend"], 2)

        post_engagement = post_engagement_map.get(ad_id, {
            "likes": 0,
            "comments_count": 0,
            "shares": 0,
            "comments": [],
            "permission_denied": True
        })

        # Fallback to ad marketing actions if Graph API post call returned 0 or failed
        ad_actions = entry.get("raw_actions", [])
        if post_engagement.get("likes") == 0:
            post_engagement["likes"] = _action_int(ad_actions, "post_reaction", "like")
        if post_engagement.get("comments_count") == 0:
            post_engagement["comments_count"] = _action_int(ad_actions, "comment", "post_comment")
        if post_engagement.get("shares") == 0:
            post_engagement["shares"] = _action_int(ad_actions, "post_share")

        spend = entry["spend"]
        pv = entry["purchase_value"]
        
        # Build direct Facebook / Instagram preview link
        story_id = creative.get("story_id")
        preview_url = ""
        if story_id:
            # Standard URL format for a Facebook page post
            preview_url = f"https://www.facebook.com/{story_id}"

        thumbnail_url = creative.get("thumbnail_url", "")
        image_url = creative.get("image_url", "")
        media_urls = _unique_media_urls(creative.get("media_urls") or [])
        thumbnail_source = creative.get("thumbnail_source") or ("creative" if thumbnail_url or image_url else "none")
        if not thumbnail_url and post_engagement.get("media_url"):
            thumbnail_url = post_engagement["media_url"]
            image_url = post_engagement["media_url"]
            thumbnail_source = "story"
        media_urls = _unique_media_urls([
            thumbnail_url,
            image_url,
            *media_urls,
            *(post_engagement.get("media_urls") or []),
        ])
        if not thumbnail_url:
            catalog_media_urls = adset_catalog_media_map.get(entry.get("adset_id", ""), [])
            if catalog_media_urls:
                thumbnail_url = catalog_media_urls[0]
                image_url = catalog_media_urls[0]
                thumbnail_source = "catalog"
                media_urls = _unique_media_urls([*catalog_media_urls, *media_urls])
        if not thumbnail_url:
            product_image_url = _product_image_for_landing_page(creative.get("landing_page_url", ""))
            if product_image_url:
                thumbnail_url = product_image_url
                image_url = product_image_url
                thumbnail_source = "product"
                media_urls = _unique_media_urls([product_image_url, *media_urls])

        ads.append({
            **entry,
            "effective_status": status_str,
            "spend": round(spend, 2),
            "purchase_value": round(pv, 2),
            "roas": round(pv / spend, 2) if spend > 0 else 0.0,
            "ctr": round((entry["clicks"] / entry["impressions"] * 100), 2) if entry["impressions"] > 0 else 0.0,
            "cpc": round((spend / entry["clicks"]), 2) if entry["clicks"] > 0 else 0.0,
            "cpm": round((spend / entry["impressions"] * 1000), 2) if entry["impressions"] > 0 else 0.0,
            "frequency": round((entry["impressions"] / entry["reach"]), 2) if entry["reach"] > 0 else 0.0,
            "thumbnail_url": thumbnail_url,
            "image_url": image_url,
            "media_urls": media_urls,
            "thumbnail_source": thumbnail_source,
            "video_url": creative.get("video_url", ""),
            "landing_page_url": creative.get("landing_page_url", ""),
            "cta_type": creative.get("cta_type", ""),
            "creative_format": creative.get("creative_format", "unknown"),
            "preview_url": preview_url,
            "demographics": ad_demo,
            "post_engagement": post_engagement,
        })

    ads.sort(key=lambda x: x["spend"], reverse=True)
    result = {"ads": ads, "warnings": warnings}
    _cache_set(ck, result, 60 if warnings else 300)
    return result


def get_meta_organic(platform: str, start: str = None, end: str = None) -> dict:
    """Fetch organic posts/media from either Facebook Page or Instagram Business Account.
    Automatically discovers Page ID and Instagram Business Account ID and filters by date range.
    """
    ck = f"meta_organic:{platform}:{start}:{end}"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    import requests
    import datetime
    
    posts = []
    
    # Parse dates if provided
    start_dt = None
    end_dt = None
    if start and end:
        try:
            start_dt = datetime.datetime.strptime(start, "%Y-%m-%d")
            # Set end_dt to the end of that day (23:59:59)
            end_dt = datetime.datetime.strptime(end, "%Y-%m-%d") + datetime.timedelta(days=1)
        except Exception as date_err:
            print(f"[Meta/Organic] Date parsing error: {date_err}")

    try:
        # Discover connected pages
        pages_res = _call_graph("me/accounts")
        pages = pages_res.get("data", [])
        if not pages:
            return {"posts": []}
        
        # We take the first page
        page = pages[0]
        page_id = page.get("id")
        page_token = page.get("access_token")

        if platform == "facebook":
            # Fetch Facebook Page feed with paging (up to 500 posts max)
            req_url = f"https://graph.facebook.com/{API_VERSION}/{page_id}/feed"
            params = {
                "access_token": page_token,
                "fields": "id,message,story,created_time,full_picture,permalink_url,shares,likes.summary(true),comments.summary(true)",
                "limit": 100
            }
            if start_dt and end_dt:
                params["since"] = int(start_dt.timestamp())
                params["until"] = int(end_dt.timestamp())

            raw_posts = []
            while req_url and len(raw_posts) < 500:
                r = requests.get(req_url, params=params, timeout=10)
                res = r.json()
                if "error" in res:
                    print(f"FB Page feed page error: {res['error']}")
                    break
                
                page_data = res.get("data", [])
                if not page_data:
                    break
                raw_posts.extend(page_data)
                
                req_url = res.get("paging", {}).get("next")
                params = None # parameters are encoded in the next URL

            def _fetch_fb_post_video_views(post_id: str) -> int:
                try:
                    res = requests.get(
                        f"https://graph.facebook.com/{API_VERSION}/{post_id}/insights",
                        params={"access_token": page_token, "metric": "post_video_views"},
                        timeout=30,
                    ).json()
                    for item in res.get("data", []):
                        if item.get("name") == "post_video_views" and item.get("period") == "lifetime":
                            return int(item.get("values", [{}])[0].get("value") or 0)
                except Exception:
                    pass
                return 0

            from concurrent.futures import ThreadPoolExecutor, as_completed
            fb_views_map = {}
            with ThreadPoolExecutor(max_workers=5) as pool:
                futures = {pool.submit(_fetch_fb_post_video_views, p.get("id")): p.get("id") for p in raw_posts if p.get("id")}
                for fut in as_completed(futures):
                    post_id = futures[fut]
                    fb_views_map[post_id] = fut.result()

            for p in raw_posts:
                msg = p.get("message") or p.get("story") or "No text content"
                likes = p.get("likes", {}).get("summary", {}).get("total_count", 0)
                comments = p.get("comments", {}).get("summary", {}).get("total_count", 0)
                shares = p.get("shares", {}).get("count", 0)
                post_id = p.get("id")
                
                posts.append({
                    "id": post_id,
                    "name": msg,
                    "campaign_name": "Organic Facebook Post",
                    "adset_name": "Organic Page Feed",
                    "effective_status": "ACTIVE",
                    "created_time": p.get("created_time"),
                    "thumbnail_url": p.get("full_picture") or "",
                    "media_url": p.get("full_picture") or "",
                    "preview_url": p.get("permalink_url") or "",
                    "video_views": fb_views_map.get(post_id, 0),
                    "demographics": {
                        "female": {"spend": 0.0, "purchases": 0},
                        "male": {"spend": 0.0, "purchases": 0},
                        "other": {"spend": 0.0, "purchases": 0},
                        "age_groups": {}
                    },
                    "placements": [],
                    "post_engagement": {
                        "likes": likes,
                        "comments_count": comments,
                        "shares": shares,
                        "comments": [],
                        "permission_denied": True
                    }
                })

        elif platform == "instagram":
            # Fetch Instagram Business Account
            ig_res = _call_graph(f"{page_id}", {"fields": "instagram_business_account{id,username}"})
            ig_acct = ig_res.get("instagram_business_account")
            if not ig_acct:
                return {"posts": []}
            ig_id = ig_acct.get("id")

            # Fetch Instagram media with paging (retrieve up to 500)
            req_url = f"https://graph.facebook.com/{API_VERSION}/{ig_id}/media"
            params = {
                "access_token": page_token,
                "fields": "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
                "limit": 100
            }
            raw_media = []
            while req_url and len(raw_media) < 500:
                r = requests.get(req_url, params=params, timeout=30)
                res = r.json()
                if "error" in res:
                    print(f"IG media page error: {res['error']}")
                    break
                
                page_data = res.get("data", [])
                if not page_data:
                    break
                
                # Filter by date range on backend for Instagram (since/until is not supported by IG /media edge)
                if start_dt and end_dt:
                    for m in page_data:
                        ts_str = m.get("timestamp")
                        if ts_str:
                            try:
                                item_dt = datetime.datetime.strptime(ts_str[:19], "%Y-%m-%dT%H:%M:%S")
                                if start_dt <= item_dt <= end_dt:
                                    raw_media.append(m)
                            except Exception:
                                raw_media.append(m)
                        else:
                            raw_media.append(m)
                else:
                    raw_media.extend(page_data)

                req_url = res.get("paging", {}).get("next")
                params = None

            # Fetch per-media IG insights. Not every media type/account permission
            # returns every metric, so missing metrics stay at 0.
            def _fetch_ig_media_insights(media_id: str, mtype: str) -> dict:
                metrics = ["shares", "reposts", "views"]
                if mtype in ("VIDEO", "REELS"):
                    metrics.append("ig_reels_avg_watch_time")

                def _extract_values(payload: dict) -> dict:
                    extracted = {}
                    for item in payload.get("data", []):
                        name = item.get("name")
                        value = item.get("values", [{}])[0].get("value", 0)
                        if name:
                            extracted[name] = value
                    return extracted

                try:
                    ins = _call_graph(f"{media_id}/insights", {"metric": ",".join(metrics)})
                    values = _extract_values(ins)
                except Exception:
                    values = {}
                    for metric in metrics:
                        try:
                            values.update(_extract_values(_call_graph(f"{media_id}/insights", {"metric": metric})))
                        except Exception:
                            continue

                shares = int(values.get("shares") or 0)
                reposts = int(values.get("reposts") or 0)
                return {
                    "views": int(values.get("views") or 0),
                    "shares": shares + reposts,
                    "reposts": reposts,
                    "avg_watch_time_ms": int(values.get("ig_reels_avg_watch_time") or 0),
                }

            # Concurrently fetch IG insights
            from concurrent.futures import ThreadPoolExecutor, as_completed
            insights_map = {}
            with ThreadPoolExecutor(max_workers=5) as pool:
                futures = {pool.submit(_fetch_ig_media_insights, m.get("id"), m.get("media_type")): m.get("id") for m in raw_media}
                for fut in as_completed(futures):
                    mid = futures[fut]
                    insights_map[mid] = fut.result()

            for m in raw_media:
                cap = m.get("caption") or "No caption"
                likes = m.get("like_count") or 0
                comments = m.get("comments_count") or 0
                mid = m.get("id")
                insights = insights_map.get(mid, {})
                views = insights.get("views", 0)
                shares = insights.get("shares", 0)
                
                thumb = m.get("thumbnail_url") or m.get("media_url") or ""

                posts.append({
                    "id": mid,
                    "name": cap,
                    "campaign_name": f"Organic Instagram {m.get('media_type', 'Post').title()}",
                    "adset_name": "Organic Instagram Feed",
                    "effective_status": "ACTIVE",
                    "created_time": m.get("timestamp"),
                    "thumbnail_url": thumb,
                    "media_url": m.get("media_url") or thumb,
                    "preview_url": m.get("permalink") or "",
                    "video_views": views,
                    "demographics": {
                        "female": {"spend": 0.0, "purchases": 0},
                        "male": {"spend": 0.0, "purchases": 0},
                        "other": {"spend": 0.0, "purchases": 0},
                        "age_groups": {}
                    },
                    "placements": [],
                    "post_engagement": {
                        "likes": likes,
                        "comments_count": comments,
                        "shares": shares,
                        "reposts": insights.get("reposts", 0),
                        "comments": [],
                        "permission_denied": True
                    }
                })
    except Exception as e:
        print(f"[Meta/Organic] Failed to fetch organic posts: {e}")
        return {"posts": []}

    result = {"posts": posts}
    _cache_set(ck, result, 300) # cache for 5 minutes
    return result


def get_meta_account_insights(platform: str) -> dict:
    """Fetch overall account follower demographics (Age/Gender) and profile stats."""
    ck = f"meta_account_insights:{platform}"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    import datetime
    end_d = datetime.date.today()
    start_d = end_d - datetime.timedelta(days=28)
    since_ts = int(datetime.datetime.combine(start_d, datetime.time.min).timestamp())
    until_ts = int(datetime.datetime.combine(end_d, datetime.time.max).timestamp())

    result = {
        "followers": 0,
        "demographics": None,
        "trends": None
    }
    try:
        pages_res = _call_graph("me/accounts")
        pages = pages_res.get("data", [])
        if not pages:
            return result
        
        # We take the first page
        page = pages[0]
        page_id = page.get("id")
        page_token = page.get("access_token")

        if platform == "instagram":
            # 1. Get linked IG account details
            ig_res = _call_graph(f"{page_id}", {"fields": "instagram_business_account{id,username,followers_count}"})
            ig_acct = ig_res.get("instagram_business_account")
            if ig_acct:
                ig_id = ig_acct.get("id")
                result["followers"] = ig_acct.get("followers_count", 0)

                # 2. Get Gender breakdown
                gender_res = _call_graph(f"{ig_id}/insights", {
                    "metric": "follower_demographics",
                    "metric_type": "total_value",
                    "breakdown": "gender",
                    "period": "lifetime"
                })
                
                # 3. Get Age breakdown
                age_res = _call_graph(f"{ig_id}/insights", {
                    "metric": "follower_demographics",
                    "metric_type": "total_value",
                    "breakdown": "age",
                    "period": "lifetime"
                })

                # Extract gender values
                gender_data = {}
                try:
                    results = gender_res["data"][0]["total_value"]["breakdowns"][0]["results"]
                    for r in results:
                        g_key = r["dimension_values"][0].lower() # f, m, u
                        g_map = {"f": "female", "m": "male", "u": "unknown"}
                        gender_data[g_map.get(g_key, g_key)] = r["value"]
                except Exception:
                    pass

                # Extract age values
                age_data = {}
                try:
                    results = age_res["data"][0]["total_value"]["breakdowns"][0]["results"]
                    for r in results:
                        a_key = r["dimension_values"][0]
                        age_data[a_key] = r["value"]
                except Exception:
                    pass

                if gender_data or age_data:
                    result["demographics"] = {
                        "gender": gender_data,
                        "age_groups": age_data
                    }

                # 4. Get reach & follower_count daily trends
                try:
                    trends_res = _call_graph(f"{ig_id}/insights", {
                        "metric": "reach,follower_count",
                        "period": "day",
                        "since": since_ts,
                        "until": until_ts
                    })
                    reach_trend = []
                    followers_trend = []
                    for item in trends_res.get("data", []):
                        name = item.get("name")
                        values = item.get("values", [])
                        trend_list = []
                        for val in values:
                            date_str = val.get("end_time")[:10]
                            trend_list.append({"date": date_str, "value": val.get("value", 0)})
                        if name == "reach":
                            reach_trend = trend_list
                        elif name == "follower_count":
                            followers_trend = trend_list
                    result["trends"] = {
                        "reach": reach_trend,
                        "follower_growth": followers_trend
                    }
                except Exception as e:
                    print(f"Instagram trends fetch failed: {e}")

        elif platform == "facebook":
            # Get Facebook Page details
            import requests
            url = f"https://graph.facebook.com/{API_VERSION}/{page_id}"
            p = {
                "access_token": page_token,
                "fields": "id,name,fan_count,followers_count"
            }
            r = requests.get(url, params=p, timeout=30)
            body = r.json()
            if "error" not in body:
                result["followers"] = body.get("followers_count") or body.get("fan_count", 0)

            # Fetch FB Page view / engagements insights trends
            try:
                ins_url = f"https://graph.facebook.com/{API_VERSION}/{page_id}/insights"
                p_ins = {
                    "access_token": page_token,
                    "metric": "page_post_engagements,page_views_total",
                    "period": "day",
                    "since": since_ts,
                    "until": until_ts
                }
                r_ins = requests.get(ins_url, params=p_ins, timeout=30)
                ins_body = r_ins.json()
                page_views_trend = []
                engagements_trend = []
                for item in ins_body.get("data", []):
                    name = item.get("name")
                    values = item.get("values", [])
                    trend_list = []
                    for val in values:
                        date_str = val.get("end_time")[:10]
                        trend_list.append({"date": date_str, "value": val.get("value", 0)})
                    if name == "page_views_total":
                        page_views_trend = trend_list
                    elif name == "page_post_engagements":
                        engagements_trend = trend_list
                result["trends"] = {
                    "page_views": page_views_trend,
                    "engagements": engagements_trend
                }
            except Exception as e:
                print(f"Facebook page trends fetch failed: {e}")
                
    except Exception as e:
        print(f"[Meta/AccountInsights] Failed: {e}")

    _cache_set(ck, result, 3600) # cache for 1 hour
    return result


def get_meta_leadgen() -> dict:
    """Fetch lead gen forms and their leads from the connected Facebook Page."""
    ck = "meta_leadgen_data"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    import requests
    forms = []
    try:
        pages_res = _call_graph("me/accounts")
        pages = pages_res.get("data", [])
        if not pages:
            return {"forms": []}
        
        page = pages[0]
        page_id = page.get("id")
        page_token = page.get("access_token")

        # Fetch lead gen forms
        url = f"https://graph.facebook.com/{API_VERSION}/{page_id}/leadgen_forms"
        p = {
            "access_token": page_token,
            "fields": "id,name,created_time,status,leads_count",
            "limit": 100
        }
        r = requests.get(url, params=p, timeout=30)
        body = r.json()
        if "error" in body:
            raise RuntimeError(f"Fetch forms failed: {body['error'].get('message')}")
        
        raw_forms = body.get("data", [])
        for rf in raw_forms:
            form_id = rf.get("id")
            # Fetch leads for this form
            leads_url = f"https://graph.facebook.com/{API_VERSION}/{form_id}/leads"
            p_leads = {
                "access_token": page_token,
                "fields": "id,created_time,field_data,platform,is_organic,ad_id,ad_name",
                "limit": 100
            }
            r_leads = requests.get(leads_url, params=p_leads, timeout=30)
            leads_body = r_leads.json()
            
            parsed_leads = []
            if "error" not in leads_body:
                for l in leads_body.get("data", []):
                    field_data = {}
                    for fd in l.get("field_data", []):
                        name = fd.get("name")
                        vals = fd.get("values", [])
                        field_data[name] = vals[0] if vals else ""
                    
                    parsed_leads.append({
                        "id": l.get("id"),
                        "created_time": l.get("created_time"),
                        "email": field_data.get("email", ""),
                        "full_name": field_data.get("full_name") or field_data.get("name", ""),
                        "phone_number": field_data.get("phone_number") or field_data.get("phone", ""),
                        "platform": l.get("platform", "fb"),
                        "is_organic": l.get("is_organic", False),
                        "ad_id": l.get("ad_id", ""),
                        "ad_name": l.get("ad_name", ""),
                        "raw_fields": field_data
                    })

            forms.append({
                "id": form_id,
                "name": rf.get("name"),
                "created_time": rf.get("created_time"),
                "status": rf.get("status"),
                "leads_count": rf.get("leads_count", 0),
                "leads": parsed_leads
            })
    except Exception as e:
        print(f"[Meta/LeadGen] Failed to fetch leads: {e}")
        return {"forms": []}

    result = {"forms": forms}
    _cache_set(ck, result, 300) # cache for 5 minutes
    return result


def publish_organic_post(platform: str, file_path: str, caption: str) -> str:
    """
    Publishes an organic post (image or video/Reel) to Facebook Page or Instagram Business Account.
    If the server is on a local network (meaning file_path is local), uses a free temp hosting API
    to temporarily expose the file so Meta can download it (for Instagram).
    """
    import os
    import time
    
    # 1. Fetch connected page credentials
    pages_res = _call_graph("me/accounts")
    pages = pages_res.get("data", [])
    if not pages:
        raise RuntimeError("No connected Facebook Pages found.")
        
    page = pages[0]
    page_id = page.get("id")
    page_token = page.get("access_token")
    
    # Determine full local file path
    # file_path is something like "/uploads/xxx.png"
    filename = os.path.basename(file_path)
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    full_local_path = os.path.join(base_dir, "uploads", filename)
    
    if not os.path.exists(full_local_path):
         raise FileNotFoundError(f"Local file not found: {full_local_path}")
         
    ext = os.path.splitext(filename)[1].lower()
    is_video = ext in [".mp4", ".mov", ".avi", ".mkv"]
    
    if platform == "facebook":
        if is_video:
            # Upload video to Facebook page
            url = f"https://graph.facebook.com/{API_VERSION}/{page_id}/videos"
            with open(full_local_path, "rb") as f:
                res = requests.post(url, data={"description": caption, "access_token": page_token}, files={"source": f}, timeout=60)
        else:
            # Upload image to Facebook page
            url = f"https://graph.facebook.com/{API_VERSION}/{page_id}/photos"
            with open(full_local_path, "rb") as f:
                res = requests.post(url, data={"message": caption, "access_token": page_token}, files={"source": f}, timeout=60)
            
        body = res.json()
        if "error" in body:
            raise RuntimeError(f"FB Publish Error: {body['error'].get('message', 'unknown')}")
        post_id = body.get("id") or body.get("post_id")
        return f"https://facebook.com/{post_id}", post_id
        
    elif platform == "instagram":
        # 1. Resolve Instagram Business Account ID
        ig_res = _call_graph(f"{page_id}", {"fields": "instagram_business_account{id,username}"})
        ig_acct = ig_res.get("instagram_business_account")
        if not ig_acct:
            raise RuntimeError("No Instagram Business Account linked to this Facebook Page.")
        ig_id = ig_acct.get("id")
        
        # 2. Host file temporarily on tmpfiles.org for Instagram download
        try:
            with open(full_local_path, "rb") as f:
                temp_res = requests.post("https://tmpfiles.org/api/v1/upload", files={"file": f}, timeout=30).json()
            if temp_res.get("status") == "success":
                temp_url = temp_res["data"]["url"].replace("tmpfiles.org/", "tmpfiles.org/dl/")
            else:
                raise RuntimeError(f"Temp hosting error: {temp_res}")
        except Exception as e:
            raise RuntimeError(f"Failed to temporarily host media for Instagram download: {e}")
            
        # 3. Create Media Container on Instagram
        container_url = f"https://graph.facebook.com/{API_VERSION}/{ig_id}/media"
        params = {
            "access_token": page_token,
            "caption": caption
        }
        if is_video:
            params["video_url"] = temp_url
            params["media_type"] = "REELS"
        else:
            params["image_url"] = temp_url
            
        res = requests.post(container_url, data=params, timeout=30).json()
        if "error" in res:
            raise RuntimeError(f"IG Container Create Error: {res['error'].get('message', 'unknown')}")
        container_id = res.get("id")
        
        # 4. For videos/Reels, poll Instagram until processing is complete
        if is_video:
            status_url = f"https://graph.facebook.com/{API_VERSION}/{container_id}"
            for _ in range(30): # Poll up to 5 minutes
                time.sleep(10)
                status_res = requests.get(status_url, params={"fields": "status_code", "access_token": page_token}, timeout=20).json()
                status_code = status_res.get("status_code")
                if status_code == "FINISHED":
                    break
                elif status_code == "ERROR":
                    raise RuntimeError("Instagram failed to process Reel video container.")
            else:
                raise TimeoutError("Instagram media container processing timed out.")
                
        # 5. Publish Media Container
        pub_url = f"https://graph.facebook.com/{API_VERSION}/{ig_id}/media_publish"
        publish_res = requests.post(pub_url, data={"creation_id": container_id, "access_token": page_token}, timeout=30).json()
        if "error" in publish_res:
            raise RuntimeError(f"IG Publish Error: {publish_res['error'].get('message', 'unknown')}")
            
        published_id = publish_res.get("id")
        # Fetch permalink
        post_details = requests.get(f"https://graph.facebook.com/{API_VERSION}/{published_id}", params={"fields": "permalink", "access_token": page_token}, timeout=20).json()
        permalink = post_details.get("permalink") or f"https://instagram.com/p/{published_id}"
        return permalink, published_id


def delete_organic_post(platform: str, platform_post_id: str) -> None:
    """
    Deletes an organic post/media from Facebook or Instagram.
    """
    # 1. Fetch connected page credentials
    pages_res = _call_graph("me/accounts")
    pages = pages_res.get("data", [])
    if not pages:
        raise RuntimeError("No connected Facebook Pages found.")
        
    page = pages[0]
    page_token = page.get("access_token")
    
    # 2. Call Graph API DELETE endpoint
    url = f"https://graph.facebook.com/{API_VERSION}/{platform_post_id}"
    res = requests.delete(url, params={"access_token": page_token}, timeout=30).json()
    if "error" in res:
        error_msg = res["error"].get("message", "unknown error")
        print(f"[META DELETE WARNING] failed to delete {platform_post_id} from Meta: {error_msg}")

