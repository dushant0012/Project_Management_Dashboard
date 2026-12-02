# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def run_audit(store: str = "tdo", days: int = 7, limit: int | None = None, force: bool = False, run_id: int | None = None) -> dict[str, Any]:
    """Run a full SEO audit: crawl → analyze → score → detect duplicates → store.
    
    URLs come from the store's sitemap.xml. Only new URLs (not previously crawled)
    are processed. `limit` caps the batch size.
    `days` is kept for API backward compatibility but sitemap always returns all new URLs.
    """
    if limit is None:
        limit = 100
    if run_id is None:
        # Check if there is already a run in progress for this store
        with get_db() as conn:
            active = conn.execute(
                "SELECT id, started_at FROM seo_audit_runs WHERE status='running' AND store=?",
                (store,),
            ).fetchone()
            if active:
                # Auto-cleanup if it has been running for more than 1 hour (3600 seconds)
                should_block = True
                try:
                    started_str = active["started_at"]
                    try:
                        started_dt = datetime.fromisoformat(started_str)
                    except Exception:
                        started_dt = datetime.strptime(started_str, "%Y-%m-%d %H:%M:%S")
                    duration = (datetime.utcnow() - started_dt).total_seconds()
                    if duration > 3600:
                        should_block = False
                except Exception:
                    pass
                
                if should_block:
                    return {
                        "status": "failed",
                        "error": f"An audit run is already in progress (Run #{active['id']}). Please wait for it to complete."
                    }
                else:
                    conn.execute(
                        "UPDATE seo_audit_runs SET status='failed', error_log='Run timed out or got stuck', completed_at=datetime('now') WHERE id=?",
                        (active["id"],)
                    )

        with get_db() as conn:
            cur = conn.execute(
                "INSERT INTO seo_audit_runs (store, status, total_urls, started_at) VALUES (?, 'running', ?, datetime('now'))",
                (store, limit),
            )
            run_id = cur.lastrowid

    try:
        if force:
            with get_db() as conn:
                conn.execute("DELETE FROM seo_audit_known_urls WHERE store=?", (store,))
        urls = _get_urls_to_audit(store, days, limit, run_id=run_id)
        if limit:
            urls = urls[:limit]
        if not urls:
            with get_db() as conn:
                conn.execute("UPDATE seo_audit_runs SET status='completed', error_log='No new URLs found from sitemap', total_urls=0, issue_count=0, completed_at=datetime('now') WHERE id=?", (run_id,))
            return {"run_id": run_id, "status": "completed", "urls_crawled": 0, "issues_found": 0, "duplicate_clusters": 0, "message": "No new URLs to audit"}

        with get_db() as conn:
            conn.execute("UPDATE seo_audit_runs SET total_urls=? WHERE id=?", (len(urls), run_id))

        # ── Phase 1: Crawl + stream to DB ──────────────────────────
        page_lightweights: list[dict[str, Any]] = []
        crawled_count = 0
        for url in urls:
            if _check_run_cancelled(run_id):
                logging.info(f"[SEO Audit] Run {run_id} cancelled during crawl after {crawled_count} pages")
                break
            try:
                data = crawl_page(url)
            except Exception as e:
                data = {"url": url, "status_code": None, "error": str(e)}

            # Stream: INSERT page result immediately (without readability_score)
            with get_db() as conn:
                conn.execute(
                     """INSERT INTO seo_audit_page_results
                       (run_id, url, body_text, status_code, title, meta_description, canonical, h1,
                        word_count, hreflangs, img_tags, img_with_alt, images_without_alt,
                        response_time_ms, page_size_bytes, has_viewport, structured_data_types, ai_processed)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (run_id, data["url"], data.get("body_text", ""),
                     data.get("status_code"),
                     data.get("title"), data.get("meta_description"),
                     data.get("canonical"), data.get("h1"),
                     data.get("word_count", 0),
                     json.dumps(data.get("hreflangs", [])),
                     data.get("img_count", 0), data.get("img_with_alt", 0),
                     json.dumps(data.get("images_without_alt", [])),
                     data.get("response_time_ms"), data.get("page_size_bytes", 0),
                     data.get("has_viewport", 0), json.dumps(data.get("structured_data_types", [])),
                     0),
                )

            # Rule-based issues from analyze_page — stream to DB immediately
            for iss in analyze_page(data):
                iss["severity"] = _issue_severity(iss["issue_type"])
                with get_db() as conn:
                    conn.execute(
                        """INSERT INTO seo_audit_issues
                           (run_id, url, issue_type, severity, field, expected, actual, description, recommendation)
                           VALUES (?,?,?,?,?,?,?,?,?)""",
                        (run_id, data["url"], iss["issue_type"],
                         iss["severity"], iss["field"],
                         iss["expected"], iss["actual"],
                         iss["description"], iss["recommendation"]),
                    )

            # Keep lightweight entry for readability + duplicate detection
            page_lightweights.append({
                "url": data["url"],
                "body_text": data.get("body_text", ""),
                "title": data.get("title"),
                "meta_description": data.get("meta_description"),
                "h1": data.get("h1"),
                "h2": data.get("h2", []),
                "word_count": data.get("word_count", 0),
                "status_code": data.get("status_code"),
            })

            crawled_count += 1
            if crawled_count % 5 == 0 or crawled_count == len(urls):
                with get_db() as conn:
                    conn.execute(
                        "UPDATE seo_audit_runs SET crawled_urls=? WHERE id=?",
                        (crawled_count, run_id),
                    )
            if crawled_count % 50 == 0:
                mem_pct = psutil.virtual_memory().percent
                if mem_pct > 80:
                    logging.warning(f"[SEO Audit] Memory usage {mem_pct}% > 80%, stopping crawl early after {crawled_count} pages")
                    break
            time.sleep(CRAWL_DELAY + random.random() * 0.5)

        if _check_run_cancelled(run_id):
            with _run_cancel_lock:
                _run_cancel_tokens.pop(run_id, None)
            return {"run_id": run_id, "status": "cancelled", "urls_crawled": crawled_count}

        if _check_run_cancelled(run_id):
            with _run_cancel_lock:
                _run_cancel_tokens.pop(run_id, None)
            return {"run_id": run_id, "status": "cancelled", "urls_crawled": crawled_count}

        # ── Phase 2: Readability scoring + stream to DB ─────────────
        all_issues: list[dict[str, Any]] = []
        _readable_pages = [
            p for p in page_lightweights
            if p.get("word_count", 0) > 0 and p.get("status_code") and p["status_code"] < 400
        ]

        def _score_one(page: dict[str, Any]) -> dict[str, Any]:
            rs = calculate_readability(
                title=page.get("title"),
                meta_desc=page.get("meta_description"),
                h1=page.get("h1"),
                h2s=page.get("h2", []),
                body_text=page.get("body_text", ""),
                word_count=page.get("word_count", 0),
            )
            readability_issue = None
            if rs["score"] < 60:
                if rs["score"] < 40:
                    sev = "warning" if rs["score"] >= 20 else "critical"
                else:
                    sev = "info"
                readability_issue = {
                    "url": page["url"],
                    "issue_type": "readability_low",
                    "severity": sev,
                    "field": "readability_score",
                    "expected": "Score >= 60",
                    "actual": f"Score: {rs['score']}/100",
                    "description": f"AI-readability score: {rs['score']}/100 — {rs['reason']}",
                    "recommendation": "Rewrite content to be more unique and naturally integrate keywords.",
                }
                # Stream readability issue to DB
                with get_db() as conn:
                    conn.execute(
                        """INSERT INTO seo_audit_issues
                           (run_id, url, issue_type, severity, field, expected, actual, description, recommendation)
                           VALUES (?,?,?,?,?,?,?,?,?)""",
                        (run_id, page["url"], readability_issue["issue_type"],
                         readability_issue["severity"], readability_issue["field"],
                         readability_issue["expected"], readability_issue["actual"],
                         readability_issue["description"], readability_issue["recommendation"]),
                    )
            # Stream readability score to DB
            with get_db() as conn:
                conn.execute(
                    "UPDATE seo_audit_page_results SET readability_score=? WHERE run_id=? AND url=?",
                    (rs["score"], run_id, page["url"]),
                )
            return {"url": page["url"], "score": rs["score"], "readability_issue": readability_issue}

        with ThreadPoolExecutor(max_workers=2) as pool:
            fut_map = {pool.submit(_score_one, p): p for p in _readable_pages}
            for fut in as_completed(fut_map):
                try:
                    r = fut.result()
                    if r["readability_issue"]:
                        all_issues.append(r["readability_issue"])
                except Exception as e:
                    url = fut_map[fut].get("url", "unknown") if fut_map[fut] else "unknown"
                    logging.error(f"Readability scoring failed for {url}: {e}", exc_info=True)

        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET crawled_urls=-2 WHERE id=?",
                (run_id,),
            )
        if _check_run_cancelled(run_id):
            with _run_cancel_lock:
                _run_cancel_tokens.pop(run_id, None)
            return {"run_id": run_id, "status": "cancelled", "urls_crawled": crawled_count}

        # ── Phase 3: Duplicate detection + stream to DB ────────────
        valid_pages = [p for p in page_lightweights if p.get("word_count", 0) > 0 and p.get("status_code") and p["status_code"] < 400]
        clusters = detect_duplicates(valid_pages)
        dup_issue_rows = []
        for c in clusters:
            for page_url in c["pages"]:
                all_issues.append({
                    "url": page_url,
                    "issue_type": "duplicate_content",
                    "severity": "warning",
                    "field": "body",
                    "expected": "Unique content per page",
                    "actual": f"Similar to {c['count'] - 1} other page(s) (cluster {c['cluster_id']})",
                    "description": f"Content overlaps with {c['count'] - 1} other page(s) in cluster #{c['cluster_id']}",
                    "recommendation": "Write unique product descriptions instead of reusing manufacturer copy.",
                })
                dup_issue_rows.append((
                    run_id, page_url, "duplicate_content", "warning",
                    "body", "Unique content per page",
                    f"Similar to {c['count'] - 1} other page(s) (cluster {c['cluster_id']})",
                    f"Content overlaps with {c['count'] - 1} other page(s) in cluster #{c['cluster_id']}",
                    "Write unique product descriptions instead of reusing manufacturer copy.",
                ))
        if dup_issue_rows:
            with get_db() as conn:
                conn.executemany(
                    """INSERT INTO seo_audit_issues
                       (run_id, url, issue_type, severity, field, expected, actual, description, recommendation)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    dup_issue_rows,
                )

        if _check_run_cancelled(run_id):
            with _run_cancel_lock:
                _run_cancel_tokens.pop(run_id, None)
            return {"run_id": run_id, "status": "cancelled", "urls_crawled": crawled_count}
        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET crawled_urls=-3 WHERE id=?",
                (run_id,),
            )

        # ── Final: mark run as completed ────────────────────────────
        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET status='completed', issue_count=?, completed_at=datetime('now'), crawled_urls=? WHERE id=?",
                (len(all_issues), crawled_count, run_id),
            )

        # ── Background: AI analysis on crawled pages ─────────────────
        if crawled_count > 0:
            def _bg_ai():
                try:
                    generate_ai_issues(run_id=run_id, limit=crawled_count)
                except Exception as e:
                    logging.error(f"[SEO Audit] Background AI analysis failed: {e}", exc_info=True)
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE seo_audit_runs SET ai_status='failed' WHERE id=?",
                            (run_id,),
                        )

            t = threading.Thread(target=_bg_ai, daemon=True)
            t.start()

        with _run_cancel_lock:
            _run_cancel_tokens.pop(run_id, None)
        return {
            "run_id": run_id,
            "status": "completed",
            "urls_crawled": len(page_lightweights),
            "issues_found": len(all_issues),
            "duplicate_clusters": len(clusters),
        }

    except Exception as e:
        _log = f"{type(e).__name__}: {e}\n{tb.format_exc()}"
        logging.error("[SEO Audit] run_audit failed:\n%s", _log)
        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET status='failed', error_log=?, completed_at=datetime('now') WHERE id=?",
                (_log, run_id),
            )
        with _run_cancel_lock:
            _run_cancel_tokens.pop(run_id, None)
        return {"run_id": run_id, "status": "failed", "error": str(e)}


