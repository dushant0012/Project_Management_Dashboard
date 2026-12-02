# TDO OS — AI Operating System Dashboard

## Project Report

---

## 1. Project Overview

**TDO OS (The Dress Outlet Operating System)** is a full-stack internal operations dashboard for an apparel retailer (The Dress Outlet). It provides section-based analytics, product management, content team workflows, customer service insights, email marketing performance, warehouse/shipping tracking, SEO optimization, ad campaign monitoring, work order management, and an AI-powered chatbot for ecommerce analytics queries.

| Attribute | Detail |
|-----------|--------|
| **Type** | Internal operations dashboard |
| **Industry** | Ecommerce / Apparel Retail |
| **Stores** | 4 (TDO, WDO, KOS, IM) |
| **Auth** | JWT + PBKDF2 + RBAC + Section-based visibility |
| **Hosting** | Self-hosted (VPS, ngrok-compatible) |

---

## 2. Technology Stack

### Backend
| Technology | Version / Detail |
|-----------|-----------------|
| Python | 3.13+ |
| Framework | FastAPI |
| Database | SQLite (`app.db` + `data.db`) |
| Auth | PyJWT, PBKDF2 (SHA-256, 100K iterations) |
| AI Agents | LangGraph (ReAct), OpenAI GPT-4o, Anthropic Claude |
| Caching | Redis (optional, graceful degradation) |
| Background Tasks | APScheduler, asyncio |

### Frontend
| Technology | Version |
|-----------|---------|
| React | 19.1.0 |
| Vite | 6.3.5 |
| TypeScript | 5.8.3 |
| Tailwind CSS | 3.4.17 |
| Recharts | 2.15.3 |
| React Router | 7.6.0 |
| Lucide React | 0.511.0 |

### External Integrations
| API | Purpose |
|-----|---------|
| Google Sheets API v4 | Content/product data import |
| Shopify Admin REST API | Product/variant sync, tag/price/status push |
| GA4 Data API v1 | Pageviews, traffic analytics, blog metrics |
| Klaviyo API | Email marketing performance |
| Freshdesk API | Customer service ticket sync |
| OpenAI | CS insights, chatbot agent |
| Anthropic Claude | Content reviews, SEO rewrites |
| SerpAPI | SEO rank tracking |

---

## 3. Architecture

```
┌─────────────────────────────────────────────────┐
│                  Frontend (Vite :5173)           │
│  React 19 + TypeScript + Tailwind + Recharts    │
│  App.tsx (Router) -> useAuth -> api.ts          │
│         │                                       │
│         │  /api/* proxy                          │
└─────────┼───────────────────────────────────────┘
          │
┌─────────▼───────────────────────────────────────┐
│              Backend (FastAPI :8000)             │
│                                                  │
│  routes/ (15 modules, 130+ endpoints)            │
│  services/ (30+ modules - business logic)        │
│  auth.py (JWT + RBAC)                            │
│  config.py (env-based settings)                  │
│  ai_monitor.py (token/cost tracking)             │
│  redis_cache.py (optional cache layer)           │
│                                                  │
│  ┌───────────┐  ┌───────────┐  ┌─────────────┐  │
│  │  app.db   │  │  data.db  │  │ in_stock_3.db│  │
│  │(operational│  │ (products)│  │ (credentials)│  │
│  └───────────┘  └───────────┘  └─────────────┘  │
│         │              │                         │
│         ▼              ▼                         │
│    Google Sheets   Shopify / GA4 / etc.          │
└─────────────────────────────────────────────────┘
```

### Two-Database Architecture
- **`app.db`** — Operational database: users, work orders, content, SEO, ads, CS tickets, shipping, chatbot audit logs
- **`data.db`** — Product dashboard data: synced periodically from Google Sheets
- **`in_stock_3.db`** — Store credentials (4 stores)

---

## 4. Backend Layer

