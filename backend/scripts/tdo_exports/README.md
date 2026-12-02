# TDO data export scripts

The TDO Shopify / Meta exports. The window rolls, so every run reaches the
latest day on its own — no date constant to edit.
Written for: whoever reruns or extends these pulls.

## Where things live

Nothing here is machine-specific. `paths.py` derives every location, so the
same files run on a laptop and inside the container:

| | Local checkout | Server (docker-compose) |
|---|---|---|
| Database | `backend/app.db` | `DB_PATH` → `/app/data/app.db` |
| Cache + workbooks | `backend/tdo_exports/` | `/app/data/tdo_exports/` |

Override either with `DB_PATH` or `TDO_EXPORT_DIR`. The default cache sits
beside the database so that on the server it lands inside the mounted `./data`
volume — anything written elsewhere under `/app` is lost on redeploy.
`backend/tdo_exports/` is gitignored; it is data, not code.

Run from `backend/`, the same way the other scripts in `scripts/` are run:

```sh
python -B scripts/tdo_exports/fetch_journeys.py
```

Credentials are **not** stored here. The Shopify token is read live from
`store_credentials` in the database — the copy in `.env` is stale and returns
401. Meta reads from the backend's `META_ADS_ACCESS_TOKEN`.

Each builder writes to `<cache>/out/` by default, or to a path given as the
first argument.

## Run order

Fetch first — each caches to disk and resumes, so re-running is cheap and
never re-downloads what it already has.

| # | Script | Pulls | Writes | Time |
|---|--------|-------|--------|------|
| 1 | `fetch_meta.py` | 13 Meta Ads datasets (account, campaign, adset, ad, 5 breakdowns, statuses) | `adsdata/*.json` | ~1 min |
| 2 | `fetch_shopify_bulk.py` | all orders + line items, via one bulk operation | `shopdata/bulk_orders.jsonl` | ~1 min |
| 3 | `fetch_journeys.py` | every order's full customer journey, 40 touchpoints deep | `shopdata/journeys2/j_*.json` | ~8 min |
| 4 | `fetch_refunds.py` | every refund with its own processed date | `shopdata/refunds_all/r_*.json` | ~1 min |
| – | `fetch_shopify.py` | orders page-by-page with lastVisit only | `shopdata/orders_*.json` | superseded by 2+3 |

Then build whichever workbook you want:

| Script | Produces |
|--------|----------|
| `build_attribution.py` | **`TDO_Attribution_LastNonDirect_90d_*.xlsx`** — reproduces Shopify's Attribution screen under *Last non-direct click*. Needs 2, 3, 4. |
| `build_master.py` | `TDO_MASTER_90d_*.xlsx` — 31 sheets: Shopify revenue by platform + all Meta delivery detail + reconciliation. Needs 1, 2. |
| `build_pure_shopify.py` | `TDO_Shopify_90d_*.xlsx` — 18 sheets, Shopify only, no ad-platform figures. Needs 2. |
| `build_shopify_xlsx.py` | `TDO_Shopify_Truth_90d_*.xlsx` — Meta's claimed sales vs Shopify's. Needs 1, 2. |
| `build_xlsx.py` | `TDO_Meta_Ads_90d_*.xlsx` — Meta's own delivery metrics. Needs 1. |
| `build_seo_xlsx.py` | `TDO_SEO_SearchConsole_90d_*.xlsx` — Search Console. Needs `seo_small.py` + the connector dump. |

`attrib.py` is the shared attribution library: `last_non_direct`, `last_click`,
`first_click`, `linear`, plus the channel classifier that produces Shopify's own
labels (Google Ads, Klaviyo, Meta Ads, Impact Ads, ChatGPT, Shop Campaigns…).

## The date window

Every script takes its window from `paths.py`, and prints it on startup:

```
fetch_journeys.py | window 2026-09-02 -> 2026-11-30 (90 days, America/Los_Angeles)
```

It ends on the last **complete** day in the shop's timezone, not today. A day
still in progress keeps changing — orders are still being placed and refunds
still being processed — so today's figures would not reconcile against
Shopify's own screen an hour later.

| Want | Set |
|---|---|
| last 90 complete days | nothing, that is the default |
| include the partial day | `TDO_END=today` |
| a different length | `TDO_DAYS=30` |
| reproduce an exact past window | `TDO_END=2026-11-29` |

The window is part of the cache path:

```
<cache>/2026-09-02_2026-11-30/shopdata/journeys2/
```

That is deliberate. The fetchers resume by page number, so a cache shared
between windows would hand page 0 of yesterday's query to today's run and
silently return the wrong days. The cost is that a new window is a full
re-fetch — about 9 minutes, journeys being the slow part. Old window folders
are never read again and can be deleted whenever disk matters.

Workbooks are named after the window they cover, so two runs never overwrite
each other:

```
<cache>/out/TDO_Attribution_LastNonDirect_90d_2026-09-02_to_2026-11-30.xlsx
```

## Search Console

`build_seo_xlsx.py` reads a Search Console connector dump that is produced
outside these scripts. Point `TDO_SEO_TOOLDIR` at it; it defaults to
`<cache>/seodata/`, which starts out empty on a fresh machine.

## Things worth knowing before you trust the output

**Shopify "Total sales" is not the sum of order totals.** It is
`gross of orders created that day − refunds processed that day`. A refund lands
on the day the refund happened, whatever day the order was placed. Cancelled
orders stay in the total until they are actually refunded. This was derived by
reconciling against the live Attribution screen for 2026-11-29 and it matched
to the cent.

**Last non-direct click** walks each journey backwards and credits the most
recent visit that was not direct. Validated against the Shopify screen for
2026-11-29: 8 of 10 channels matched exactly on order count, 44 of 45 orders
matched. The one that did not (#244411) has only a direct visit in the Admin
API but is Impact Ads inside Shopify — not reproducible from the API.

**Shopify splits Meta into two rows** ("Meta Ads" and "Meta"). These scripts
emit one row; the combined figure matches Shopify's two exactly.

**Spend exists for Meta only.** Google Ads, Microsoft/Bing and Pinterest spend
are not wired up in this backend — `services/ads_service/fetch_paid_traffic.py`
still marks them pending. Their cost/ROAS/CPA columns are left blank on purpose:
blank means unknown, not zero.

**Sessions, conversion rate and CAC cannot be rebuilt.** They live in Shopify
Analytics, which the Admin API does not expose.

**Meta restates its own past.** The same query for the same window returned
$18,375.34 one day and $18,381.19 the next. Meta keeps adjusting up to 28 days
back, so two pulls of the "same" period will never tie exactly.

## Gotchas already fixed in here — don't reintroduce them

- A mid-stream read timeout arrives as a bare `TimeoutError`, not a
  `urllib.error.URLError`. Catching only `URLError` silently truncated two runs.
- A bulk operation cannot bound a nested connection, so `moments` without a
  limit blew past 7M objects. `fetch_journeys.py` paginates instead, at
  24 orders × 40 moments = 984, just under Shopify's 1000 cost ceiling.
- `moments(last: N)` is rejected without `before:` — use `first:`.
- Refunds must be queried on `updated_at` with **no upper bound**, otherwise an
  order refunded inside the window but touched again afterwards is missed.
