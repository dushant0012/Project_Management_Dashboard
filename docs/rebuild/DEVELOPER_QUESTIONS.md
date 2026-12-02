# Questions for the developer

Collected while rebuilding the dashboard (see PLAN.md). Farzan sends these at the end of the day; answers unblock going live.

## Going live / GitHub
1. The rebuild lives in `frontend/src/v2` and `backend/v2` on the `farzan` branch, not committed yet. How do you want it merged: PR from `farzan` into `dev` as usual?
2. `.gitignore` ignores `/docs/*` and `frontend/tests/*`. OK to un-ignore `docs/rebuild/` and `frontend/tests/v2Audit.test.mjs` so the plan and tests are in the repo?
3. CI (`.github/workflows/ci.yml`) is commented out. Can we turn on a check that runs `npm run build` and `npm run test:v2` on pull requests?

## Connections
4. Klaviyo: the key in `backend/env` returns 401. Please put a working private API key (read access to metrics, campaigns, flows) where the live server reads it, and tell us how the local copy should get it.
5. Klaviyo sync: unsubscribes always come back 0, and "opens" are total opens (not unique), so open rate passes 100%. Can the sync use unique opens and fix the unsubscribe metric?
6. We added an `orders` column to `klaviyo_message_performance` (placed-order count per message) in `services/klaviyo/klaviyo_sync.py`. Please check it on the live server after the next sync.
7. Google Sheets: every new Task Management task is first appended to the task Google Sheet. Locally there are no Google credentials, so we added a local-only switch `TASKS_LOCAL_ONLY=1` (off by default) that skips the sheet. OK to keep it? Can we get read-only Google credentials for local work?
8. The backend's settings file is `backend/env` (no dot, Windows line endings), so it isn't loaded. Is that on purpose?

## Data
9. The Email page shows only the TDO Klaviyo account. KOS, WDO, IA and UK email data: where does it come from (other Klaviyo accounts, Shopify Messaging, the Sheets)? Can the sync bring them in too?
10. New tables added by the rebuild: `v2_workspace` (plan, audits, skills and page looks), `v2_record_meta` (owner, dismissed findings). Anything to know before these go on the live database (backups, migrations)?