### Auth System (`backend/auth.py`)
- Password hashing: PBKDF2 with SHA-256, 100,000 iterations, 16-byte random salt
- JWT: HS256, configurable expiry (default 24h)
- Roles: `admin`, `manager`, `employee`
- First signup user auto-promoted to `admin`
- **Section-based visibility**: `visibility_rules` table controls which sections each user can view/edit

### API Routes (130+ Endpoints)

| Module | File | Endpoints | Purpose |
|--------|------|-----------|---------|
| Auth | `auth_routes.py` | 9 | Signup, login, user CRUD, password management |
| Products | `products.py` | ~22 | Product CRUD, sync, Shopify push, analytics, SKU analysis |
| Content | `content.py` | 15 | Dashboard KPIs, work logs, AI reviews, blog pipeline |
| Analytics | `analytics.py` | 10 | GA4 pageviews, top pages, blog insights |
| Admin | `admin.py` | ~16 | Visibility rules, stores, departments, users, performance |
| Customer Service | `customer_service.py` | 11 | Freshdesk KPIs, agents, tickets, AI insights |
| Chatbot | `chat.py` | 4 | Message, tools, sessions |
| Work Orders | `work_orders.py` | ~24 | CRUD, attachments, comments, subtasks, notifications, import |
| SEO | `seo/seo.py` | 5 | Overview, collections, AI insights |
| SEO Audit | `seo/audit.py` | 8 | Run audits, list issues, AI rewrites |
| Ads | `ads/ads.py` | 5 | Paid traffic overview, campaigns, event diagnostic |
| Klaviyo | `klaviyo/klaviyo.py` | 4 | Daily totals, messages, recommendations |
| Shipping | `warehouse/shipping.py` | 3 | Daily totals, carrier performance |
| Listing | `listing.py` | 5 | Overview, vendor sync, competitor analysis |
| Listing Audit | `listing_audit.py` | 6 | AI-powered audit, reports, PDF |
| Health | — | 1 | Health check |

### Services Layer (Business Logic)

| Service | File | Function |
|---------|------|----------|
| Google Sheets | `sheets.py` | Read sheet rows as dicts |
| Shopify | `shopify_service.py` | Product tags/price/status updates, token refresh, variant fetch |
| GA4 | `ga4_service.py` | Pageview data, blog metrics, health check |
| Freshdesk | `freshdesk_service.py` | Ticket/agent sync (90-day retention) |
| AI Review | `ai_review.py` | Claude-powered content review (Blogs, Product, Meta Desc, etc.) |
| Content Import | `content_import.py` | Google Sheets -> content_data |
| Variant Sync | `variant_sync.py` | 4-hour background sync |
| Blog Topics | `blog_topics.py` | AI-generated blog topics |
| Listing Audit | `listing_audit.py` | AI audit (inventory, SKU, price, tagging) |
| Report Generator | `report_generator.py` | PDF report generation |
| Chatbot Agent | `chatbot/` | LangGraph ReAct agent with 7 tools + write-guard classifier |

---

## 5. Frontend Layer

### Routing (`frontend/src/App.tsx`)
- Auth guard via `useAuth` hook
- Conditional rendering based on `canView(section)`
- 12 page routes under shared `Layout` (sidebar navigation)

| Route | Page | Section Required |
|-------|------|-----------------|
| `/login` | LoginPage | — |
| `/content` | ContentPage | content |
| `/seo` | SEOPage | seo |
| `/ads` | AdsPage | ads |
| `/work-orders` | WorkOrders | work_orders |
| `/products` | ProductsPage | products |
| `/listing` | ListingPage | products |
| `/customer-service` | CustomerServicePage | customer_service |
| `/klaviyo` | KlaviyoPage | email |
| `/warehouse` | WarehousePage | warehouse |
| `/settings` | SettingsPage | settings |
| `/change-password` | ChangePasswordPage | — |

