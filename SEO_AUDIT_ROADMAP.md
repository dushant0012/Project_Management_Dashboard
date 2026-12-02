# SEO Audit — Resource Exhaustion & Data Quality Fixes

## Why This Document

This explains every change made to the SEO audit pipeline, why it was needed, and what problem each change solves. Use this to understand the system without re-reading all the code.

---

## Problem Summary

The SEO audit had three interconnected failures:

1. **OpenAI rate limits** — `calculate_readability()` had no retry logic. 5 concurrent GPT-4o-mini calls would hit Tier 1 RPM limits. Every call that got a 429 was silently swallowed, returning `score: 50` for EVERY page. This made every page appear "not AI-parsable" and inflated the issue count with spurious `readability_low` entries.

2. **Memory explosion** — `crawl_page()` stored `html` (up to **500KB per page**) in the result dict but **never used it** (confirmed via grep — zero reads). For a 200-page audit, that's **100MB of dead data** sitting in memory. Plus `body_text` (50KB/page) and all other fields were pinned in memory until the final batch DB insert.

3. **No streaming to DB** — All pages were held in a `crawled_pages` Python list for the entire crawl, then analyze, then readability, then dedup phases. Only at the very end was everything written to DB in a single `executemany`. If the process crashed mid-run, **all crawled data was lost**.

---

## Fixes Applied

### P1 — OpenAI Retry + Concurrency Reduction

**File:** `backend/services/seo/seo_audit_service.py`

| What | Before | After | Why |
|---|---|---|---|
| `calculate_readability()` retry | None — `except Exception: return score 50` | 5 retries on `RateLimitError` with exponential backoff (2s → 60s, +1s jitter) | 429 from OpenAI should retry, not silently return wrong score |
| Non-rate-limit errors | Caught by same `except Exception` | Immediate fallback (unchanged) | Only `RateLimitError` gets retried; auth errors, model overload, etc. still fail fast |
| `max_workers` | 5 concurrent threads | 2 concurrent threads | Stay within Tier 1 RPM limits (gpt-4o-mini: 10K RPM, but 5 concurrent bursts plus retries can spike) |

**Why retry constants:** `base=2.0`, `multiplier=2^n`, `max=60.0`, `jitter_max=1.0` — same pattern used by `_fetch_with_retry()` in `shopify_service.py`. Consistency across the codebase.

---

### P2 — Remove Unused `html` Field

**File:** `backend/services/seo/seo_audit_service.py`

| What | Before | After | Why |
|---|---|---|---|
| `result["html"]` | `html[:500_000]` stored on every page | **Removed** | Field was written at line 141, **never read anywhere in the codebase** (confirmed via global grep). Wastes 500KB × pages in memory. |

**Why safe:** `analyze_page()` only reads parsed fields (title, meta, h1, alt, etc.), never raw HTML. DB insert doesn't include `html`. No function anywhere references `result["html"]` after line 141.

**Saving:** 500KB × 200 pages = **100MB memory** per audit.

---

### P3 — Safety Caps

**File:** `backend/routes/seo/audit.py` + `backend/services/seo/seo_audit_service.py`

| What | Before | After | Why |
|---|---|---|---|
| Route default limit | `None` (→ 100 via `run_audit` fallback) | `200` | Explicit safe default |
| Route hard cap | `le=100000` | `le=5000` | Prevent accidental 100K-page runs |
| Memory guard | None | `psutil` check every 50 pages, break if >80% | Last-resort safety net against OOM |

**Why psutil:** It's a lightweight standard library (~100KB install) that reads OS-level memory stats. The alternative (page-count heuristic, e.g. "warn if >500 pages") doesn't account for other processes consuming memory. psutil is the correct tool for this job.

---

### C — Stream to DB During Crawl

**File:** `backend/services/seo/seo_audit_service.py`

**Concept:** Instead of holding all page data in `crawled_pages[]` and batch-inserting at the end, each page is written to the database immediately after crawling.