# ── Query helpers ────────────────────────────────────────────────

def get_audit_runs(limit: int = 20) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM seo_audit_runs ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
    return [dict(r) for r in rows]


def get_audit_summary(run_id: int) -> dict[str, Any]:
    with get_db() as conn:
        run = conn.execute("SELECT * FROM seo_audit_runs WHERE id=?", (run_id,)).fetchone()
        if not run:
            return {"error": "Run not found"}

        severity_counts = dict(
            conn.execute(
                "SELECT severity, COUNT(*) FROM seo_audit_issues WHERE run_id=? GROUP BY severity",
                (run_id,),
            ).fetchall()
        )
        type_counts = dict(
            conn.execute(
                "SELECT issue_type, COUNT(*) FROM seo_audit_issues WHERE run_id=? GROUP BY issue_type",
                (run_id,),
            ).fetchall()
        )
        readability = [
            dict(r) for r in conn.execute(
                "SELECT url, readability_score FROM seo_audit_page_results WHERE run_id=? AND readability_score IS NOT NULL ORDER BY readability_score ASC",
                (run_id,),
            ).fetchall()
        ]

        # 1. AI Optimization Needs
        low_readability_count = type_counts.get("readability_low", 0)
        duplicate_content_count = type_counts.get("duplicate_content", 0)
        not_ai_parsable_count = conn.execute(
            """SELECT COUNT(DISTINCT url) FROM seo_audit_page_results
               WHERE run_id=? AND (h1 IS NULL OR h1='' OR word_count < 150 OR status_code IS NULL OR status_code >= 400)""",
            (run_id,),
        ).fetchone()[0]

        # 2. International Index Coverage grouped by page type
        pages = conn.execute(
            "SELECT url, status_code, hreflangs FROM seo_audit_page_results WHERE run_id=?",
            (run_id,),
        ).fetchall()

        coverage_agg: dict[str, dict[str, int]] = {}
        for p in pages:
            url = p["url"]
            ptype = _page_type(url)
            if ptype not in coverage_agg:
                coverage_agg[ptype] = {"valid_hreflang": 0, "missing_hreflang": 0, "non_indexable": 0}

            status = p["status_code"]
            is_non_indexable = (status is None or status >= 300)

            if is_non_indexable:
                coverage_agg[ptype]["non_indexable"] += 1
            else:
                h_str = p["hreflangs"]
                has_hreflang = False
                if h_str:
                    try:
                        h_list = json.loads(h_str)
                        if isinstance(h_list, list) and len(h_list) > 0:
                            has_hreflang = True
                    except Exception:
                        pass
                if has_hreflang:
                    coverage_agg[ptype]["valid_hreflang"] += 1
                else:
                    coverage_agg[ptype]["missing_hreflang"] += 1

        international_coverage = []
        for ptype, counts in coverage_agg.items():
            display_name = ptype.capitalize()
            international_coverage.append({
                "page_type": display_name,
                "valid_hreflang": counts["valid_hreflang"],
                "missing_hreflang": counts["missing_hreflang"],
                "non_indexable": counts["non_indexable"],
            })

    return {
        "run": dict(run),
        "severity_breakdown": {
            "critical": severity_counts.get("critical", 0),
            "warning": severity_counts.get("warning", 0),
            "info": severity_counts.get("info", 0),
        },
        "type_breakdown": type_counts,
        "readability_scores": readability,
        "ai_optimization": {
            "low_readability": low_readability_count,
            "duplicate_content": duplicate_content_count,
            "not_ai_parsable": not_ai_parsable_count,
        },
        "international_coverage": international_coverage,
    }