### Component Architecture
- **Pages**: 12 pages in `src/pages/`
- **Shared Components**: Layout, ErrorBoundary, DateRangeHeader, Analytics, Reports, ProductDrawer, SkuAnalysisPanel, BlogDrawer
- **Modular Sections**:
  - `ad/` — 10 ads components (Overview, KPIs, Funnel, Campaign breakdown, etc.)
  - `seo/` — 14 SEO components (overview KPIs, traffic charts, collections, audit)
  - `chatbot/` — Chat widget, message component, content chat tab
  - `workorders/` — 5 components (List, Kanban, Form, Detail, Import)
  - `ui/` — 4 reusable UI components (PreviewLightbox, CustomDropdown, DateRangePicker, DatePicker)

### API Client (`frontend/src/lib/api.ts`)
- ~130 methods, single file (1011 lines)
- Token stored in `localStorage("tdo_token")`
- 401 auto-redirect to `/login`

### Theme
- Dark-only theme using CSS custom properties + Tailwind `class` strategy
- Forced dark mode on `<html>` element

---

## 6. AI Features

| Feature | Model | Purpose |
|---------|-------|---------|
| Content Review | Anthropic Claude | Scores content (Blogs, Product Desc, Meta Desc) with rubric |
| CS Insights | OpenAI GPT | Analyzes ticket trends, estimates CSAT per agent |
| Blog Topics | OpenAI GPT | Generates blog topic ideas with SEO metadata |
| SEO Rewrites | Anthropic Claude | Suggests SEO improvements for pages |
| Listing Audit | OpenAI GPT | Audits products (inventory/sales, SKU, pricing, tagging) |
| Chatbot | OpenAI GPT-4o (LangGraph) | Answers ecommerce analytics questions via GA4/Shopify |
| Performance Reviews | Anthropic Claude | Generates employee reviews from activity logs |

All AI calls tracked in `ai_usage_log` for cost monitoring.

---

## 7. Database Schema (app.db)

| Table Group | Tables | Purpose |
|-------------|--------|---------|
| **Auth** | `users`, `departments` | User accounts, roles |
| **Work Orders** | `work_orders`, `work_order_assignees`, `work_order_attachments`, `work_order_activity`, `work_order_comments`, `work_order_subtasks`, `notifications` | Task management |
| **Products** | `product_cache`, `product_notes`, `product_todos`, `product_variants`, `product_images`, `shopify_queue`, `store_credentials` | Product data, Shopify sync |
| **Content** | `content_data`, `content_sheet_rows`, `content_url_images`, `work_logs`, `blog_ideas`, `blog_topics`, `content_reviews` | Content workflow |
| **Analytics** | `analytics_cache`, `sync_log`, `performance_snapshots`, `ai_reviews_cache`, `employee_activity_logs` | Metrics tracking |
| **CS** | `freshdesk_tickets`, `freshdesk_agents`, `freshdesk_sync_log`, `cs_ai_insights` | Support tickets |
| **SEO** | `seo_audit_known_urls`, `seo_audit_runs`, `seo_audit_issues`, `seo_audit_page_results`, `seo_audit_ai_rewrites` | SEO audits |
| **Listing Audit** | `listing_audit_results` | AI audit results |
| **Klaviyo** | `klaviyo_daily_totals`, `klaviyo_message_performance`, `klaviyo_recommendations` | Email marketing |
| **Shipping** | `shipping_daily_totals`, `shipping_carrier_performance` | Warehouse |
| **Vendor** | `vendor_audit_data` | Vendor product data |
| **AI Monitor** | `ai_usage_log`, `chat_audit_logs` | AI cost tracking, chatbot audit |

---

## 8. File Inventory

