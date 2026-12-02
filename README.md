# TDO OS — AI Operating System Dashboard

Full-stack migration of the TDO Ops Dashboard from Convex/Vercel to **Python (FastAPI) + React + Vite + Tailwind CSS**.

## Architecture

```
tdo-ops-dashboard/
├── backend/                    # Python 3.13+ FastAPI backend
│   ├── main.py                # App entrypoint
│   ├── config.py              # Environment configuration
│   ├── database.py            # SQLite schema & init
│   ├── auth.py                # JWT auth, roles, visibility
│   ├── models.py              # Pydantic request/response models
│   ├── requirements.txt
│   ├── in_stock_3.db          # InStock DB (store credentials)
│   ├── data/                  # Static JSON data
│   │   ├── content-data.json
│   │   └── dashboard-data.json
│   ├── routes/
│   │   ├── auth_routes.py     # Login, signup, user management
│   │   ├── products.py        # Product CRUD, sync, Shopify push
│   │   ├── content.py         # Content dashboard, work logs
│   │   ├── analytics.py       # Pageview graphs, GA data
│   │   └── admin.py           # Visibility, stores, sync log
│   └── services/
│       ├── sheets.py          # Google Sheets API v4
│       ├── shopify_service.py # Shopify Admin API + token refresh
│       └── variant_sync.py    # On-demand + webhook variant sync
├── frontend/                  # React 19 + Vite 6 + Tailwind 3
│   ├── src/
│   │   ├── App.tsx           # Routes & auth guard
│   │   ├── components/
│   │   │   ├── Layout.tsx    # Sidebar + navigation
│   │   │   ├── ProductDrawer.tsx # Product detail drawer
│   │   │   └── SkuAnalysisPanel.tsx # Color/size analytics
│   │   ├── pages/
│   │   │   ├── LoginPage.tsx
│   │   │   ├── ContentPage.tsx  # Content ops dashboard
│   │   │   ├── ProductsPage.tsx # Product performance
│   │   │   └── SettingsPage.tsx # Admin controls
│   │   ├── hooks/useAuth.ts
│   │   ├── lib/api.ts        # API client
│   │   └── types/index.ts    # TypeScript interfaces
│   └── ...config files
├── .env.example               # Environment template
├── start.sh                   # Start both servers
└── README.md
```

## Requirements

- **Python 3.13+** (required)
- **Node.js 20+** & npm
- **Redis Server** (installed natively on Windows via Winget or running as a service)
- Google Sheets service account JSON (for product/content data)
- Shopify store credentials (auto-imported from `in_stock_3.db`)

## Quick Start

Task Management tools for the existing Grok/MCP connection are documented in
[Task Management MCP](docs/task-management-mcp.md), including token setup and example calls.

### 1. Configure environment

```bash
cp .env.example backend/.env
# Edit backend/.env with your actual credentials
```

### 2. Start all services (including Redis)

If you are using **Git Bash** or a Unix-like terminal on Windows:
```bash
chmod +x start.sh
./start.sh
```
*Note: `start.sh` will automatically check if Redis is running and start the local native installation if found.*

Or start services separately:

- **Redis**: Double-click `start-redis.bat` (or run `redis-server` in a new terminal window).
- **Backend**:
  ```bash
  cd backend
  python3 -m venv venv && source venv/bin/activate
  pip install -r requirements.txt
  uvicorn main:app --host 0.0.0.0 --port 8000 --reload
  ```
- **Frontend**: (separate terminal)
  ```bash
  cd frontend
  npm install
  npm run dev
  ```
### 3. Open the dashboard

- **Frontend**: http://localhost:5173
- **Backend API**: http://localhost:8000
- **API Docs**: http://localhost:8000/docs

### 4. First login

The first user to sign up automatically becomes **admin** with full access.

## Key Features

### ✅ Admin Visibility Controls
- Per-user, per-section **view** and **edit** permissions
- Roles: `admin` (full access), `manager`, `viewer`
- Admin controls which sections each user can see

### ✅ Product Management
- Live sync from Google Sheets (same sheet structure)
- Sortable, filterable product table
- Product detail drawer with notes, todos, Shopify push
- Approval workflow with sheet writeback

### ✅ Variants, Colors & Sizes Sidebar
- Variants and images fetched from Shopify using product admin links
- Data stored in local DB; live inventory refresh every 6 hours
- Real-time create/update via Shopify webhooks (see below)
- Color chips, size chips, inventory status (In Stock / Low / OOS)
- Product images grid in the drawer

### ✅ Shopify Product Webhooks
Endpoint: `POST /api/products/webhook`

Subscribe these topics in **each** Shopify store (Settings → Notifications → Webhooks), pointing at your public HTTPS host:

| Topic | Purpose |
|-------|---------|
| `products/create` | Add the Shopify product and refresh vendor listing metrics |
| `products/update` | Refresh status, vendor, publish date, and current inventory |
| `products/delete` | Remove the product from active vendor totals without deleting history |
| `inventory_levels/update` | Apply the location change and record meaningful vendor inventory activity |

- URL: `https://<your-public-host>/api/products/webhook` (same URL for every store)
- TDO verifies and creates these subscriptions during its six-hour Shopify reconciliation, using `FRONTEND_URL` as the public host
- Per-store secrets: `TDO_SHOPIFY_WEBHOOK_SECRET`, `WDO_SHOPIFY_WEBHOOK_SECRET`, `KOS_SHOPIFY_WEBHOOK_SECRET`, `IM_SHOPIFY_WEBHOOK_SECRET`
- Fallback secret: `SHOPIFY_WEBHOOK_SECRET` is used for any store that does not have its own secret
- Store is resolved from the `X-Shopify-Shop-Domain` header against `store_credentials`
- Optional aliases: `SHOPIFY_WEBHOOK_DOMAIN_ALIASES=staging-shop.myshopify.com:TDO`
- Duplicate deliveries are ignored using `X-Shopify-Webhook-Id`
- Writer path: webhook payloads update the local Shopify projection in `data.db`; first-seen inventory items are resolved directly through Admin GraphQL
- Logs: each webhook prints a compact summary of topic, shop, product id/title/handle/vendor/status/style/SKUs/inventory

### ✅ SKU Analysis
- Best selling colors calculated from SKU/variant sold data
- Best selling sizes with charts and breakdown tables
- Powered by Recharts bar charts

### ✅ Google Analytics (Pageviews)
- Area chart showing daily pageviews (30-day default)
- Import via API endpoint: `POST /api/analytics/import`
- Top pages, summary stats

### ✅ Shopify Token Auto-Refresh
- Token validation and refresh ported from original script
- Uses `store_credentials` from `in_stock_3.db`
- Supports all 4 stores: TDO, WDO, KOS, IM

### ✅ Content Dashboard
- KPI cards, AI alerts, section performance bars
- Score distribution, top performing content
- Published pipeline table

## Data Sources

| Source | Method |
|--------|--------|
| Product Performance Sheet | Google Sheets API v4 (service account) |
| Shopify Admin | REST API with auto token refresh |
| InStock DB | SQLite (store_credentials table) |
| Content Data | Static JSON (content-data.json) |
| Analytics | Import via API endpoint |

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Python 3.13+, FastAPI, SQLite, PyJWT |
| Frontend | React 19, Vite 6, TypeScript 5.8, Tailwind CSS 3 |
| Charts | Recharts 2.15 |
| Icons | Lucide React |
| Auth | JWT with PBKDF2 password hashing |
| Hosting | Self-hosted (no Vercel) |