_SHOPIFY_IMAGE_CACHE = {}


def _get_store_from_url(url: str) -> str:
    from urllib.parse import urlparse
    try:
        parsed = urlparse(url)
        hostname = (parsed.hostname or "").lower()
        for store, domain in _STORE_DOMAINS.items():
            if domain in hostname:
                return store
    except Exception:
        pass
    return "tdo"


def _enrich_issues_with_images(issues: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Enrich issues with product image URL directly from Shopify Admin API if not found in seo_audit_known_urls."""
    from urllib.parse import urlparse
    from redis_cache import cache_get, cache_set
    from services.shopify_service import graphql_search_product
    from concurrent.futures import ThreadPoolExecutor

    # 1. Collect unique (store, handle) of issues that do NOT have a sitemap image_url yet
    url_to_info = {}
    store_handles = set()  # set of (store, handle)
    for issue in issues:
        url = issue.get("url")
        if url and not issue.get("image_url"):
            path = urlparse(url).path
            if "/products/" in path:
                handle = path.split("/products/")[-1].strip("/")
                if handle:
                    store = _get_store_from_url(url)
                    url_to_info[url] = (store, handle)
                    store_handles.add((store, handle))

    if not store_handles:
        return issues

    # 2. Query Shopify direct and cache the results
    handle_to_image = {}  # maps (store, handle) -> image_url
    to_fetch = []  # list of (store, handle) to fetch from API

    for store, handle in store_handles:
        cache_key_mem = (store, handle)
        if cache_key_mem in _SHOPIFY_IMAGE_CACHE:
            handle_to_image[cache_key_mem] = _SHOPIFY_IMAGE_CACHE[cache_key_mem]
            continue

        cache_key_redis = f"shopify_product_image:{store}:{handle}"
        cached_val = cache_get(cache_key_redis)
        if cached_val is not None:
            handle_to_image[cache_key_mem] = cached_val
            _SHOPIFY_IMAGE_CACHE[cache_key_mem] = cached_val
            continue

        to_fetch.append((store, handle))

    if to_fetch:
        def fetch_one(store_handle):
            st, hd = store_handle
            try:
                res = graphql_search_product(st, f"handle:{hd}")
                img_url = ""
                if res and res.get("image_url"):
                    img_url = res["image_url"]
                return st, hd, img_url
            except Exception as e:
                logging.error(f"[SEO Audit] Error fetching image for store '{st}' handle '{hd}' via Shopify API: {e}")
                return st, hd, ""

        with ThreadPoolExecutor(max_workers=min(len(to_fetch), 3)) as executor:
            results = executor.map(fetch_one, to_fetch)

        for st, hd, img_url in results:
            cache_key_mem = (st, hd)
            cache_key_redis = f"shopify_product_image:{st}:{hd}"
            cache_set(cache_key_redis, img_url, ttl=86400)
            _SHOPIFY_IMAGE_CACHE[cache_key_mem] = img_url
            handle_to_image[cache_key_mem] = img_url

    # 3. Enrich issues
    for issue in issues:
        url = issue.get("url")
        if url and not issue.get("image_url"):
            info = url_to_info.get(url)
            if info and info in handle_to_image:
                img_url = handle_to_image[info]
                if img_url:
                    issue["image_url"] = img_url

    return issues


def get_audit_issues(run_id: int, severity: str | None = None, issue_type: str | None = None) -> list[dict[str, Any]]:
    query = """
        SELECT i.*, k.image_url 
        FROM seo_audit_issues i
        LEFT JOIN seo_audit_known_urls k ON i.url = k.url
        WHERE i.run_id=?
    """
    params: list[Any] = [run_id]
    if severity:
        query += " AND i.severity=?"
        params.append(severity)
    if issue_type:
        query += " AND i.issue_type=?"
        params.append(issue_type)
    query += " ORDER BY i.id ASC"

    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()
    issues = [dict(r) for r in rows]
    return _enrich_issues_with_images(issues)


def get_audit_pages(run_id: int) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM seo_audit_page_results WHERE run_id=? ORDER BY id ASC",
            (run_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def delete_audit_run(run_id: int):
    with get_db() as conn:
        conn.execute("DELETE FROM seo_audit_issues WHERE run_id=?", (run_id,))
        conn.execute("DELETE FROM seo_audit_page_results WHERE run_id=?", (run_id,))
        conn.execute("DELETE FROM seo_audit_runs WHERE id=?", (run_id,))


# ── AI-Generated Issues (replaces rule-based analyze_page) ───────

_AI_ISSUES_SYSTEM = (
    "You are an expert SEO auditor. Given crawl data for one or more pages, identify ALL SEO issues "
    "including semantic ones that rule-based checkers miss (typos, brand-name stuffing, "
    "identical alt text, unpersuasive copy, missing keywords). "
    "Return ONLY valid JSON with no markdown fences."
)

_AI_ISSUES_USER = """Analyze this page's crawl data and return a JSON array of issue objects.

Each issue object:
  {{
    "issue_type": str,     // one of: missing_title, missing_meta, missing_h1, missing_alt,
                           // canonical_mismatch, hreflang_missing, short_content,
                           // mobile_viewport_missing, page_speed_slow, large_page_size,
                           // structured_data_missing, structured_data_invalid,
                           // readability_low, or a custom descriptive type
    "severity": str,       // "critical" | "warning" | "info"
    "field": str,          // affected field name (e.g. "title", "meta_description", "alt")
    "expected": str,       // what should be there
    "actual": str,         // what was found
    "description": str,    // human-readable description
    "recommendation": str  // actionable fix
  }}

Check for BOTH standard issues AND semantic issues:
- Missing or too-short title / meta / h1
- Canonical missing or pointing elsewhere
- Hreflang missing (if country selector present)
- Short content (< 300 words)
- Missing viewport meta
- Slow response time (> 1500ms)
- Large page size (> 1MB)
- Missing/invalid structured data
- **Typo in H1, title, or meta description** ⚠️ MUST quote the exact typo text and its correction (e.g. "'bridemaids' should be 'bridesmaids'"). If you cannot identify a specific typo, do NOT report this issue.
- **Brand name repetition** ⚠️ ONLY flag if the brand name appears verbatim in BOTH title and H1. Site name suffix (e.g. "– The Dress Outlet" at end of title) alone does NOT count if not also in H1.
- **All product images share identical alt text (image SEO opportunity lost)**
- **Meta description lacks target keywords or is not compelling** ⚠️ MUST list which specific keywords are missing or quote why it's not compelling.
- **H1 misses keywords that are in the title** ⚠️ ONLY flag if at least 2 meaningful keywords from the title are absent from H1. Ignore generic words like "shop", "buy", "sale", "online", "store".
- **Product description is just a spec sheet, lacks persuasive copy**
- **Alt text not descriptive per image view** ⚠️ Focus on content/product images. Minor nav/UI/drawer images missing alt should be "info" severity, not "warning" or "critical".

CRITICAL RULE: You will be penalized for false positives. For every issue you report, you MUST quote the exact text from the page data above that proves the problem. If you cannot cite specific evidence, do NOT report the issue.

Page data:
- URL: {url}
- Status: {status_code}
- Title ({title_len} chars): {title}
- Meta description ({meta_len} chars): {meta}
- H1: {h1}
- Word count: {wc}
- Response time: {resp_ms}ms
- Page size: {size_mb}MB
- Has viewport: {viewport}
- Images: {img_total} total, {img_with_alt} with alt
- Images missing alt: {missing_alt_images}
- Structured data types: {sd_types}
- Hreflangs: {hflangs}
- Canonical: {canonical}
- Body text snippet: {body_snippet}
"""

_AI_ISSUES_BATCH_USER = """Analyze the crawl data for the pages below and return a JSON array where each element has the page URL and its issues.

Return ONLY valid JSON array with no markdown fences.

Format:
[
  {{
    "url": "<page URL>",
    "issues": [
      {{
        "issue_type": "<type>",
        "severity": "critical|warning|info",
        "field": "<field>",
        "expected": "<what should be there>",
        "actual": "<what was found>",
        "description": "<description>",
        "recommendation": "<actionable fix>"
      }}
    ]
  }},
  ...
]

If a page has no issues, set {{"url": "<url>", "issues": []}} for that page.

Check for BOTH standard issues AND semantic issues:
- Missing or too-short title / meta / h1
- Canonical missing or pointing elsewhere
- Hreflang missing (if country selector present)
- Short content (< 300 words)
- Missing viewport meta
- Slow response time (> 1500ms)
- Large page size (> 1MB)
- Missing/invalid structured data
- **Typo in H1, title, or meta description** MUST quote the exact typo text and its correction
- **Brand name repetition** ONLY flag if brand name appears in BOTH title and H1
- **All product images share identical alt text (image SEO opportunity lost)**
- **Meta description lacks target keywords or is not compelling**
- **H1 misses keywords that are in the title** ONLY flag if at least 2 meaningful keywords absent
- **Product description is just a spec sheet, lacks persuasive copy**
- **Alt text not descriptive per image view** Minor nav/UI images missing alt -> "info" severity only

CRITICAL RULE: You will be penalized for false positives. For every issue you report, you MUST quote the exact text from the page data that proves the problem. If you cannot cite specific evidence, do NOT report the issue.

{page_data}"""


def cancel_ai_issues(run_id: int):
    """Signal generate_ai_issues to stop processing for this run and set status."""
    with _ai_issues_cancel_lock:
        token = _ai_issues_cancel_tokens.get(run_id)
        if token is None:
            token = threading.Event()
            _ai_issues_cancel_tokens[run_id] = token
        token.set()
    with get_db() as conn:
        conn.execute(
            "UPDATE seo_audit_runs SET ai_status='idle' WHERE id=?",
            (run_id,),
        )
    logging.info(f"[AI Issues] Cancel requested for run {run_id}")


def cancel_run(run_id: int):
    """Signal run_audit to stop processing for this run and mark as failed."""
    with _run_cancel_lock:
        token = _run_cancel_tokens.get(run_id)
        if token is None:
            token = threading.Event()
            _run_cancel_tokens[run_id] = token
        token.set()
    with get_db() as conn:
        conn.execute(
            "UPDATE seo_audit_runs SET status='failed', error_log='Cancelled by user', completed_at=datetime('now') WHERE id=? AND status='running'",
            (run_id,),
        )
    logging.info(f"[SEO Audit] Cancel requested for run {run_id}")


def _check_run_cancelled(run_id: int) -> bool:
    """Returns True if this run was cancelled so the caller should bail out."""
    with _run_cancel_lock:
        token = _run_cancel_tokens.get(run_id)
        if token and token.is_set():
            return True
    return False


def _validate_ai_issue(issue: dict[str, Any], page: dict[str, Any]) -> bool:
    """Post-validation of AI-generated issues against actual crawled data.
    
    Returns True if the issue appears valid, or if no specific validation rule
    applies. Returns False if the issue is provably wrong (hallucination).
    """
    desc = (issue.get("description") or "")
    field = issue.get("field", "")
    itype = (issue.get("issue_type") or "").lower()

    # Brand repetition: AI claims brand is in both title and H1
    if "brand" in desc.lower() and ("both" in desc.lower() or "repetition" in itype):
        actual_title = (page.get("title") or "").lower()
        actual_h1 = (page.get("h1") or "").lower()
        brands = re.findall(r"'([^']+)'", desc) or re.findall(r'"([^"]+)"', desc)
        for brand in brands:
            bl = brand.lower()
            in_h1 = bl in actual_h1
            if "both" in desc.lower() and not in_h1:
                return False
            if "h1" in desc.lower() and not in_h1:
                return False

    # Typo / missing word: verify quoted text exists in the referenced field
    if itype in ("typo", "missing_keywords", "h1_misses_keywords") and field:
        field_map = {"title": "title", "h1": "h1", "meta_description": "meta_description"}
        if field in field_map:
            real_value = (page.get(field_map[field]) or "").lower()
            quotes = re.findall(r"'([^']+)'", desc) or re.findall(r'"([^"]+)"', desc)
            for q in quotes:
                ql = q.lower()
                # If AI claims a keyword is missing but it's actually present
                if "missing" in desc.lower() or "absent" in desc.lower() or "not in" in desc.lower():
                    if ql in real_value:
                        return False

    return True


def generate_ai_issues(run_id: int, limit: int = 200) -> dict[str, Any]:
    """Read page results for a run from DB and run AI analysis to generate SEO issues.
    
    Replaces the rule-based analyze_page() with a smarter OpenAI-powered pass.
    Does NOT recrawl — uses data already stored in seo_audit_page_results.
    """
    # Initialize cancel token for this run
    with _ai_issues_cancel_lock:
        token = _ai_issues_cancel_tokens.get(run_id)
        if token is None:
            token = threading.Event()
            _ai_issues_cancel_tokens[run_id] = token
        token.clear()

    try:

        # Read pages from DB
        with get_db() as conn:
            rows = conn.execute(
                """SELECT url, status_code, title, meta_description, h1, body_text,
                          word_count, response_time_ms, page_size_bytes, has_viewport,
                          img_tags, img_with_alt, images_without_alt, structured_data_types, hreflangs, canonical
                   FROM seo_audit_page_results
                   WHERE run_id=? ORDER BY id ASC LIMIT ?""",
                (run_id, limit),
            ).fetchall()

        pages = [dict(r) for r in rows]
        if not pages:
            with _ai_issues_cancel_lock:
                _ai_issues_cancel_tokens.pop(run_id, None)
            with get_db() as conn:
                conn.execute(
                    "UPDATE seo_audit_runs SET ai_status='completed', ai_progress=0, ai_total=0 WHERE id=?",
                    (run_id,),
                )
            return {"run_id": run_id, "issues_found": 0, "pages_processed": 0}

        # Wipe old AI-generated issues for this run (only our custom types, not readability/dup)
        with get_db() as conn:
            conn.execute(
                "DELETE FROM seo_audit_issues WHERE run_id=? AND issue_type NOT IN ('readability_low','duplicate_content')",
                (run_id,),
            )

        # Initialize AI progress tracking
        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET ai_status='processing', ai_progress=0, ai_total=? WHERE id=?",
                (len(pages), run_id),
            )

        def _format_page_for_prompt(page: dict[str, Any], idx: int) -> str:
            url = page["url"]
            hflangs_raw = page.get("hreflangs") or "[]"
            sd_raw = page.get("structured_data_types") or "[]"
            body = page.get("body_text") or ""
            h1 = page.get("h1") or "(missing)"
            title = page.get("title") or "(missing)"
            meta = page.get("meta_description") or "(missing)"
            viewport = "yes" if page.get("has_viewport") else "no"
            img_total = page.get("img_tags", 0)
            img_with_alt = page.get("img_with_alt", 0)
            resp_ms = page.get("response_time_ms") or 0
            size_bytes = page.get("page_size_bytes", 0)
            size_mb = round(size_bytes / (1024 * 1024), 2)
            wc = page.get("word_count", 0)

            try:
                hflangs = json.loads(hflangs_raw) if isinstance(hflangs_raw, str) else hflangs_raw
            except Exception:
                hflangs = []
            try:
                sd_types = json.loads(sd_raw) if isinstance(sd_raw, str) else sd_raw
            except Exception:
                sd_types = []

            imgs_raw = page.get("images_without_alt")
            try:
                missing_alt_images = json.loads(imgs_raw) if isinstance(imgs_raw, str) else (imgs_raw or [])
            except Exception:
                missing_alt_images = []
            missing_alt_str = "\n".join(missing_alt_images) if missing_alt_images else "none"

            return f"""--- Page {idx} ---
URL: {url}
Status: {page.get("status_code") or "?"}
Title ({len(title)} chars): {title}
Meta description ({len(meta)} chars): {meta}
H1: {h1}
Word count: {wc}
Response time: {resp_ms}ms
Page size: {size_mb}MB
Has viewport: {viewport}
Images: {img_total} total, {img_with_alt} with alt
Images missing alt: {missing_alt_str}
Structured data types: {sd_types}
Hreflangs: {hflangs}
Canonical: {page.get("canonical") or "(missing)"}
Body text snippet: {body[:2000]}"""

        def _process_page_batch(batch_pages: list[dict[str, Any]]) -> int:
            cancel_event = _ai_issues_cancel_tokens.get(run_id)
            if cancel_event and cancel_event.is_set():
                return 0

            page_data_sections = []
            for i, p in enumerate(batch_pages, 1):
                page_data_sections.append(_format_page_for_prompt(p, i))

            prompt = _AI_ISSUES_BATCH_USER.format(
                page_data="\n\n".join(page_data_sections)
            )

            issues_json_str = None
            for attempt in range(6):
                try:
                    if _ai_issues_cancel_tokens.get(run_id, threading.Event()).is_set():
                        return 0
                    from services.ai_utils import call_llm_with_fallback
                    resp = call_llm_with_fallback(
                        model=READABILITY_MODEL,
                        messages=[
                            {"role": "system", "content": _AI_ISSUES_SYSTEM},
                            {"role": "user", "content": prompt},
                        ],
                        temperature=0,
                        max_tokens=4000,
                    )
                    raw = resp.choices[0].message.content or "[]"
                    raw = raw.strip().removeprefix("```json").removesuffix("```").strip()
                    parsed = json.loads(raw)
                    if isinstance(parsed, list):
                        issues_json_str = parsed
                        break
                except openai.RateLimitError as e:
                    if attempt < 5:
                        delay = min(2.0 * (2 ** attempt) + random.random() * 1.0, 60.0)
                        time.sleep(delay)
                        continue
                    logging.error(f"[AI Issues] Rate limit exceeded for batch: {e}")
                except Exception as e:
                    logging.error(f"[AI Issues] OpenAI error for batch: {e}")
                    break

            if not issues_json_str:
                return 0

            url_to_page = {p["url"]: p for p in batch_pages}

            total = 0
            for entry in issues_json_str:
                if not isinstance(entry, dict):
                    continue
                url = entry.get("url", "")
                page = url_to_page.get(url)
                if not page:
                    continue
                issues_list = entry.get("issues", [])
                if not isinstance(issues_list, list):
                    continue

                rows = []
                for iss in issues_list:
                    if not isinstance(iss, dict):
                        continue
                    if not _validate_ai_issue(iss, page):
                        continue
                    itype = iss.get("issue_type", "ai_generated")
                    rows.append((
                        run_id, url, itype,
                        iss.get("severity", "warning"),
                        iss.get("field", ""),
                        iss.get("expected", ""),
                        iss.get("actual", ""),
                        iss.get("description", ""),
                        iss.get("recommendation", ""),
                    ))
                with get_db() as conn:
                    if rows:
                        conn.executemany(
                            """INSERT INTO seo_audit_issues
                               (run_id, url, issue_type, severity, field, expected, actual, description, recommendation)
                               VALUES (?,?,?,?,?,?,?,?,?)""",
                            rows,
                        )
                    conn.execute(
                        "UPDATE seo_audit_page_results SET ai_processed=1 WHERE run_id=? AND url=?",
                        (run_id, url),
                    )
                total += len(rows)

            with _ai_progress_lock:
                with get_db() as conn:
                    conn.execute(
                        "UPDATE seo_audit_runs SET ai_progress=ai_progress+? WHERE id=?",
                        (len(batch_pages), run_id),
                    )

            return total

        BATCH_SIZE = 5
        batches = [pages[i:i + BATCH_SIZE] for i in range(0, len(pages), BATCH_SIZE)]

        total_issues = 0
        with ThreadPoolExecutor(max_workers=3) as pool:
            fut_map = {pool.submit(_process_page_batch, batch): batch for batch in batches}
            for fut in as_completed(fut_map):
                if _ai_issues_cancel_tokens.get(run_id, threading.Event()).is_set():
                    for f in fut_map:
                        if not f.done():
                            f.cancel()
                    logging.info(f"[AI Issues] Cancelled for run {run_id} after {total_issues} issues")
                    break
                try:
                    total_issues += fut.result()
                except Exception as e:
                    logging.error(f"[AI Issues] Error processing batch: {e}", exc_info=True)

        # Determine if we were cancelled
        with _ai_issues_cancel_lock:
            token = _ai_issues_cancel_tokens.pop(run_id, None)
            was_cancelled = token is not None and token.is_set()

        final_status = "idle" if was_cancelled else "completed"
        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET ai_status=? WHERE id=?",
                (final_status, run_id),
            )

        return {"run_id": run_id, "issues_found": total_issues, "pages_processed": len(pages)}

    except Exception as e:
        logging.error(f"[AI Issues] Error for run {run_id}: {e}", exc_info=True)
        with get_db() as conn:
            conn.execute(
                "UPDATE seo_audit_runs SET ai_status='failed' WHERE id=?",
                (run_id,),
            )
        with _ai_issues_cancel_lock:
            _ai_issues_cancel_tokens.pop(run_id, None)
        return {"run_id": run_id, "issues_found": total_issues, "pages_processed": 0}