| Category | Count | Key Files |
|----------|-------|-----------|
| Root config | 4 | `.env.example`, `.gitignore`, `start.sh`, `chatbot_architecture.md` |
| Backend entry | 6 | `main.py`, `config.py`, `database.py`, `auth.py`, `models.py`, `redis_cache.py` |
| Backend routes | 15 | `auth_routes.py`, `products.py`, `content.py`, `analytics.py`, `admin.py`, `customer_service.py`, `chat.py`, `work_orders.py`, `listing.py`, `listing_audit.py`, `ads/ads.py`, `seo/seo.py`, `seo/audit.py`, `klaviyo/klaviyo.py`, `warehouse/shipping.py` |
| Backend services | 30+ | `sheets.py`, `shopify_service.py`, `ga4_service.py`, `freshdesk_service.py`, `ai_review.py`, `variant_sync.py`, `chatbot/*`, `klaviyo/*`, `seo/*`, `warehouse/*`, `ads/*` |
| Backend DB | 3 | `app.db`, `data.db`, `in_stock_3.db` |
| Backend data | 2 | `content-data.json`, `dashboard-data.json` |
| Frontend pages | 13 | `LoginPage.tsx`, `ContentPage.tsx`, `ProductsPage.tsx`, `SEOPage.tsx`, `AdsPage.tsx`, `CustomerServicePage.tsx`, `WorkOrders.tsx`, `KlaviyoPage.tsx`, `WarehousePage.tsx`, `ListingPage.tsx`, `SettingsPage.tsx`, `ChangePasswordPage.tsx`, `PerformanceDashboard.tsx` |
| Frontend components | 40+ | `Layout.tsx`, `ProductDrawer.tsx`, `Analytics.tsx`, `BlogDrawer.tsx`, `ad/*`, `seo/*`, `chatbot/*`, `workorders/*`, `ui/*` |
| Frontend config | 6 | `package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.js`, `postcss.config.js` |
| Memory docs | 4 | `MEMORY.md`, `project_overview.md`, `project_ads_section.md`, `feedback_frontend_modularity.md` |
| Scripts | 6 | `agent.md`, `check_db.py`, `create_test_user.py`, `get_user.py`, `test_login.py`, `scratch_schema.py` |

---

## 9. Development & Deployment

### Setup (`start.sh`)
1. Creates Python venv, installs backend deps
2. Copies `.env.example` -> `backend/.env` if not present
3. Starts backend: `uvicorn main:app --port 8000 --reload`
4. Installs npm packages
5. Starts frontend: `npm run dev` (port 5173)

### Environment Variables (34 total)
- `SECRET_KEY`, `DB_PATH`, `FRONTEND_URL`
- Google OAuth2 credentials, Sheet IDs (Product, Blog, Content, Shipping)
- Shopify API credentials, Klaviyo API key
- OpenAI, Anthropic Claude, SerpAPI keys
- Freshdesk domain & API key

### Key Design Decisions
- **Self-hosted** (not Vercel/Convex)
- **Redis is optional** — cache degrades gracefully
- **Background sync tasks** — asyncio tasks for Freshdesk, content, blog analytics, Klaviyo, shipping
- **APScheduler** — deadline reminders (08:00 UTC daily), performance snapshots (Friday 18:30 UTC)
- **Dark-only theme** — no light mode
- **Modular frontend** — each section is its own page + small reusable components

---

## 10. Key Architectural Patterns

1. **Two-database design**: `app.db` for operational data, `data.db` for product dashboards
2. **Section-based RBAC**: Admins control per-section view/edit permissions for non-admin users
3. **AI-first**: Content reviews, CS analysis, SEO, blog generation, listing audits — all AI-powered
4. **Multi-store**: 4 retail brands with independent Shopify stores and credentials
5. **Background sync**: All external integrations use async background schedulers
6. **Cost monitoring**: All AI calls logged with token counts and cost estimates
7. **Agent.md workflow**: Strict AI agent development guidelines (analyze-first, approval-required, production standards)

---

*Report generated from codebase analysis. 130+ source files, 130+ API endpoints, 50+ database tables, 30+ service modules, 40+ React components, 6 external API integrations.*
