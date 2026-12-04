# Dashboard rebuild plan

Started 2026-11-30. Owner: Farzan. Built with Claude Code on the `farzan` branch.

## Goal

Rebuild every dashboard page on three shared templates — **Master**, **Audit**, **Task** — so that:

- a change or new feature in a template reaches every page built on it, with no page-by-page edits;
- a new page is a short settings file, not thousands of lines of code;
- every page has the same pop-up, table, filters and header, so the team learns one way of working.

The data connections the old dashboard already has (Shopify, Klaviyo, ShipStation, Freshdesk, Faire, ads, Sheets) are kept and reused. Only the screens and the code that shapes data for them are rebuilt.

## Ground rules

1. **Build beside the old dashboard, not on top of it.** New code lives in its own folders (below). Old pages keep working until their replacement is done and Farzan approves it; then the old page is deleted and its menu link points to the new one.
2. **One page at a time, end to end.** Template work is always driven by a real page, never designed in a vacuum.
3. **Pages never copy a template.** If a page needs something the template can't do, the template gets a new option. No page-specific forks.
4. **Every template change is checked on every page that uses it** (automatic tests plus a look in the browser) before it's called done.
5. Changes stay local until Farzan says "commit and push" (then: commit on `farzan`, pull `dev`, push).

## How it is organised

```
frontend/src/v2/
  ui/            shared building blocks: PageHeader, Toolbar, FilterBar, DataTable,
                 BoardView, GroupedView, Popup (shell + tab system), StatCards,
                 EmptyState, Skeletons, formatting helpers
  templates/
    audit/       AuditTemplate: grouped review board, scores/metrics, status
    master/      MasterTemplate: records across stores, bulk edit + push to stores
    task/        TaskTemplate: stages, nested sub-tasks, checklists
  popup-tabs/    reusable pop-up tabs (Overview, Metrics, Notes, Activity, Files,
                 Subtasks, Checklist, ...) any page can switch on
  pages/         one small settings file per page, e.g. emailMarketing.page.ts:
                 which template, which data source, columns, groups, filters,
                 pop-up tabs, actions
  api/           data hooks (RTK Query) for the v2 endpoints

backend/v2/
  router.py      /api/v2/... endpoints
  sources/       one module per page: turns existing tables/services into the
                 common row shape the templates expect
  records.py     shared per-record features every template gets for free:
                 notes, activity log, saved views, assignees, status
```

Shared contract between backend and templates: a page's data source returns
`{ rows: [{ id, parent_id?, group?, fields: {...} }], fields: [field definitions] }`.
`parent_id` gives nesting (flow → emails, task → sub-tasks); field definitions tell
the template how to show, sort, filter and format each column.

Libraries added: `@tanstack/react-table` (sorting, filtering, grouping, column
control) and `@tanstack/react-virtual` (fast tables with thousands of rows).
Everything else stays as is: React 19, Vite, Tailwind with the existing colour
tokens, Redux Toolkit, lucide icons, recharts, FastAPI, SQLite.

New pages appear under a **"New dashboard"** section in the sidebar at `/v2/...`
while they are being built.

## Phases

**Phase 1 — Foundation + Audit template, with Email Marketing as the first page**
- Shared blocks (`v2/ui`) and the shared pop-up with its tab system.
- Audit template: groups, nested rows, metric columns, status, filters, saved views.
- Email Marketing page: campaigns and flows as rows, emails nested under each
  flow, delivered / open rate / click rate / unsubscribes / revenue per row,
  date range, and a pop-up per campaign/flow/email.
- Backend: add placed-order count to the Klaviyo sync so every campaign, flow and
  email gets a conversion rate (today only revenue is stored).

**Phase 2 — Master template, with Products as the first page**
- Products across all five stores: prices, inventory, sales, tags; bulk edit and
  push to all stores; the pop-up becomes the main workspace.

**Phase 3 — Task template, with Task Management as the first page**
- Stages, boards, nested sub-tasks, checklists, assignees, due dates.