| Aspect | Before (memory-only) | After (streaming) |
|---|---|---|
| Data held in memory | Full dicts (~55KB/page) for entire run | `page_lightweights[]` — only `body_text` (~50KB) + 7 tiny fields for readability+dedup |
| Crash resilience | **Zero** — all pages lost if process dies mid-run | **Full** — every page is in the DB immediately after crawl |
| DB writes | 1 batch INSERT at end (one big transaction) | 1 INSERT per page during crawl + 1 UPDATE per page during readability |
| WAL mode impact | Single big write locks briefly | Small writes, each with own transaction — WAL handles concurrent reads fine |

**Crash scenario:**
```
Before:  100 pages crawled → crash at page 50 → ZERO pages in DB
After:   100 pages crawled → crash at page 50 → 50 pages in DB ✅
```

**Why this works with SQLite:** WAL journal mode + 60s busy_timeout make concurrent reads safe. Each `with get_db() as conn:` opens a new connection, writes, commits, closes. The bottleneck is HTTP requests to storefronts (0.5s delay), not DB writes.

**Phase breakdown in new `run_audit()`:**

```
Phase 1: Crawl loop
  for url in urls:
      data = crawl_page(url)
      INSERT page_result TO DB         ← immediate, no memory
      page_lightweights.append({url, body_text, title, h1, ...})  ← ~51KB/page
      crawled_count++

Phase 2: Readability (ThreadPoolExecutor, max_workers=2)
  for page in page_lightweights:
      score = calculate_readability(body_text, title, ...)
      UPDATE readability_score IN DB   ← per-page, not batched
      INSERT readability_low issue IF score < 60

Phase 3: Duplicate detection
  clusters = detect_duplicates(page_lightweights)  ← needs body_text
  INSERT duplicate_content issues TO DB

Final: mark run as completed
```

---

## Changes in Detail

### `backend/services/seo/seo_audit_service.py`

| Line(s) | Change |
|---|---|
| 27 | `import psutil` added |
| 34 | `from openai import OpenAI, RateLimitError` — `RateLimitError` added for retry |
| 63 | Removed `"html": None` from result init dict |
| 141 | Removed `result["html"] = html[:500_000]` |
| 533-560 | Replaced single `try/except` with retry loop (6 attempts, `RateLimitError` → backoff, other → fallback) |
| 1226-1294 | Phase 1: Crawl loop now INSERTs page results + issues to DB immediately; keeps `page_lightweights` for readability+dedup |
| 1296-1352 | Phase 2: Readability now INSERTs issues + UPDATEs score per-page instead of batch at end |
| 1354-1384 | Phase 3: Duplicates INSERTed immediately, not appended to batch |
| 1230-1233 | `crawl_page()` error handled with full data dict (was appending minimal dict before) |
| 1270 | `all_issues.extend(issues)` — tracks total issues for return count |
| 1289-1293 | Memory guard: `psutil.virtual_memory().percent > 80 → break` |
| 1330 | Removed `all_issues` redeclaration (moved to Phase 1 initialization) |

### `backend/routes/seo/audit.py`

| Line | Change |
|---|---|
| 40 | `limit: int = Query(200, ge=1, le=5000, ...)` — type changed from `int \| None`, default `200`, cap `5000` |

### `backend/requirements.txt`

| Line | Added |
|---|---|
| 24 | `psutil>=6.1.1` |

---

## Next: AI-Generated Issues (Replace `analyze_page`)

The rule-based `analyze_page()` function is still in the crawl loop. The user has requested a button-triggered **AI-powered alternative** that:

1. Reads page data **from the DB** (no recrawl needed)
2. Calls GPT-4o-mini with the full page context (title, meta, h1, **body_text**)
3. Returns ALL SEO issues + suggestions as structured JSON
4. Stores them back to `seo_audit_issues`

This requires:
- `body_text TEXT` column added to `seo_audit_page_results` (schema migration)
- New `generate_ai_issues(run_id)` function
- New `POST /api/seo/audit/ai-issues/{run_id}` endpoint
- "Generate AI Issues" button in `AuditReportTab.tsx`

See `SEO_AUDIT_ROADMAP.md` section "Planned: AI-Generated Issues" for details.