12. Products: the new page reads the `dashboard` table in `data.db` (one row per style, every store's status/price/links, views, units sold). Locally its newest `created_at` is Sep 24 while `product_variants` in app.db updates daily. Which is the source of truth on the live server, and how often is `dashboard` rebuilt?
13. Products: merged rows have vendor "Master Products"; we take the real brand from the store copies. Is there a better field for the brand?

## Safety
14. Locally the store tokens in the database still work, so the old Products page on this computer can push to the live stores. We added `LOCAL_NO_PUSH=1` (a middleware in main.py, off by default) that refuses every push/publish/process-queue call, and run the local backend with it. OK to keep? Should local copies get tokens at all?
11. Products: pushing tags / prices / status to Shopify from the new page will reuse the existing push endpoints. Anything we must not call from a new page?

## Orders (from Frank's Kommodo walkthrough of the Orders sheet)
15. There are two builds of the Orders sheet already: **Pick Desk** (`routes/pick_desk.py`, Shopify webhooks, `pick_lines`; empty on this computer) and **Dispatch Board** (`routes/dispatch_board.py`, Google Sheet sync, `dispatch_order_lines` + `dispatch_risk_cases`). The new page `/v2/orders` reads and writes the Dispatch Board tables. Which one is live and should stay? Should the other be removed?
16. The new Orders page changes steps, conf #s and notes in the database only. The Dispatch Board also writes them back to the Google Sheet. Once the team works on the page, do we stop the sheet, or keep writing to it during the switch?
17. "Import yesterday's orders" is a CSV upload today (reuses the Dispatch Board import). Can it pull the prior day's orders (Friday–Sunday on Mondays) straight from Shopify / ShipStation every morning instead (`sync_shipstation_orders` exists)?
18. The "NY styles" vendor list (`dispatch_vendor_rules`) is empty on this computer, so the new page counts The Dress Outlet and KOS Couture as stocked by default. Where does the live list come from, and can we load it?
19. RF holds: the bot writes to the RISKEY sheet. Should it write to `dispatch_risk_cases` (or a v2 endpoint) directly so the page is always current?

## SEO and approvals
20. SEO data list and display plan: `docs/rebuild/SEO_DATA.md`. Which Search Console properties does the server already have access to, and is `seo_console.db` (`daily_stats`, `inspections`, `snapshots`) filled on the live server?
21. The SEO page reads a snapshot of the SEO Communication board. When the live data is in, should the board stop, and the SEO bot write findings and ideas to the dashboard instead?
22. Bots: `seo-bot`, `orders-bot` and `listing-bot` were added to `task_management_bots` on this computer only (as `email-bot` and `viktor` were). Please register the real ones on the live server so "Approve · bot does it" assigns to them.
23. Approvals: every finding now shows the bot's proposal (the task, how it will be done, what a person must do) with an **Approve** button. Approving creates the Task Management task for the page's bot with the steps as the checklist and "Approved by <name> on <date>" in the note. Should approval also be recorded in Task Management's own approvals feature?

## Pick Desk (Frank's Section board)
24. Frank sent his design (`pick-desk.html`, concept A "Section board" only) and the wiring handoff (`pick-wiring.html`). The new page `/v2/pick-desk` is built to that design on your Pick Desk API (`/api/pick-desk`), unchanged. It replaces the old `/pick-desk` screen (the health/audit view). OK to point the Orders menu's Pick Desk at `/v2/pick-desk` and remove `pages/PickDeskPage.tsx` and its components once Frank approves?
25. Locally, `pick_lines` was empty; it was loaded from the Dispatch Board's sheet rows through the Pick Desk import (83 lines). On the live server, run the step-9 sheet migration as the spec says (needs Google access).
26. The board polls `/pick-lines` + `/summary` every 20 s (paused when the tab is hidden). The spec's `/pick-lines/changes?since=` endpoint isn't in the API; there is `/stream` (SSE). Which should the board use?
27. Two builds of the same sheet exist: Pick Desk (`pick_lines`) and Dispatch Board (`dispatch_order_lines`). The `/v2/orders` page reads the Dispatch tables. Pick one; the RF holds part of `/v2/orders` can stay on its own.

## Customer Service
28. `/v2/customer-service` reads `freshdesk_tickets` (synced) and `redo_return_reasons`. Freshdesk's own `type` / `category` are empty, so topics come from the subject line (`_topic` in `backend/v2/sources/customer_service.py`). Can the sync fill a real Freshdesk "Topic" field instead?
29. Not in the dashboard yet, needed for the page: Quo texts / calls / voicemails, Reviews.io, Faire and FashionGo messages, website chat. Which have an API we can sync?
30. Bot `cs-bot` (Customer Service bot) was added to `task_management_bots` on this computer only; please register it on the live server.
31. The 9 "waiting" tickets are measured from creation time because the sync has no "last customer message" time. Can the sync store when the customer last wrote?
32. `/v2/factory-orders` (Factory Orders) runs on a sample for style 1397 kept in the page workspace (`backend/v2/data/factory_workspace.json`, names and numbers changed). Where do real factory orders live today (agent chat, sheet, Dropbox)? We need: agent offers + photos, design notes, POs with color × size lines, deposit/balance dates, factory deadline, shipments (boxes, ETA, arrived), wholesale pre-orders.
33. Factory Orders "Selling" should read received / sold / stock per style and color from the products data, and the listing status per store from Shopify/Faire. Which tables have these?
34. Bot `factory-bot` (Factory bot) was added to `task_management_bots` on this computer only; please register it on the live server. It needs to send messages to the China agent (English + Chinese) after approval. Which channel (WeChat, WhatsApp, email)?
35. The China agent needs a login that sees only Factory Orders for her own styles. Can a user be limited to one page and a list of styles?
36. `/v2/wholesale` reads `customer_master` and writes the Work log through `services/customer_reach_outs.create_entry` (same rules as the old page). New route `GET /api/v2/pages/{page}/rows/{row}/detail` loads Analytics + Work when the pop-up opens. Bot `wholesale-bot` was added locally only; please register it live.
37. `health_status`, `primary_persona`, `communication_preference` are empty for all 29,187 customers locally. Are they filled on the live server? The page works out health itself from order dates.
38. 2,505 "signed up, no order" accounts in the last 60 days (mostly IA). Are these real wholesale leads or retail sign-ups mixed in? Is there a flag that tells them apart?
39. Per-employee tab hiding (Loom): can the permission sections go one level deeper, to a page's tabs?
40. Per-tab access in v2 is enforced in the browser only (Customize → Who sees what). If it must be a real permission, the API should check it too.
41. Autopilot (Company page → rules; Tasks → "Always do this kind") approves matching proposals in the browser while Tasks is open (cap 25/day, never fixes that need a person). To run with nobody logged in it needs a server job that runs each page's checks and creates the tasks. Email and SEO checks live in the frontend configs today; they'd need to move to the sources.
42. Step 5 of the Company ladder ("proves the fix worked") is built in the browser (`frontend/src/v2/tasks/proof.ts`): a done fix task is matched to its finding by row + title and re-checked against live data; still there after 7 days = "didn't work" with Send back. It uses the task's `updated_at` as the done date; a real `completed_at` would be more exact. It should also move to the server with the autopilot job (41) so fixes get sent back with nobody logged in.
43. `/v2/bookkeeping` (Bookkeeping) runs on sample charges with made-up amounts, kept in `v2_workspace` under `bookkeeping:data` (`backend/v2/sources/bookkeeping.py`). "Import statement" takes a card or bank CSV (Date, Description, Amount) and replaces the sample. Can we pull charges automatically instead: QuickBooks Online API, Plaid, or the card's own export on a schedule? Which does the bookkeeper use today?
44. Bundled charges (Apple, Google, Amazon) only say the total. The items inside come from the emailed receipts. Can the Bookkeeping bot get read access to the billing inbox so it fills "What's inside this charge" itself?
45. Seats and "last used" are typed by hand. For tools with an admin API (Google Workspace, Slack, Zoom, Canva, Freshdesk, ChatGPT) can a sync fill paid seats and last sign-in per person?
46. New permission section `bookkeeping` (admins see it now). Please add it to the section list so the bookkeeper can be given access to this page only. Bot `bookkeeping-bot` was added locally only; register it live. It must never enter card details or cancel without an approved task.
47. `/v2/sales` (Sales) reads Shopify live with ShopifyQL through `services.live_api_mcp_tools.call_tool("shopify_live_query")` (read-only, cached 1 hour, `backend/v2/sources/sales.py`); if no store answers it falls back to `backend/v2/data/sales_snapshot.json`. Fixed windows today: last 30 days, the 30 before, same days last year, 26 weeks. Should this be a nightly sync into a table (`sales_daily` by store × source / channel / category / product / state) so any date range works and it doesn't call Shopify on page load?
48. IA: the Shopify connection has no `read_reports` access (plus protected customer data level 2), so IA sales can't be read. Please add the scope. Faire and FashionGo sales aren't in the dashboard at all; the old sales artifact used a hand-read file. Is there an API or export we can sync?
49. 69% of TDO sales carry no UTM source. Can we sync GA4 (sessions and revenue by channel and landing page) and ad spend (Google, Meta) per day, so the Sales page can say "paid", "organic" and "direct" apart and show cost next to sales?
50. `product_type` has duplicates in Shopify ("Mother of the Bride Dresses" / "Mother of the Bride Dress", "Dresses", "Prom Long Dress"). Should the Listing bot clean these, or should Sales group by collection or a tag instead?
51. Bot `sales-bot` was added locally only; register it live. Sales uses the `products` permission section for now; say if it should have its own.
52. v2 pages are now gated per person by `v2_access` (backend/v2/access.py, checked in `_source_for`). APIs the pages call outside `/api/v2` still use the old sections: Pick Desk (`/api/pick-desk`), Task Management, the old Wholesale work-log service. Should those check `v2_access` too, or should v2 grants also write the matching old section?
53. Passwords: minimum is 6 and there is no second step at sign-in. Can we require 10+ characters and add a code step for admins? The sign-in lock (5 wrong tries, 15 minutes) lives in memory; please move it to the database or Redis and add a rate limit on `/api/auth`.
54. The session token is in `localStorage` (`tdo_token`). Can it move to an httpOnly, Secure cookie?
55. Speed: the web process runs the product, inventory and other syncs itself (54k products, 640k inventory levels at start-up) and Redis is off locally. Can syncs move to a separate worker, and is Redis on in production? The old app's first download is 2.4 MB script + 888 KB CSS; the v2 pages are 309 KB and load on demand.
56. Products "Speed" view (`backend/v2/sources/product_speed.py`) works from the `dashboard` table: units sold 30/60/90/365 days (all channels together), views, stock, `created_at`, return rate. To make it sharper we need: (a) the date a style first had stock, not only when it was listed; (b) sold split by retail and wholesale; (c) days it was out of stock in the window (a sold-out style looks slow); (d) units per day, so "since it was listed" is exact for styles under 30 days old; (e) which styles were in ads or emails in the window, to tell "sells without promotion" for sure. Which of these exist?
57. "Our stock" for the slow / lower-the-price rule is vendors The Dress Outlet and KOS Couture (`OWN_STOCK`). Is there a flag for stock we own against vendor (dropship) stock?
58. `/v2/buying` (Buying) loads a vendor's open-stock Airtable from its CSV (⋯ → Download CSV) and copies the pictures into `uploads/buying/<sheet>/` at import (only from Airtable's own hosts), because Airtable picture links expire. Can we read the vendors' Airtables directly instead (Airtable API with a read token per base, or a shared-view sync) every morning, so nobody downloads a file? The buyer says there are "quite a few" Airtables: which vendors, and which links?
59. Buying matches a vendor style to our catalogue by exact style number (`dashboard.style`) to show how it sells for us. Do our style numbers always equal the vendor's, or is there a mapping table?
60. "How does it sell elsewhere" opens Google and Nordstrom searches today, and the Buying bot can be given a task to check a list. Google Lens needs a public picture address; on the live server `/uploads/buying/...` would be public. Is that OK, or should these pictures stay private?
61. The order built on the page is saved and copied as text. How do orders go to each vendor today (email, WhatsApp, their portal)? The bot could send it after approval. Bot `buying-bot` was added locally only.
62. Buying copies vendor pictures into `backend/uploads/buying/<sheet>/` (resized to 1200 px; the London Times sheet is 530 pictures, 37 MB). Locally that folder is kept out of git through `.git/info/exclude`; please add it to `.gitignore` and decide where these pictures should live on the server (disk or object storage).
