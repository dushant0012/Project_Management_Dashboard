# SEO page: data to connect

Page: `/v2/seo` (Audit template). Source: `backend/v2/sources/seo.py`.
Built 2026-11-30 from the SEO Communication board (snapshot in `backend/v2/data/seo_board.json` and `seo_workspace.json`).

The design is done. Your job is only to replace the snapshot and sample numbers with live data, into the same fields. Turn **Sample numbers** on to see how each live block should look.

## What the page shows

| Block | Today | Live source to connect |
|---|---|---|
| Scorecard: clicks/day, click rate, pages in Google, broken pages with clicks, high-priority problems | Board numbers (Nov 12–26) | Search Console API, daily, per store |
| **What's wrong** (24 findings) | Board audit items | Bot audits write findings here instead of the board (see below) |
| **Top pages**: clicks, impressions, click rate, position, title length, mobile LCP, in Google | Sample only | GSC (page + query, 28 days), Shopify SEO title, CrUX/PageSpeed, URL Inspection |
| **Access the bot needs** (10) | Board access items | Kept by hand on the page; later a check that each login works |
| **Ideas to approve** (15) | Board ideas | The bot posts new ideas here |
| Plan · Audits · Skills tabs | Board plan, 8 audits, 17 skills | Already editable on the page (`v2_workspace`) |

Each finding carries the bot's plan (how it will do it, and what a person must do). **Approve** creates a Task Management task for the SEO bot (`seo-bot`) with the steps as its checklist and "Approved by … on …" in the note.

## Data, in order of value

1. **Search Console** (TDO, UK first; then KOS, WDO, IA, fustansahra.com). Per page and per query, daily: clicks, impressions, CTR, position. Index coverage counts (indexed, crawled not indexed, 404, 5xx). Store in a table like `seo_gsc_daily(store, date, page, query, clicks, impressions, position)`. `seo_console.db` already has `daily_stats` / `inspections` / `snapshots` tables (empty on this computer); reuse them if they are the live ones.
2. **Shopify SEO fields** for collections, products and blogs: SEO title, meta description, handle, status, image count. Gives title length, missing titles and pages without images.
3. **404s with value**: GSC 404 list joined with clicks in the last 12 months and backlinks (Semrush or GSC links). Only these need redirects.
4. **Speed**: CrUX (real users) or PageSpeed API for the top 50 pages, mobile LCP / CLS / INP, weekly.
5. **Organic sales**: GA4 or Shopify orders with organic Google as the source, per landing page. Lets the page sort by money, not clicks.
6. **Merchant Center** (Google Shopping): product disapprovals and the feed audit.
7. **Bing Webmaster**, **Google Business Profile**: later.

## How the bot should write back

Instead of the board, the SEO bot calls the dashboard:

- `GET /api/v2/pages/seo` to read findings and their state.
- Task Management (existing bot API) to pick up approved tasks (`bot_id = seo-bot`) and report progress in Activity.
- A new `POST /api/v2/pages/seo/rows` (already exists for pages that own records; SEO needs a `create` handler) to add a finding or idea, with `how` steps and `human`.

## Questions

See `DEVELOPER_QUESTIONS.md` 20–23.
