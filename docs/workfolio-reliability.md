# Workfolio custom-page reliability

The custom page keeps the existing source calculations and saved review/audit
records. These changes affect fetching, caching and preference updates.

- Upstream requests lease reusable HTTP sessions, with four active calls per
  process. When the existing Redis connection is available, four account-scoped
  leases enforce that limit across workers as well.
- Requests retry transient failures once with jitter, respect `Retry-After`, and
  apply a shared provider cooldown on rate limits. Queue waits and cache waits
  are bounded. HTTP connect/read timeouts share a 55-second I/O budget.
- Custom-page facts use a 60-second freshness policy. Expired source timestamps
  cannot satisfy a cache read. Explicit Refresh bypasses completed cached
  results, including the employee directory. This is bounded freshness, not an
  assertion that Workfolio has not changed since the last successful read.
- Concurrent identical loads, including forced refreshes, share their result or
  failure. Redis shares custom-page results and refresh leases across workers.
  Local caching has a 256-entry / 32 MiB serialized-size budget; larger complete
  results are returned without retaining them in memory.
- App history uses at most three upstream pages per batch and checks a
  20-second batch budget between pages. A single upstream call can finish after
  that budget, subject to its own network timeouts. Continuation checkpoints
  expire after ten minutes. Totals are published after all pages are processed.
  Identical IDs and conflicting duplicates retain the existing reconciliation
  behavior across batch boundaries.
- Checkpoints are limited to 16 local jobs, 8 MiB per checkpoint, 500 pages and
  50,000 records per history. An oversized history produces an explicit error
  requesting a shorter reporting range; it never silently truncates totals.
  Losing an ephemeral checkpoint restarts the read once in the client. It does
  not delete source records or saved reviews.
- Screenshot thumbnails load lazily. A failed image triggers one automatic
  refresh of its metadata links; manual refresh remains available. Metadata
  retries bypass the screenshot cache. This cannot restore an image deleted or
  made inaccessible by the upstream provider.
- Team review counts use a summary endpoint without audit-history transfer.
  Full review data loads while the review tab is active. Existing review saves
  retain conflict checking and append-only history; their response reads only
  the affected flag's history.
- Schema readiness checks avoid repeated SQLite write locks. Column preference
  patches merge with the latest workspace inside the existing write transaction.

Deploy the backend and rebuilt frontend together. Redis is optional for a
single worker; keep it healthy for shared limits, caches and continuations in a
multi-worker deployment. Redis outages use bounded local fallback; cross-worker
limits cannot be guaranteed while Redis is unavailable. Cache/checkpoint data
is disposable and separate from the persistent review and screenshot tables.

## Verification

From `backend`:

```powershell
python -m unittest test_workfolio_api test_workfolio_reliability test_workfolio_persistence test_workfolio_shared_cache test_workfolio_routes test_custom_page_dispatch_template test_custom_page_metadata
python benchmark_workfolio_reliability.py --baseline 4cb5321cfd89740bdbf0bb71fd56b60a462f923f --output ../output/workfolio-reliability-benchmark.json
```

From `frontend`:

```powershell
node --test tests/workfolioApi.test.mjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build
```

The benchmark executes the original functions from the specified git commit
and the changed functions against the same simulated upstream. Its timings are
not live Workfolio measurements. Persistence tests use disposable databases.
Successful upstream timings are logged at debug level; failures log endpoint,
status and duration without request tokens, employee email parameters or images.