**Phase 4 — Every other page, one by one**
- Walk through each old page with Farzan: keep / merge / remove, pick its
  template, rebuild, compare side by side, approve, delete the old page.
- Known unused pages to remove: ProductsPage2, PerformanceDashboard,
  ChangePasswordPage, KlaviyoExceptionsTab, OnboardingPage (empty).

**Phase 5 — Home "Today" page and going live** (later)
- One screen per person/team with what needs action today, built from the pages.
- Before sharing with all employees: approval-only sign-up, keys out of the repo,
  backups, background syncs separated from the web server.

## Status

| Item | Status |
|---|---|
| Plan | Written 2026-11-30 |
| Phase 1 | Built 2026-11-30, waiting for Farzan's review: shared blocks (`v2/ui`), shared pop-up + standard tabs (`v2/popup`), Audit template (`v2/templates/audit`, tests in `frontend/tests/v2Audit.test.mjs` — `npm run test:v2`), `/api/v2` with notes + activity for every row, Email Marketing at `/v2/email-marketing`, orders/conversion added to the Klaviyo sync |
| Phase 1b | Built 2026-11-30 after Farzan's review: the shared pop-up now uses the dashboard's own Master pop-up parts (ProductPopupHeader/Tabs, resizable dialog, Task Management tabs via useProductTaskTabs). Audit findings get "Create task" (fix steps → checklist, person or bot, due, priority), rows show fix status + whose turn, and an Audit / Tasks switch lists every fix task. Tasks are Task Management tasks with style `Audit: <page>:<row id>`. The separate v2 notes were removed (Task Management Activity replaces them). |
| Phase 1c | 2026-11-30: Email board data (snapshot in `backend/v2/data/email_board.json`) attached to rows as findings + board-only rows for UK/KOS/WDO/IA/drafts/account; "Our review" (verdict, works, wrong, next) on every row (`backend/v2/sources/email_board.py`) shown in the pop-up and an "Our take" column; Store drop-down (template-level, `meta.stores`); 21 board tasks created locally with owners (Email bot, Shweta, Farzan). Local-only: bots `email-bot`, `viktor` added to `task_management_bots`. |
| Phase 1d | 2026-11-30: the Communication board moves into the page. Sections: Overview (audit table) · Plan (goal, team, numbers, plan items as Task Management tasks `Audit: <page>:plan:<id>`, "We stopped doing") · Tasks · Audits (the bot's audits + the page's automatic checks) · Skills. Plan/Tasks use the Task Template's Board / List / Sheet views (`v2/tasks/PageTaskViews.tsx`) and open Task Management's own task pop-up. Workspace data: `backend/v2/data/email_workspace.json` via `GET /api/v2/pages/{page}/workspace` (read-only for now; editing comes next). `styleLabel` in task_management/model.ts now shows the page name for `Audit:` tasks. |
| Phase 1e | 2026-11-30 (Fable): base-template productivity features. Backend `v2/store.py`: `v2_workspace` (Plan/Audits/Skills per page, seeded from the snapshot, `PUT /workspace`) and `v2_record_meta` (owner, pinned, dismissed findings with reason + until, `PUT /rows/{row}/meta`); `GET /pages/{page}` now also returns each row's `prev` numbers for the previous period of equal length and its `meta`. Frontend: pop-up Overview has Owner (default assignee for new tasks), change-vs-previous on every highlight number, Dismiss / Bring back on findings (dismissed ones don't count towards the status); table has Owner column and a "Change" toggle (▲▼ under numbers); "Create tasks for all N problems" bulk button; Plan (goal, direction, team, numbers, stopped-doing), Audits (status, frequency, last run, needs, checks, add/remove) and Skills (status, stores, steps, rules, add/remove) are editable in place by anyone with edit rights on the section. |
| Audit template ✔ | 2026-11-30: Farzan approved this as **the Audit template**: Overview (the audit) · Plan · Tasks · Audits · Skills. Added **Customize** (edit rights; saved for everyone via `GET/PUT /api/v2/pages/{page}/look`, stored in `v2_workspace` under `<page>:look`): page name and description, main colour, header style / letters, row height, every column's name, colour, order and default visibility, colours per value for status-type columns, names of tabs, groups and statuses (+ status colours). People's own Columns choices still override on their browser. Files: `v2/ui/CustomizePanel.tsx`, `v2/ui/look.ts`. |
| Phase 2b | 2026-11-30: Products made action-first. Work-list cards (`v2/ui/WorkLists.tsx`, lists defined in `WORK_LISTS` in products_master.py): Launches (starred or listed in 30 days), Running out, Hidden gems, Seen not bought, Dead stock. Vendor focus: page shows only the team's vendors (`look.focusVendors`, default = vendors making ~80% of sales; editable, saved for everyone) with an All vendors switch. Star = `v2_record_meta.pinned`. Launch tab in the pop-up (8-point checklist + views/sold vs the vendor's median). New look: stat strip, one Stores column with a dot per store, sales bar, days-of-stock chip, bigger photos; house-brand styles read "The Dress Outlet". Not built yet: before/after tracking of price and tag changes, competitor prices in the Price tab. |
| Customer Service | 2026-11-30: **Customer Service** at `/v2/customer-service` (Audit template; `backend/v2/sources/customer_service.py`, `frontend/src/v2/pages/customerService.ts`) from real local data: Freshdesk tickets (topics from the subject) and REDO return reasons, plus the CS Communication board (access, open questions, 14 skills). Groups: Waiting now (open/pending tickets, no-reply time, who decides), What they write about (topic share, first reply, open), Mailboxes, Why they return, Styles returned for fit (runs small / big → fit-note proposals), What the bot needs. Scorecard: tickets a day, first reply, waiting, inbox noise, returns for size. Plan proposed: clean the inbox, fit notes, bot-drafted replies. Joins the Tasks inbox; bot `cs-bot`. |
| Phase 3 · Tasks | 2026-11-30: **Task template** (`v2/templates/task/TaskTemplate.tsx`) with **Tasks** at `/v2/tasks` (`v2/pages/tasks.tsx`). Sections: **Waiting for you** (proposals from Orders, SEO, Email Marketing and Products, each with the task, how the page's bot will do it and what a person must do: Approve · bot, Edit first (opens the row), Not now (hides 14 days), Approve all per page; plus finished work waiting for an OK with Approve work / Send back, and stuck or failed tasks), **Bots** (each bot's to do / doing / stuck / to check, current run, its tasks; people's open and stuck counts) and **Team** (every Task Management task in Board / List / Sheet, opening Task Management's own pop-up). A page joins the inbox by being listed in `sources`. |
| Pick Desk | 2026-11-30, from Frank's Kommodo + his two files: **Pick Desk · Section board** at `/v2/pick-desk` (`frontend/src/v2/pick-desk/`): his concept A only, his CSS (scoped as `.pdx`), wired to the existing `/api/pick-desk` exactly as `pick-wiring.html` says: tiles from `/summary`, filters/tab/search in the URL, inline status / rack (rack memory fills the same style) / notes with the version check and the "someone else changed this line" message, bulk bar, remove with Undo, Ctrl+Z, / and N keys, order side panel with history, Add / Import (CSV, paste, type it in) with server preview, printable pick sheet. Frank's files copied to `frontend/public/design-ref/` (git-excluded). Not on a template: Frank asked for this exact design. |
| SEO + approvals | 2026-11-30: **SEO** at `/v2/seo` (Audit template; `backend/v2/sources/seo.py`, `frontend/src/v2/pages/seo.ts`) from the SEO Communication board: scorecard (now vs target), What's wrong (24 findings, each with the bot's plan), Access the bot needs, Ideas to approve, plus Top pages with sample numbers to show the live page audit; Plan / Audits / Skills from the board. Data to connect: `docs/rebuild/SEO_DATA.md`. **Every template**: findings now show the bot's proposal (the task, how it will do it, what a person must do) with **Approve · <bot> does it** and **Edit first**; the bulk button became **Approve all**. Page bots: email-bot, listing-bot (Products), orders-bot, seo-bot. Template additions: `bot`, `human` on checks, `meta.scorecard`, `meta.no_range`, `meta.sample_note`. |
| Orders | 2026-11-30, from Frank's Kommodo walkthrough ("Orders Sheet For The Fable"): **Orders** at `/v2/orders` on the Master template (`backend/v2/sources/orders_desk.py`, `frontend/src/v2/pages/orders.tsx`). One page for the Orders sheet: Pickups (Call vendor → Ordered → Confirmed → Picked up / Vendor OOS), Pick list by station (Warehouse, Sale items, Wholesale) and RF holds (Pending → Under review → Cleared / Resolved / Cancelled). Work-list cards (Call vendors, Waiting on vendors, To pick, Out of stock, RF holds to review), step pill editable in the table, pop-up with one-click steps, conf #, notes, why an RF hold was held, and the whole order's lines. Page buttons: Print pick list (by station and rack, plus vendor pickups), Import CSV (preview, then import; stocked vendors go to the pick list), Add line. Reads/writes the Dispatch Board tables locally. Template additions: `headerActions`, `storeLabel`; API `PATCH /pages/{page}/rows/{row}` and `POST /pages/{page}/rows` for pages that own their records. |
| Phase 2 (in progress) | 2026-11-30: **Master template** (`v2/templates/master/MasterTemplate.tsx`) — same sections, pop-up, tasks, Customize as Audit, but search / filters / sort / paging run on the server for big catalogues (`_server_params` in `backend/v2/router.py`). **Products** at `/v2/products` (`backend/v2/sources/products_master.py`, `frontend/src/v2/pages/products.tsx`): one row per style from `data.db` `dashboard`, photo + vendor in the Style column, a status column per store (TDO, WDO, KOS, IA, Faire), prices, stock, views, sold, conversion; checks run server-side (price $0, no compare-at, wholesale prices differ, not live on a wholesale store, views but no sales, selling with no stock, no photo); filters by store, vendor, Selling / New / Not live, status; pop-up with photo, Stores panel (status, price, compare-at, discount, store + admin links), tags, review, findings → tasks. Push buttons shown but off locally. After Farzan's Loom (old page features): admin link icon next to the style, click the photo to zoom, Sold / Views / Conversion / Returns over 30 / 60 / 90 days or 12 months, cost + Retail × + Wholesale × (one admin only, as before; sample cost when Sample numbers is on), column views like the old sub-tabs (Overview, Price, Google labels, Sync, Sales), click a retail or wholesale price to change it → push list → "Push to stores" (same push endpoints as the old page). Pop-up tabs: **Tags = the old ProductTaggingPanel unchanged**, Price (every store, compare-at, discount, profit per unit, markup), Sync (listed / price here vs live variants / stock / listing-check issues per store), Google labels (label 0; Merchant Center data is empty locally). Local safety: backend started with `LOCAL_NO_PUSH=1` refuses every store push. |

