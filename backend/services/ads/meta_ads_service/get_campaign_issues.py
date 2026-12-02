# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations

# ── Campaign Issues + Ads Drilldown ──────────────────────

def get_campaign_issues(start: str, end: str) -> dict:
    """
    Returns every campaign with computed issue flags and nested per-ad issue data.

    Reuses already-cached get_overview() and get_ads_view() results so no
    extra Meta API calls are made when both are warm.

    Issue thresholds mirror MetaOverviewTab.tsx exactly:
      ROAS    < 1.5x          → LOW_ROAS       (+5 score)
      CTR     < 0.5%          → LOW_CTR        (+3 score)
      CPA     ≥ $33           → HIGH_CPA       (+4 score)
      Freq    ≥ 3.5x          → FATIGUE_RISK   (+4 score)
      spend>0 AND purchases=0 → ZERO_PURCHASES (+10 score)
      clicks>120 AND purch=0  → AUDIENCE_MISMATCH (+6 score)
      clicks>150 AND conv<0.5 → LOW_INTENT     (+3 score)

    Efficiency tags (relative to account median / P75 spend):
      LOW_SPEND_HIGH_PERF : spend ≤ median AND ROAS ≥ 6x (or ≥3x+CPA<$33)
      HIGH_SPEND_LOW_PERF : spend ≥ P75   AND (purchases=0 OR ROAS<3x)
      NORMAL              : everything else

    Cache TTL: 300 s.
    """
    ck = _cache_key("campaign_issues", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_ov  = pool.submit(get_overview,  start, end)
        f_ads = pool.submit(get_ads_view,  start, end)
    overview  = f_ov.result()
    ads_view  = f_ads.result()

    # ── Thresholds ────────────────────────────────────────
    ROAS_TOP        = 10.0
    ROAS_HIGH       =  6.0
    ROAS_LOW        =  1.5
    CTR_SUPER       =  8.0
    CTR_STRONG      =  4.0
    CTR_LOW         =  0.5
    CPA_HIGH        = 33.0
    CPA_LOW         = 18.0
    FREQ_WARN       =  3.5
    MISMATCH_CLICK  = 120
    LOW_INTENT_CONV =  0.5   # %

    # ── Group ads by campaign name (lower-cased) ──────────
    ads_by_campaign: dict[str, list[dict]] = {}
    for ad in ads_view.get("ads", []):
        key = (ad.get("campaign_name") or "").lower()
        ads_by_campaign.setdefault(key, []).append(ad)

    # ── Issue + positive detector (shared for campaign & ad)
    def _detect(spend: float, purchases: int, purchase_value: float,
                ctr: float, freq: float, clicks: int,
                roas: float | None = None, cpa: float | None = None):
        conv_rate = (purchases / clicks * 100) if clicks > 0 else 0.0
        if roas is None:
            roas = round(purchase_value / spend, 2) if spend > 0 else 0.0
        if cpa is None:
            cpa = round(spend / purchases, 2) if purchases > 0 else None

        issues:    list[dict] = []
        positives: list[dict] = []
        score = 0

        if spend > 0 and purchases == 0:
            issues.append({
                "code": "ZERO_PURCHASES", "severity": "critical",
                "label": "Zero Purchases",
                "detail": f"${spend:.2f} spent — 0 conversions recorded",
            })
            score += 10

        if roas > 0 and roas < ROAS_LOW:
            issues.append({
                "code": "LOW_ROAS", "severity": "high",
                "label": "Low ROAS",
                "detail": f"{roas:.2f}x  (target ≥ {ROAS_LOW}x)",
            })
            score += 5

        if ctr < CTR_LOW:
            issues.append({
                "code": "LOW_CTR", "severity": "low",
                "label": "Low CTR",
                "detail": f"{ctr:.2f}%  (threshold < {CTR_LOW}%)",
            })
            score += 3

        if cpa is not None and cpa >= CPA_HIGH:
            issues.append({
                "code": "HIGH_CPA", "severity": "medium",
                "label": "High CPA",
                "detail": f"${cpa:.2f}  (threshold < ${CPA_HIGH})",
            })
            score += 4

        if freq >= FREQ_WARN:
            issues.append({
                "code": "FATIGUE_RISK", "severity": "medium",
                "label": "Fatigue Risk",
                "detail": f"Frequency {freq:.1f}x  ≥  {FREQ_WARN}x limit",
            })
            score += 4

        if clicks > MISMATCH_CLICK and purchases == 0:
            issues.append({
                "code": "AUDIENCE_MISMATCH", "severity": "critical",
                "label": "Audience Mismatch",
                "detail": f"{clicks:,} clicks → 0 purchases (funnel break)",
            })
            score += 6
        elif clicks > 150 and conv_rate < LOW_INTENT_CONV:
            issues.append({
                "code": "LOW_INTENT", "severity": "low",
                "label": "Low Intent",
                "detail": f"Conv rate {conv_rate:.2f}%  <  {LOW_INTENT_CONV}%",
            })
            score += 3

        # ── Positives ─────────────────────────────────────
        if roas >= ROAS_TOP:
            positives.append({"code": "TOP_ROAS",    "label": "Top ROAS",   "detail": f"{roas:.2f}x"})
        elif roas >= ROAS_HIGH:
            positives.append({"code": "HIGH_ROAS",   "label": "High ROAS",  "detail": f"{roas:.2f}x"})
        if ctr >= CTR_SUPER:
            positives.append({"code": "SUPER_CTR",   "label": "Super CTR",  "detail": f"{ctr:.2f}%"})
        elif ctr >= CTR_STRONG:
            positives.append({"code": "STRONG_CTR",  "label": "Strong CTR", "detail": f"{ctr:.2f}%"})
        if cpa is not None and cpa < CPA_LOW:
            positives.append({"code": "LOW_CPA",     "label": "Low CPA",    "detail": f"${cpa:.2f}"})

        return issues, positives, score, roas, cpa

    # ── Compute spend percentiles for efficiency tags ─────
    all_spends = sorted(
        c.get("spend", 0) for c in overview.get("campaigns", []) if c.get("spend", 0) > 0
    )
    def _pct(lst: list[float], p: int) -> float:
        if not lst: return 0.0
        return lst[min(int(len(lst) * p / 100), len(lst) - 1)]

    median_spend = _pct(all_spends, 50)
    p75_spend    = _pct(all_spends, 75)

    # ── Build campaign output ─────────────────────────────
    campaigns_out: list[dict] = []
    for c in overview.get("campaigns", []):
        spend          = c.get("spend",          0)
        purchases      = c.get("purchases",       0)
        purchase_value = c.get("purchase_value",  0)
        ctr            = c.get("ctr",             0)
        freq           = c.get("frequency",       0)
        clicks         = c.get("clicks",          0)
        roas           = c.get("roas",            0)
        cpa_val        = round(spend / purchases, 2) if purchases > 0 else None

        issues, positives, score, roas_c, cpa_c = _detect(
            spend, purchases, purchase_value, ctr, freq, clicks,
            roas=roas, cpa=cpa_val,
        )

        # Efficiency tag
        is_lshp = (
            spend <= median_spend and
            (roas_c >= ROAS_HIGH or (roas_c >= 3 and cpa_c is not None and cpa_c < CPA_HIGH))
        )
        is_hshp = (
            spend >= p75_spend and
            roas_c >= 3.0
        )
        is_hslp = spend >= p75_spend and (purchases == 0 or roas_c < 3.0)
        efficiency_tag = (
            "LOW_SPEND_HIGH_PERF" if is_lshp else
            "HIGH_SPEND_HIGH_PERF" if is_hshp else
            "HIGH_SPEND_LOW_PERF" if is_hslp else
            "NORMAL"
        )

        # Per-ad breakdown for this campaign
        camp_name_lower = c.get("name", "").lower()
        raw_ads = ads_by_campaign.get(camp_name_lower, [])
        ads_out: list[dict] = []
        for ad in raw_ads:
            as_ = ad.get("spend",          0)
            ap  = ad.get("purchases",      0)
            apv = ad.get("purchase_value", 0)
            ac  = ad.get("ctr",            0)
            af  = ad.get("frequency",      0)
            acl = ad.get("clicks",         0)
            ar  = ad.get("roas",           0)
            acpa= round(as_ / ap, 2) if ap > 0 else None

            a_iss, a_pos, a_score, _, _ = _detect(as_, ap, apv, ac, af, acl, roas=ar, cpa=acpa)

            ads_out.append({
                "id":               ad.get("id",               ""),
                "name":             ad.get("name",             ""),
                "adset_name":       ad.get("adset_name",       ""),
                "effective_status": ad.get("effective_status", "UNKNOWN"),
                "spend":            round(as_, 2),
                "revenue":          round(apv, 2),
                "purchases":        ap,
                "roas":             ar,
                "cpa":              acpa,
                "ctr":              ac,
                "cpc":              ad.get("cpc",         0),
                "frequency":        af,
                "impressions":      ad.get("impressions", 0),
                "clicks":           acl,
                "add_to_cart":      ad.get("add_to_cart", 0),
                "view_content":     ad.get("view_content",0),
                "thumbnail_url":    ad.get("thumbnail_url",   ""),
                "landing_page_url": ad.get("landing_page_url",""),
                "channels":         ad.get("channels",        []),
                "issue_score":      a_score,
                "issues":           a_iss,
                "positives":        a_pos,
            })

        # Sort ads: worst first
        ads_out.sort(key=lambda x: (-x["issue_score"], -x["spend"]))

        campaigns_out.append({
            "name":            c.get("name",             ""),
            "id":              c.get("id",               ""),
            "account_id":      c.get("account_id",       ""),
            "status":          c.get("effective_status", "UNKNOWN"),
            "spend":           spend,
            "revenue":         round(purchase_value, 2),
            "purchases":       purchases,
            "roas":            roas_c,
            "cpa":             cpa_c,
            "ctr":             ctr,
            "cpc":             c.get("cpc",      0),
            "frequency":       freq,
            "impressions":     c.get("impressions", 0),
            "clicks":          clicks,
            "add_to_cart":     c.get("add_to_cart",    0),
            "view_content":    c.get("view_content",   0),
            "daily_budget":    c.get("daily_budget",   0),
            "lifetime_budget": c.get("lifetime_budget",0),
            "efficiency_tag":  efficiency_tag,
            "issue_score":     score,
            "issues":          issues,
            "positives":       positives,
            "ads":             ads_out,
        })

    # Sort: worst score first, then highest spend
    campaigns_out.sort(key=lambda x: (-x["issue_score"], -x["spend"]))

    total_spend  = sum(c["spend"]   for c in campaigns_out)
    wasted_spend = sum(c["spend"]   for c in campaigns_out if c["purchases"] == 0)

    result = {
        "summary": {
            "total_campaigns": len(campaigns_out),
            "active":          sum(1 for c in campaigns_out if c["status"] == "ACTIVE"),
            "paused":          sum(1 for c in campaigns_out if "PAUSED" in c["status"]),
            "issue_count":     sum(1 for c in campaigns_out if c["issue_score"] > 0),
            "healthy_count":   sum(1 for c in campaigns_out if c["issue_score"] == 0),
            "total_spend":     round(total_spend,  2),
            "wasted_spend":    round(wasted_spend, 2),
            "median_spend":    round(median_spend, 2),
            "p75_spend":       round(p75_spend,    2),
        },
        "campaigns": campaigns_out,
    }

    _cache_set(ck, result, 300)
    return result


# ── Daily Trend ───────────────────────────────────────────

def get_daily_trend(start: str, end: str) -> dict:
    ck = _cache_key("trend", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    status_map = _fetch_campaign_statuses_and_budgets()
    allowed_statuses = {"ACTIVE", "PAUSED", "IN_PROCESS", "CAMPAIGN_PAUSED", "ADSET_PAUSED"}
    active_campaign_ids = {
        v["id"] for v in status_map.values()
        if v.get("effective_status") in allowed_statuses
    }

    raw = _call_meta(
        ACCOUNT_ID,
        "campaign_id,date_start,spend,impressions,clicks,actions,action_values",
        {"level": "ad", "time_range": f'{{"since":"{start}","until":"{end}"}}',
         "time_increment": 1},
    )

    daily: dict[str, dict] = {}
    for r in raw:
        camp_id = r.get("campaign_id")
        if camp_id not in active_campaign_ids:
            continue
        ds = r.get("date_start", "")
        if ds not in daily:
            daily[ds] = {"spend": 0, "impressions": 0, "clicks": 0, "purchases": 0, "purchase_value": 0}
        daily[ds]["spend"] += float(r.get("spend", 0))
        daily[ds]["impressions"] += int(r.get("impressions", 0))
        daily[ds]["clicks"] += int(r.get("clicks", 0))
        daily[ds]["purchases"] += int(_get_action(r.get("actions"), "purchase"))
        daily[ds]["purchase_value"] += _get_action_value(r.get("action_values"), "purchase")

    series = []
    d = date.fromisoformat(start)
    end_d = date.fromisoformat(end)
    while d <= end_d:
        ds = d.isoformat()
        e = daily.get(ds, {"spend": 0, "impressions": 0, "clicks": 0, "purchases": 0, "purchase_value": 0})
        series.append({"date": ds, **e})
        d += timedelta(days=1)

    result = {"series": series}
    _cache_set(ck, result, 300)
    return result


# ── Breakdowns ───────────────────────────────────────────

def get_breakdowns(start: str, end: str) -> dict:
    ck = _cache_key("breakdowns:v2", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    status_map = _fetch_campaign_statuses_and_budgets()
    allowed_statuses = {"ACTIVE", "PAUSED", "IN_PROCESS", "CAMPAIGN_PAUSED", "ADSET_PAUSED"}
    active_campaign_ids = {
        v["id"] for v in status_map.values()
        if v.get("effective_status") in allowed_statuses
    }

    from concurrent.futures import ThreadPoolExecutor

    # These reports only aggregate by campaign; fetching every ad adds work
    # without supplying any additional dimensions used by the result.
    dimensions = {
        "platforms": "publisher_platform", "devices": "device_platform",
        "placements": "publisher_platform,platform_position", "demographics": "age,gender",
    }

    def fetch_section(name, breakdown):
        key = _cache_key(f"breakdowns:v2:{name}", start, end)
        cached_rows = _cache_get(key)
        if cached_rows is not None:
            return cached_rows
        fields = "campaign_id,spend,impressions,actions,action_values"
        if name != "demographics":
            fields += ",clicks"
        params = {"level": "campaign", "time_range": json.dumps({"since": start, "until": end}),
                  "breakdowns": breakdown}
        try:
            rows = _call_meta(ACCOUNT_ID, fields, params)
        except (requests.Timeout, requests.ConnectionError):
            rows = _call_meta(ACCOUNT_ID, fields, params, timeout=60)
        _cache_set(key, rows, 300)
        return rows

    raw_sections = {}
    errors = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {name: pool.submit(fetch_section, name, breakdown) for name, breakdown in dimensions.items()}
        for name, future in futures.items():
            try:
                raw_sections[name] = future.result()
            except Exception:
                raw_sections[name] = []
                errors[name] = "This report could not load from Meta. Please retry."
    if len(errors) == len(dimensions):
        raise RuntimeError("Meta breakdown reports could not load. Please retry.")
    platform_raw, device_raw, placement_raw, demo_raw = (raw_sections[name] for name in dimensions)

    # 1. Platform breakdown
    platforms: dict[str, dict] = {}
    for r in platform_raw:
        camp_id = r.get("campaign_id")
        if camp_id not in active_campaign_ids:
            continue
        pp = r.get("publisher_platform", "unknown")
        if pp not in platforms:
            platforms[pp] = {"spend": 0, "impressions": 0, "clicks": 0, "purchases": 0, "purchase_value": 0}
        platforms[pp]["spend"] += float(r.get("spend", 0))
        platforms[pp]["impressions"] += int(r.get("impressions", 0))
        platforms[pp]["clicks"] += int(r.get("clicks", 0))
        platforms[pp]["purchases"] += int(_get_action(r.get("actions"), "purchase"))
        platforms[pp]["purchase_value"] += _get_action_value(r.get("action_values"), "purchase")

    platform_list = []
    for name, d in sorted(platforms.items(), key=lambda x: -x[1]["spend"]):
        platform_list.append({
            "platform": name,
            "spend": round(d["spend"], 2),
            "impressions": d["impressions"],
            "clicks": d["clicks"],
            "purchases": d["purchases"],
            "purchase_value": round(d["purchase_value"], 2),
            "roas": round(d["purchase_value"] / d["spend"], 2) if d["spend"] else 0,
        })

    # 2. Device breakdown
    devices: dict[str, dict] = {}
    for r in device_raw:
        camp_id = r.get("campaign_id")
        if camp_id not in active_campaign_ids:
            continue
        dp = r.get("device_platform", "unknown")
        if dp not in devices:
            devices[dp] = {"spend": 0, "impressions": 0, "clicks": 0, "purchases": 0, "purchase_value": 0}
        devices[dp]["spend"] += float(r.get("spend", 0))
        devices[dp]["impressions"] += int(r.get("impressions", 0))
        devices[dp]["clicks"] += int(r.get("clicks", 0))
        devices[dp]["purchases"] += int(_get_action(r.get("actions"), "purchase"))
        devices[dp]["purchase_value"] += _get_action_value(r.get("action_values"), "purchase")

    device_list = []
    for name, d in sorted(devices.items(), key=lambda x: -x[1]["spend"]):
        device_list.append({
            "device": name,
            "spend": round(d["spend"], 2),
            "impressions": d["impressions"],
            "clicks": d["clicks"],
            "purchases": d["purchases"],
            "purchase_value": round(d["purchase_value"], 2),
            "roas": round(d["purchase_value"] / d["spend"], 2) if d["spend"] else 0,
        })

    # 3. Placement breakdown
    placements: dict[str, dict] = {}
    for r in placement_raw:
        camp_id = r.get("campaign_id")
        if camp_id not in active_campaign_ids:
            continue
        pub = r.get("publisher_platform", "unknown")
        pos = r.get("platform_position", "unknown")
        key = f"{pub} - {pos}"
        if key not in placements:
            placements[key] = {"spend": 0, "impressions": 0, "clicks": 0, "purchases": 0, "purchase_value": 0}
        placements[key]["spend"] += float(r.get("spend", 0))
        placements[key]["impressions"] += int(r.get("impressions", 0))
        placements[key]["clicks"] += int(r.get("clicks", 0))
        placements[key]["purchases"] += int(_get_action(r.get("actions"), "purchase"))
        placements[key]["purchase_value"] += _get_action_value(r.get("action_values"), "purchase")

    placement_list = []
    for name, d in sorted(placements.items(), key=lambda x: -x[1]["spend"]):
        placement_list.append({
            "placement": name,
            "spend": round(d["spend"], 2),
            "impressions": d["impressions"],
            "clicks": d["clicks"],
            "purchases": d["purchases"],
            "purchase_value": round(d["purchase_value"], 2),
            "roas": round(d["purchase_value"] / d["spend"], 2) if d["spend"] else 0,
        })

    # 4. Age/gender breakdown
    demos: dict[str, dict] = {}
    for r in demo_raw:
        camp_id = r.get("campaign_id")
        if camp_id not in active_campaign_ids:
            continue
        key = f"{r.get('gender','?')} {r.get('age','?')}"
        if key not in demos:
            demos[key] = {"segment": key, "spend": 0, "impressions": 0, "purchases": 0, "purchase_value": 0}
        demos[key]["spend"] += float(r.get("spend", 0))
        demos[key]["impressions"] += int(r.get("impressions", 0))
        demos[key]["purchases"] += int(_get_action(r.get("actions"), "purchase"))
        demos[key]["purchase_value"] += _get_action_value(r.get("action_values"), "purchase")

    demo_list = sorted(demos.values(), key=lambda x: -x["spend"])
    for d in demo_list:
        d["cpa"] = round(d["spend"] / d["purchases"], 2) if d["purchases"] else 0
        d["roas"] = round(d["purchase_value"] / d["spend"], 2) if d["spend"] else 0

    result = {
        "platforms": platform_list,
        "demographics": demo_list,
        "errors": errors,
        "devices": device_list,
        "placements": placement_list,
    }
    if not errors:
        _cache_set(ck, result, 300)
    return result


# ── Ads View (ad-level listing) ───────────────────────────

def get_ads_view(start: str, end: str) -> dict:
    """Return ad-level performance data for the Ads View tab.
    Includes creative thumbnails and delivery status per ad.
    Cached for 5 minutes.
    """
    ck = _cache_key("ads_view", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    fields = ",".join([
        "ad_id", "ad_name", "adset_id", "adset_name",
        "campaign_id", "campaign_name",
        "spend", "impressions", "reach", "clicks",
        "ctr", "cpc", "cpm", "frequency",
        "actions", "action_values",
    ])

    raw = _call_meta(
        ACCOUNT_ID,
        fields,
        {
            "level": "ad",
            "time_range": f'{{"since":"{start}","until":"{end}"}}',
            "breakdowns": "publisher_platform",
        },
    )

    # Aggregate by ad_id (there may be multiple rows if breakdowns are implied)
    ad_map: dict[str, dict] = {}
    for r in raw:
        ad_id = str(r.get("ad_id") or "")
        if not ad_id:
            continue
        if ad_id not in ad_map:
            ad_map[ad_id] = {
                "id": ad_id,
                "name": r.get("ad_name") or "Unknown Ad",
                "adset_id": str(r.get("adset_id") or ""),
                "adset_name": r.get("adset_name") or "",
                "campaign_id": str(r.get("campaign_id") or ""),
                "campaign_name": r.get("campaign_name") or "",
                "spend": 0.0,
                "impressions": 0,
                "reach": 0,
                "clicks": 0,
                "ctr": 0.0,
                "cpc": 0.0,
                "cpm": 0.0,
                "frequency": 0.0,
                "purchases": 0,
                "purchase_value": 0.0,
                "view_content": 0,
                "add_to_cart": 0,
                "landing_page_views": 0,
                "video_views": 0,
                "channels": set(),
            }
        entry = ad_map[ad_id]
        entry["spend"] += float(r.get("spend", 0) or 0)
        entry["impressions"] += int(float(r.get("impressions", 0) or 0))
        entry["reach"] += int(float(r.get("reach", 0) or 0))
        entry["clicks"] += int(float(r.get("clicks", 0) or 0))
        entry["purchases"] += _action_int(r.get("actions"), "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase")
        entry["purchase_value"] += _get_action_value(r.get("action_values"), "purchase")
        entry["view_content"] += _action_int(r.get("actions"), "view_content")
        entry["add_to_cart"] += _action_int(r.get("actions"), "add_to_cart")
        entry["landing_page_views"] += _action_int(r.get("actions"), "landing_page_view", "omni_landing_page_view")
        entry["video_views"] += _action_int(r.get("actions"), "video_view")
        # Keep last row's rate metrics (they're per-row averages)
        entry["ctr"] = float(r.get("ctr", 0) or 0)
        entry["cpc"] = float(r.get("cpc", 0) or 0)
        entry["cpm"] = float(r.get("cpm", 0) or 0)
        entry["frequency"] = float(r.get("frequency", 0) or 0)
        
        channel = r.get("publisher_platform")
        if channel:
            entry["channels"].add(channel)

    ad_ids = list(ad_map.keys())

    # Fetch creatives and delivery status in parallel
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_creatives = pool.submit(_fetch_ad_creatives, ad_ids)
        f_statuses  = pool.submit(_fetch_ad_statuses,  ad_ids)
    creative_map = f_creatives.result()
    status_map   = f_statuses.result()

    allowed_statuses = {"ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW"}
    ads = []
    for ad_id, entry in ad_map.items():
        status_info = status_map.get(ad_id, {})
        status_str = status_info.get("effective_status", "UNKNOWN").upper()
        if status_str not in allowed_statuses:
            continue
        spend = entry["spend"]
        pv    = entry["purchase_value"]
        creative = creative_map.get(ad_id, {})
        ads.append({
            **entry,
            "spend":            round(spend, 2),
            "purchase_value":   round(pv, 2),
            "roas":             round(pv / spend, 2) if spend else 0.0,
            "ctr":              round(entry["ctr"], 2),
            "cpc":              round(entry["cpc"], 2),
            "cpm":              round(entry["cpm"], 2),
            "frequency":        round(entry["frequency"], 1),
            "effective_status": status_info.get("effective_status", "UNKNOWN"),
            "thumbnail_url":    creative.get("thumbnail_url", ""),
            "landing_page_url": creative.get("landing_page_url", ""),
            "cta_type":         creative.get("cta_type", ""),
            "creative_format":  creative.get("creative_format", "unknown"),
            "channels":         list(entry["channels"]),
        })

    ads.sort(key=lambda x: x["spend"], reverse=True)

    total_spend    = sum(a["spend"]     for a in ads)
    total_impr     = sum(a["impressions"] for a in ads)
    total_purchases = sum(a["purchases"] for a in ads)

    result = {
        "ads":              ads,
        "total_ads":        len(ads),
        "total_spend":      round(total_spend, 2),
        "total_impressions": total_impr,
        "total_purchases":  total_purchases,
    }
    _cache_set(ck, result, 300)
    return result


# ── Shopify Inventory Helper ──────────────────────────────

def get_inventory_for_landing_page(landing_page_url: str) -> int | None:
    if not landing_page_url:
        return None
    import urllib.parse
    import sqlite3
    try:
        path = urllib.parse.urlparse(landing_page_url).path
        handle = ""
        if "/products/" in path:
            handle = path.split("/products/")[-1].strip("/")
        if not handle:
            return None
        
        conn = sqlite3.connect(settings.DATA_DB_PATH, timeout=10.0)
        conn.row_factory = sqlite3.Row
        pat1 = f"%/products/{handle}"
        pat2 = f"%/products/{handle}/"
        row = conn.execute(
            """
            SELECT total_inventory FROM dashboard 
            WHERE tdo_store_link LIKE ? OR tdo_store_link LIKE ?
               OR wdo_store_link LIKE ? OR wdo_store_link LIKE ?
               OR kos_store_link LIKE ? OR kos_store_link LIKE ?
               OR im_store_link LIKE ? OR im_store_link LIKE ?
            LIMIT 1
            """,
            (pat1, pat2, pat1, pat2, pat1, pat2, pat1, pat2)
        ).fetchone()
        conn.close()
        if row:
            return row["total_inventory"]
    except Exception as e:
        print(f"[Ads/Inventory] Failed to get inventory for {landing_page_url}: {e}")
    return None


# ── Customer Journey ──────────────────────────────────────

def get_customer_journey(start: str, end: str) -> dict:
    """Cross-source customer journey: Meta funnel + GA4 channels + landing pages.
    Top 10 campaigns by spend. Cached for 5 minutes.
    """
    ck = _cache_key("journey", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    overview   = get_overview(start, end)
    campaigns  = overview.get("campaigns", [])

    # Top 10 by spend only
    top = sorted(
        [c for c in campaigns if (c.get("spend") or 0) > 0],
        key=lambda c: c.get("spend", 0),
        reverse=True,
    )[:10]

    from datetime import date as _date
    from concurrent.futures import ThreadPoolExecutor
    try:
        from services.ads_service import (
            fetch_campaign_landing_pages,
            fetch_campaign_channel_revenue,
            fetch_campaign_traffic_quality,
        )
        ga4_ok = True
    except Exception:
        ga4_ok = False

    start_d = _date.fromisoformat(start)
    end_d   = _date.fromisoformat(end)

    journeys = []
    for c in top:
        name = c["name"]
        landing_pages: list[dict] = []
        ga4_channels:  list[dict] = []
        traffic_quality = {
            "bounce_rate": 0.0,
            "engagement_rate": 0.0,
            "average_session_duration": 0.0,
        }

        if ga4_ok:
            try:
                with ThreadPoolExecutor(max_workers=3) as pool:
                    f_lp = pool.submit(fetch_campaign_landing_pages, name, start_d, end_d, 5)
                    f_ch = pool.submit(fetch_campaign_channel_revenue, name, start_d, end_d)
                    f_q  = pool.submit(fetch_campaign_traffic_quality, name, start_d, end_d)
                landing_pages = f_lp.result()
                ga4_channels  = f_ch.result()
                traffic_quality = f_q.result()
            except Exception as e:
                print(f"[Meta/Journey] GA4 fetch failed for '{name}': {e}")

        # Fetch inventory for landing pages
        for lp in landing_pages:
            lp["inventory"] = get_inventory_for_landing_page(lp.get("landing_page"))

        spend = c.get("spend", 0)
        pv    = c.get("purchase_value", 0)
        ga4_purchases = sum(ch.get("transactions", 0) for ch in ga4_channels)

        journeys.append({
            "campaign":          name,
            "spend":             spend,
            "reach":             c.get("reach", 0),
            "roas":              round(pv / spend, 2) if spend else 0.0,
            "purchase_value":    pv,
            "funnel": {
                "impressions":   c.get("impressions", 0),
                "clicks":        c.get("clicks", 0),
                "view_content":  c.get("view_content", 0),
                "add_to_cart":   c.get("add_to_cart", 0),
                "purchases":     c.get("purchases", 0),
            },
            "ga4_channels":      ga4_channels,
            "top_landing_pages": landing_pages,
            "traffic_quality":   traffic_quality,
            "attribution_comparison": {
                "meta_purchases": c.get("purchases", 0),
                "ga4_purchases":  ga4_purchases,
            },
        })

    result = {"journeys": journeys}
    _cache_set(ck, result, 300)
    return result


# ── Campaign → Ad Set → Ad hierarchy ─────────────────────────

def get_campaign_meta_hierarchy(campaign_name: str, start: str, end: str) -> dict:
    """
    Meta-native drilldown for one campaign.

    Existing Campaign Breakdown is GA4-first. This adds the Ads Manager-style
    hierarchy for the selected campaign: campaign → ad sets → ads, plus channel
    / placement and creative landing-page details where Meta exposes them.
    """
    ck = _cache_key(f"campaign_hierarchy:{campaign_name.lower().strip()}", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    fields = ",".join([
        "campaign_id", "campaign_name", "adset_id", "adset_name", "ad_id", "ad_name",
        "spend", "impressions", "reach", "clicks", "ctr", "cpc", "cpm", "frequency",
        "actions", "action_values", "outbound_clicks",
        "video_p25_watched_actions", "video_p50_watched_actions",
        "video_p75_watched_actions", "video_p100_watched_actions",
        "video_avg_time_watched_actions",
    ])

    raw = _call_meta(
        ACCOUNT_ID,
        fields,
        {
            "level": "ad",
            "time_range": f'{{"since":"{start}","until":"{end}"}}',
            "breakdowns": "publisher_platform,platform_position",
        },
    )

    target = campaign_name.lower().strip()
    rows = [r for r in raw if (r.get("campaign_name") or "").lower().strip() == target]
    matched_by = "campaign_name"
    if not rows:
        target_norm = _norm_campaign_name(campaign_name)
        rows = [r for r in raw if _norm_campaign_name(r.get("campaign_name") or "") == target_norm]
        matched_by = "normalized_campaign_name" if rows else "campaign_name"
    ad_ids = sorted({str(r.get("ad_id")) for r in rows if r.get("ad_id")})
    adset_ids = sorted({str(r.get("adset_id")) for r in rows if r.get("adset_id")})
    
    from datetime import date as _date
    from concurrent.futures import ThreadPoolExecutor
    start_d = _date.fromisoformat(start)
    end_d = _date.fromisoformat(end)
    
    try:
        from services.ads_service import fetch_campaign_ad_landing_pages
        ga4_ok = True
    except Exception:
        ga4_ok = False
        
    with ThreadPoolExecutor(max_workers=5) as pool:
        f_creatives = pool.submit(_fetch_ad_creatives, ad_ids)
        f_lps = pool.submit(fetch_campaign_ad_landing_pages, campaign_name, start_d, end_d) if ga4_ok else None
        f_demo = pool.submit(
            _call_meta,
            ACCOUNT_ID,
            "ad_id,spend,actions",
            {"level": "ad", "time_range": f'{{"since":"{start}","until":"{end}"}}', "breakdowns": "age,gender"},
        )
        f_adset_statuses = pool.submit(_fetch_adset_statuses, adset_ids)
        f_ad_statuses = pool.submit(_fetch_ad_statuses, ad_ids)
        
    creative_map = f_creatives.result()
    ga4_ad_lps = f_lps.result() if (f_lps and ga4_ok) else {}
    demo_raw = f_demo.result()
    adset_status_map = f_adset_statuses.result()
    ad_status_map = f_ad_statuses.result()
    
    ad_demo_map = {}
    for r in demo_raw:
        ad_id = str(r.get("ad_id") or "")
        if not ad_id or ad_id not in ad_ids:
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

    allowed_statuses = {"ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW"}
    campaign_totals = {
        "spend": 0.0, "impressions": 0, "reach": 0, "clicks": 0,
        "purchases": 0, "purchase_value": 0.0, "video_views": 0,
        "post_engagement": 0, "landing_page_views": 0,
    }
    adsets: dict[str, dict] = {}

    for r in rows:
        adset_id = str(r.get("adset_id") or "unknown_adset")
        ad_id = str(r.get("ad_id") or "unknown_ad")
        
        adset_status = adset_status_map.get(adset_id, {}).get("effective_status", "UNKNOWN").upper()
        ad_status = ad_status_map.get(ad_id, {}).get("effective_status", "UNKNOWN").upper()
        if adset_status not in allowed_statuses or ad_status not in allowed_statuses:
            continue
            
        adset = adsets.setdefault(adset_id, {
            "id": adset_id,
            "name": r.get("adset_name") or "Unknown Ad Set",
            "effective_status": adset_status_map.get(adset_id, {}).get("effective_status", "UNKNOWN"),
            "spend": 0.0,
            "impressions": 0,
            "reach": 0,
            "clicks": 0,
            "purchases": 0,
            "purchase_value": 0.0,
            "video_views": 0,
            "post_engagement": 0,
            "landing_page_views": 0,
            "ads": {},
        })
        ad = adset["ads"].setdefault(ad_id, {
            "id": ad_id,
            "name": r.get("ad_name") or "Unknown Ad",
            "effective_status": ad_status_map.get(ad_id, {}).get("effective_status", "UNKNOWN"),
            "spend": 0.0,
            "impressions": 0,
            "reach": 0,
            "clicks": 0,
            "ctr": 0.0,
            "cpc": 0.0,
            "cpm": 0.0,
            "frequency": 0.0,
            "purchases": 0,
            "purchase_value": 0.0,
            "roas": 0.0,
            "video_views": 0,
            "video_25": 0,
            "video_50": 0,
            "video_75": 0,
            "video_100": 0,
            "avg_watch_time": 0,
            "post_engagement": 0,
            "landing_page_views": 0,
            "link_clicks": 0,
            "outbound_clicks": 0,
            "placements": [],
            **creative_map.get(ad_id, {}),
        })

        spend = float(r.get("spend", 0) or 0)
        impressions = int(float(r.get("impressions", 0) or 0))
        reach = int(float(r.get("reach", 0) or 0))
        clicks = int(float(r.get("clicks", 0) or 0))
        purchases = _action_int(r.get("actions"), "purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase")
        purchase_value = _get_action_value(r.get("action_values"), "purchase")
        video_views = _action_int(r.get("actions"), "video_view")
        post_engagement = _action_int(r.get("actions"), "post_engagement", "page_engagement")
        landing_page_views = _action_int(r.get("actions"), "landing_page_view", "omni_landing_page_view")
        link_clicks = _action_int(r.get("actions"), "link_click")
        outbound_clicks = _action_int(r.get("outbound_clicks"), "outbound_click")

        placement = {
            "channel": r.get("publisher_platform", "unknown"),
            "position": r.get("platform_position", "unknown"),
            "spend": round(spend, 2),
            "impressions": impressions,
            "clicks": clicks,
            "purchases": purchases,
            "purchase_value": round(purchase_value, 2),
        }
        ad["placements"].append(placement)

        for obj in (campaign_totals, adset, ad):
            obj["spend"] += spend
            obj["impressions"] += impressions
            obj["reach"] += reach
            obj["clicks"] += clicks
            obj["purchases"] += purchases
            obj["purchase_value"] += purchase_value
            obj["video_views"] += video_views
            obj["post_engagement"] += post_engagement
            obj["landing_page_views"] += landing_page_views

        ad["link_clicks"] += link_clicks
        ad["outbound_clicks"] += outbound_clicks
        ad["video_25"] += _action_int(r.get("video_p25_watched_actions"), "video_view")
        ad["video_50"] += _action_int(r.get("video_p50_watched_actions"), "video_view")
        ad["video_75"] += _action_int(r.get("video_p75_watched_actions"), "video_view")
        ad["video_100"] += _action_int(r.get("video_p100_watched_actions"), "video_view")
        ad["avg_watch_time"] = max(ad["avg_watch_time"], _action_int(r.get("video_avg_time_watched_actions"), "video_view"))

    adset_list = []
    for adset in adsets.values():
        ads = []
        for ad in adset["ads"].values():
            ad["spend"] = round(ad["spend"], 2)
            ad["purchase_value"] = round(ad["purchase_value"], 2)
            ad["roas"] = round(ad["purchase_value"] / ad["spend"], 2) if ad["spend"] else 0
            ad["ctr"] = round((ad["clicks"] / ad["impressions"] * 100), 2) if ad["impressions"] > 0 else 0.0
            ad["cpc"] = round((ad["spend"] / ad["clicks"]), 2) if ad["clicks"] > 0 else 0.0
            ad["cpm"] = round((ad["spend"] / ad["impressions"] * 1000), 2) if ad["impressions"] > 0 else 0.0
            ad["frequency"] = round((ad["impressions"] / ad["reach"]), 2) if ad["reach"] > 0 else 0.0
            
            # Retrieve GA4 landing pages for this specific ad
            ad_content_key = ad["name"].lower().strip()
            ad_id_key = ad["id"].lower().strip()
            ad_lps = ga4_ad_lps.get(ad_content_key) or ga4_ad_lps.get(ad_id_key) or []
            if not ad_lps:
                norm_name = _norm_campaign_name(ad["name"])
                for gk, val in ga4_ad_lps.items():
                    if norm_name in gk or gk in norm_name:
                        ad_lps = val
                        break
            for lp in ad_lps:
                lp["inventory"] = get_inventory_for_landing_page(lp.get("landing_page"))
            ad["ga4_landing_pages"] = ad_lps
            
            # Retrieve demographics for this specific ad
            ad_demo = ad_demo_map.get(ad["id"], {
                "female": {"spend": 0.0, "purchases": 0},
                "male": {"spend": 0.0, "purchases": 0},
                "other": {"spend": 0.0, "purchases": 0},
                "age_groups": {}
            })
            for key in ad_demo:
                if key == "age_groups":
                    for age_grp in ad_demo[key]:
                        ad_demo[key][age_grp]["spend"] = round(ad_demo[key][age_grp]["spend"], 2)
                        ad_demo[key][age_grp]["female"] = round(ad_demo[key][age_grp]["female"], 2)
                        ad_demo[key][age_grp]["male"] = round(ad_demo[key][age_grp]["male"], 2)
                        ad_demo[key][age_grp]["other"] = round(ad_demo[key][age_grp]["other"], 2)
                else:
                    ad_demo[key]["spend"] = round(ad_demo[key]["spend"], 2)
            ad["demographics"] = ad_demo
            
            ads.append(ad)
        ads.sort(key=lambda x: x["spend"], reverse=True)
        adset["ads"] = ads
        adset["spend"] = round(adset["spend"], 2)
        adset["purchase_value"] = round(adset["purchase_value"], 2)
        adset["roas"] = round(adset["purchase_value"] / adset["spend"], 2) if adset["spend"] else 0
        adset_list.append(adset)

    adset_list.sort(key=lambda x: x["spend"], reverse=True)
    campaign_totals["spend"] = round(campaign_totals["spend"], 2)
    campaign_totals["purchase_value"] = round(campaign_totals["purchase_value"], 2)
    campaign_totals["roas"] = round(campaign_totals["purchase_value"] / campaign_totals["spend"], 2) if campaign_totals["spend"] else 0

    campaign_id = ""
    for r in rows:
        if r.get("campaign_id"):
            campaign_id = str(r.get("campaign_id"))
            break

    result = {
        "campaign": campaign_name,
        "campaign_id": campaign_id,
        "account_id": ACCOUNT_ID.replace("act_", ""),
        "date_range": {"start": start, "end": end},
        "summary": {
            **campaign_totals,
            "adset_count": len(adset_list),
            "ad_count": sum(len(a.get("ads", [])) for a in adset_list),
        },
        "ad_sets": adset_list,
        "data_sources": {
            "meta_connected": True,
            "creative_details": bool(creative_map),
            "matched_by": matched_by,
        },
    }
    _cache_set(ck, result, 300)
    return result