### Known data issues found while building

- Klaviyo "opens" are total opens, not unique people, so open rate can pass 100%. Not used in checks.
- Unsubscribes are always 0 in the synced data; the sync's unsubscribe metric needs checking.
- Locally the Klaviyo sync never runs: settings live in `backend/env` (no dot, Windows line endings), which the backend doesn't load. The Klaviyo key in that file is refused (401).
- Locally tasks can't be created: Task Management writes every new task to a Google Sheet first, and this computer has no Google credentials (`credentials.json` + `sheets_token.json`, or a service account).
| Factory Orders | /v2/factory-orders | One style's 7 levels: agent offer → design & swatches (AI redesign) → PO & deposit → production + wholesale pre-sell → China→US → listing (pre-sale) → selling & reorder. Factory bot proposals with Approve. Sample 1397, names/numbers changed. | Built (sample) |
| Wholesale | /v2/wholesale (Master template; backend/v2/sources/wholesale.py, frontend/src/v2/pages/wholesale.tsx). Real customer_master buyers on WDO/KOS/IA/Faire, checked against each buyer's own reorder gap: gone quiet, one order no reorder, top accounts not contacted, signed up no order. Pop-up: Customer info, Analytics (12-month spend, biggest orders), Work (reach-out log + form, same customer_reach_outs table). Bot wholesale-bot. Loom 2026-11-30 also asked: add-a-column, Sheet/Board toggle on Tasks, editable priority labels, hide tabs per employee, work-count reporting (how many done, by whom) with an overview, store filter on every page — next. | Built |
| Loom asks (2026-11-30) | Every Audit/Master page: Customize → Columns → **Add a column** (text, number, pick list, date, person; values typed in the table, saved per row in v2_record_meta.custom); **Who sees what** (tick people per page tab; admins see all). Every page's Tasks view (and /v2/tasks Team): **Filter** (search, person/bots, priority) + **Sort** (newest, due, priority), **Edit statuses** (name, colour, emoji for this page only), **Edit priorities** (Task Management's own editor), and a **Work done** view: what people and bots reported in each task's Report tab, per person per day + latest reports (GET /api/v2/pages/{page}/work-done). Store filter was already on every data page. | Built |
| Shared everywhere (2026-11-30) | Every Audit/Master pop-up now has **Work** (log: when, who, how, what, result, how many; table v2_work_log; feeds Work done) and **Analytics** (each number vs last period and vs the other records in the same group: median, rank, position). Own-normal checks: Products 'Selling slower than usual' (last 30 days vs its usual month) + 'Picking up'; Email 'Earning less than usual' (flow revenue vs last period); Customer Service 'More than usual' (topic tickets vs last period). Factory Orders, Pick Desk and Tasks now have Customize (added fields/columns, who sees which step/section/tab); Factory Orders has a Work log and Tasks (filter/sort/statuses/Work done); Pick Desk has added columns and Work done. | Built |
| Company + autopilot (2026-11-30) | /v2/company: share of open work held by bots, done by bots vs people, what still needs a human (approvals, decisions, missing bot logins, hands-on work), each department on a 5-step ladder to running itself, autopilot rules. Tasks inbox: 'Always do this kind' puts a kind of fix on autopilot (admin only; rules saved in the tasks workspace). Wholesale joined the Tasks inbox; skills seeded for Wholesale and Factory Orders. | Built |
| Proof (2026-11-30) | Tasks → 'Did the fixes work?': each finished fix re-checked against live data (proved / being watched / didn't work after 7 days → Send back to bot). Company ladder step 5 is earned only with proved fixes, none failed, and autopilot on. | Built |
| Bookkeeping (2026-11-30) | /v2/bookkeeping (Master template; backend/v2/sources/bookkeeping.py, frontend/src/v2/pages/bookkeeping.tsx). Every vendor the company pays: what it is, who uses it, per month / per year, decision (Keep / Downgrade / Cancel / Cancelled). A bundled charge (Apple) opens into the apps inside it, each with its own price, use and decision, and shows how much of the charge is explained. Checks: nobody knows what it is, not used 60 days, empty seats, two tools one job, price up vs its usual, yearly renewal in 30 days, charged twice, marked Cancel but still charged. Where-the-money-goes bar by category; statement CSV import; 5 skills. Joins Tasks and Company. Sample data, made-up amounts. | Built (sample) |
| Sales (2026-11-30) | /v2/sales (Master template; backend/v2/sources/sales.py, frontend/src/v2/pages/sales.tsx). Replaces the sales artifact. Live Shopify (ShopifyQL) for TDO, WDO, KOS: last 30 days vs the 30 before vs last year. 'Why sales moved' block: visits × buy rate × order size, returns, kept; what pulled sales down / pushed them up; where shoppers leave (checkout steps); 26 weeks. Lines: stores, sources (UTM, merged), sales channels, visitors by source, checkout steps, categories, products, states, discount codes. Findings: store down (with the main driver), line down / growing, fewer visits, visitors don't buy, checkout leak, no source tag, one source under several names, not connected (IA, Faire, FashionGo). Joins Tasks and Company; 4 skills. | Built (live) |
| Sales dates (2026-11-30) | Sales has a date picker (Master template option `dateRange`): any dates, compared with the same number of days just before and the same days last year; the 26-week chart ends at the chosen end date. Each range is one Shopify read per store, cached 1 hour. | Built |
| Access, safety, speed (2026-11-30) | /v2/access (admins): invite an employee (temporary password shown once, must change it), per-person dashboards (off / view / edit) and locked tabs, account on/off, activity log, safety checks. Server: v2 pages need a v2_access grant (admins see all); workspace hides locked Plan/Audits/Skills; sign-ups can be closed; 5 wrong passwords lock an email 15 minutes; every v2 write is logged. Speed: sidebar no longer loads all v2 code; custom pages load on demand; 30 s server cache per page (cleared on writes); Sales reads stores in parallel. Old app is 2.4 MB script vs 309 KB for all v2 pages. | Built |
| Product speed (2026-11-30) | Products → Speed view. Two ways to see a fast style: (A) Speed for its age = units a week ÷ the pace to expect (new styles: a normal selling style of the same age; older: its own pace over the past year), (B) Pull = sales per 100 views ÷ the store's usual. Labels: Fast (New and fast / Sells without promotion / Speeding up), Slow (Not moving / Too slow / Overstocked, own stock or seen), Return problem (30%+ of 90-day sales), What to do (reorder, promote, lower the price, get it seen, stop promoting). Work lists: Fast: reorder, Fast: promote, Too slow: lower the price, High returns. Each has a Listing bot proposal. Code: backend/v2/sources/product_speed.py. | Built |
| Buying (2026-11-30) | /v2/buying (custom page; backend/v2/sources/buying.py, frontend/src/v2/buying/BuyingDesk.tsx). From the buyer's Loom + the London Times Airtable: vendor open-stock sheets as cards with big pictures, New on this sheet (from the 2nd import), whether we sell the style and how it sells for us (with the speed label), what already sells for us from that vendor, open sizes as chips, filters (new, not in our store, we sell it, 4+ sizes, in my order), Google / Nordstrom / picture search links, an order built by clicking sizes (saved, copied as text), and a Buying bot task to check styles on other stores. CSV import copies pictures locally. Seeded with 16 real lines, no pictures. | Built (sample) |
| Board (2026-12-04) | /v2/board (own page; backend/v2/sources/board.py, frontend/src/v2/board/BoardPage.tsx). From Farzan's Loom of 3 Dec: one list of every dashboard so nothing is skipped. Each line: what he asked for (his sheet "TDO - SEO Master Dashboard"), who has it, notes, blocked-by, and the data the page holds right now (Real data / Sample numbers / Empty here / Not built / Blocked, with a record count), read from each page's own source and kept 60 s. To-dos per line are Task Management tasks `Audit: board:<line id>` in the usual Board / List / Sheet views. Filters by state, open to-dos and owner; search; admins and editors can edit a line, add one and remove an added one. | Built |
| Ads (2026-12-04) | /v2/ads (Audit template; backend/v2/sources/ads.py, frontend/src/v2/pages/ads.ts). From Farzan's Loom of 3 Dec ("Ads: all live campaigns"). Every Meta campaign in the date range with its ads: spend, revenue, ROAS, purchases, cost per purchase, click rate, frequency. Meta's flags (no purchases, weak ROAS, tired creative, low click rate) are the findings, each with fix steps. The last good read is kept, so when Meta can't be reached the page shows it with a notice saying when it was read. | Built |
| Dev (2026-12-04) | /v2/dev (Audit template; backend/v2/sources/dev_audit.py, frontend/src/v2/pages/devAudit.tsx). From the same Loom ("Dev: all developer audits"). The 149 checks on the "Developer Audit" tab of the audit sheet, grouped by priority: result (failed, warning, passed, not finished), what was found, the fix, the proof link and what is still needed to finish a check. Read-only; the sheet is the record. | Built |
