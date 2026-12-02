"""
Configuration — loaded from .env or environment variables.
"""
import os
import sys
from pathlib import Path
from dotenv import load_dotenv

# Reconfigure stdout/stderr to UTF-8 on Windows to prevent UnicodeEncodeErrors when printing emojis
if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    except Exception:
        pass


PROJECT_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = Path(__file__).resolve().parent

# Load root defaults first, then backend-specific overrides.
# Some local setups keep shared API keys in the project root .env while
# backend/.env contains only server-local paths and secrets.
for _env_path in [PROJECT_ROOT / ".env", BACKEND_DIR / ".env"]:
    if _env_path.exists():
        load_dotenv(_env_path, override=False)


def _resolve_db_path(value: str) -> str:
    """Resolve DB file paths relative to the backend directory so the app always
    uses the same database regardless of the server's current working directory."""
    p = Path(value)
    if p.is_absolute():
        return str(p)
    return str(BACKEND_DIR / p)


class Settings:
    # Retain the sheet URLs/data; these switches suspend both UI and integration.
    WLIST_WHOLESALE_OOS_ENABLED: bool = os.getenv("WLIST_WHOLESALE_OOS_ENABLED", "false").lower() == "true"
    WLIST_NEW_CUSTOMER_LEADS_ENABLED: bool = os.getenv("WLIST_NEW_CUSTOMER_LEADS_ENABLED", "false").lower() == "true"
    # Shared local file storage. Relative overrides resolve from backend/.
    UPLOADS_DIR: str = _resolve_db_path(os.getenv("UPLOADS_DIR", str(BACKEND_DIR / "uploads")))
    # ── Database ──────────────────────────────────────────────
    DB_PATH: str = _resolve_db_path(os.getenv("DB_PATH", str(PROJECT_ROOT / "backend" / "app.db")))
    INVENTORY_STOCK_SYNC_HOURS: int = max(1, int(os.getenv("INVENTORY_STOCK_SYNC_HOURS", "3")))

    # Transactional email (Zoho SMTP with STARTTLS in production).
    SMTP_HOST: str = os.getenv("SMTP_HOST", "smtppro.zoho.com").strip()
    SMTP_PORT: int = int(os.getenv("SMTP_PORT", "587"))
    SMTP_USER: str = os.getenv("SMTP_USER", "").strip()
    SMTP_PASSWORD: str = (os.getenv("SMTP_PASSWORD") or os.getenv("SMTP_PASS", "")).strip()
    SMTP_FROM_EMAIL: str = os.getenv("SMTP_FROM_EMAIL", "").strip()
    SMTP_FROM_NAME: str = os.getenv("SMTP_FROM_NAME", "TDO Operations").strip()
    # Cloudflare R2 (S3-compatible object storage used by StyleHub)
    CLOUDFLARE_URL: str = os.getenv("CLOUDFLARE_URL", "").strip()
    CLOUDFLARE_ACCESS_KEY_ID: str = os.getenv("CLOUDFLARE_ACCESS_KEY_ID", "").strip()
    CLOUDFLARE_SECRET_ACCESS_KEY: str = os.getenv("CLOUDFLARE_SECRET_ACCESS_KEY", "").strip()
    CLOUDFLARE_BUCKET_NAME: str = os.getenv("CLOUDFLARE_BUCKET_NAME", "").strip()
    STYLEHUB_R2_PREFIX: str = os.getenv("STYLEHUB_R2_PREFIX", "stylehub").strip(" /") or "stylehub"
    STYLEHUB_STORAGE_LIMIT_BYTES: int = int(os.getenv("STYLEHUB_STORAGE_LIMIT_BYTES", str(10 * 1024**3)))
    STYLEHUB_MAX_UPLOAD_BYTES: int = int(os.getenv("STYLEHUB_MAX_UPLOAD_BYTES", str(250 * 1024**2)))

    # Canva Apps SDK placement bridge. These are public identifiers and
    # operational limits; Canva/StyleHub credentials remain server-side.
    CANVA_APP_ID: str = os.getenv("CANVA_APP_ID", "AAHAAEIqK1A").strip()
    CANVA_APP_ORIGIN: str = os.getenv(
        "CANVA_APP_ORIGIN", "https://app-aahaaeiqk1a.canva-apps.com"
    ).strip()
    CANVA_JWKS_URL: str = os.getenv(
        "CANVA_JWKS_URL",
        "https://api.canva.com/rest/v1/apps/AAHAAEIqK1A/jwks",
    ).strip()
    CANVA_PLACEMENT_CLAIM_TTL_SECONDS: int = int(
        os.getenv("CANVA_PLACEMENT_CLAIM_TTL_SECONDS", "86400")
    )
    CANVA_PLACEMENT_CAPABILITY_TTL_SECONDS: int = int(
        os.getenv("CANVA_PLACEMENT_CAPABILITY_TTL_SECONDS", "120")
    )
    CANVA_PLACEMENT_SESSION_TTL_SECONDS: int = int(
        os.getenv("CANVA_PLACEMENT_SESSION_TTL_SECONDS", "1200")
    )
    CANVA_PLACEMENT_MAX_ASSETS: int = int(
        os.getenv("CANVA_PLACEMENT_MAX_ASSETS", "50")
    )
    # Optional fixed Connect token. Refreshable Connect credentials continue
    # to use canva_token.json and are independent from Apps SDK JWTs.
    CANVA_ACCESS_TOKEN: str = os.getenv("CANVA_ACCESS_TOKEN", "").strip()

    # ── Data DB (populated by sync_data.py — dashboard + products) ─
    DATA_DB_PATH: str = _resolve_db_path(os.getenv("DATA_DB_PATH", str(PROJECT_ROOT / "backend" / "data.db")))

    # Optional Semrush 24h CSV import for product Volume/Position on backend startup.
    SEMRUSH_PRODUCT_CSV_PATH: str = os.getenv(
        "SEMRUSH_PRODUCT_CSV_PATH",
        str(PROJECT_ROOT / "backend" / "data" / "product_semrush_24h.csv"),
    )

    # ── Redis ─────────────────────────────────────────────────
    REDIS_URL: str = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
    REDIS_TTL: int = int(os.getenv("REDIS_TTL", "300"))  # 5 min default

    # ── Auth ──────────────────────────────────────────────────
    SECRET_KEY: str = os.getenv("SECRET_KEY", "change-me-in-production-use-openssl-rand-hex-32")
    ACCESS_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "480"))

    # ── Google Sheets ─────────────────────────────────────────
    GOOGLE_CREDENTIALS_JSON: str = os.getenv(
        "GOOGLE_CREDENTIALS_JSON",
        str(PROJECT_ROOT / "backend" / "credentials.json"),
    )
    # Legacy/default OAuth token. Kept for compatibility; GA4 uses this by
    # default, while Sheets gets its own token file so scopes do not collide.
    GOOGLE_TOKEN_JSON: str = os.getenv(
        "GOOGLE_TOKEN_JSON",
        str(PROJECT_ROOT / "backend" / "token.json"),
    )
    GOOGLE_GA4_TOKEN_JSON: str = os.getenv("GOOGLE_GA4_TOKEN_JSON", GOOGLE_TOKEN_JSON)
    GOOGLE_SHEETS_TOKEN_JSON: str = os.getenv(
        "GOOGLE_SHEETS_TOKEN_JSON",
        str(PROJECT_ROOT / "backend" / "sheets_token.json"),
    )
    GOOGLE_ALLOW_LOCAL_OAUTH: bool = os.getenv("GOOGLE_ALLOW_LOCAL_OAUTH", "false").lower() in (
        "1",
        "true",
        "yes",
    )
    _sa = os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON", "")
    GOOGLE_SERVICE_ACCOUNT_JSON: str = (
        str(BACKEND_DIR / _sa)
        if (_sa and not _sa.strip().startswith("{") and not Path(_sa).is_absolute())
        else (_sa or (str(BACKEND_DIR / "service_account.json") if (BACKEND_DIR / "service_account.json").exists() else ""))
    )
    DISPATCH_BOARD_SHEET_ID: str = os.getenv("DISPATCH_BOARD_SHEET_ID", "").strip()

    # Pre-order command center. This dashboard intentionally reads one
    # normalized, read-only tab rather than the legacy editable tracker.
    PREORDER_DASHBOARD_SHEET_ID: str = os.getenv(
        "PREORDER_DASHBOARD_SHEET_ID",
        "1h04g2YrRJwbbLnLfDUfoLDDLUHKKkijD7CWzkCH_o0Q",
    )
    PREORDER_DASHBOARD_SHEET_GID: str = os.getenv(
        "PREORDER_DASHBOARD_SHEET_GID",
        "738384199",
    )
    PREORDER_DASHBOARD_SHEET_TAB: str = os.getenv(
        "PREORDER_DASHBOARD_SHEET_TAB",
        "Pre-Order Data",
    )
    GOOGLE_DRIVE_ROOT_FOLDER_URL: str = os.getenv(
        "GOOGLE_DRIVE_ROOT_FOLDER_URL",
        "https://drive.google.com/drive/folders/root"
    )
    TASK_TRACKER_SHEET_ID: str = os.getenv(
        "TASK_TRACKER_SHEET_ID",
        "1rIvHtqJgQCbKI3pYF00T_CPFxZl2wWYmFZ-mdl-0cdo",
    )
    TASK_TRACKER_SHEET_TAB: str = os.getenv(
        "TASK_TRACKER_SHEET_TAB",
        "Prompt system",
    )
    TASK_TRACKER_SHEET_GID: str = os.getenv(
        "TASK_TRACKER_SHEET_GID",
        "1261538712",
    )
    # Designer → Images → Sheet Data: the PDP process sheet whose image column
    # holds Drive chips (image files or folders); column A is the SKU.
    DESIGNER_PDP_SHEET_ID: str = os.getenv(
        "DESIGNER_PDP_SHEET_ID",
        "1rIvHtqJgQCbKI3pYF00T_CPFxZl2wWYmFZ-mdl-0cdo",
    )
    DESIGNER_PDP_SHEET_TAB: str = os.getenv("DESIGNER_PDP_SHEET_TAB", "PDP PROCESS")
    DESIGNER_PDP_SHEET_GID: str = os.getenv("DESIGNER_PDP_SHEET_GID", "208203885")
    # Header text of column M in PDP PROCESS (matched case-insensitively).
    DESIGNER_PDP_IMAGE_COLUMN: str = os.getenv("DESIGNER_PDP_IMAGE_COLUMN", "Retouching Lifestyle IMG")
    # Sheet index refresh and per-row image re-check intervals; the warmer
    # pre-resolves every row at start-up so first searches are served from cache.
    DESIGNER_PDP_REFRESH_SECONDS: int = int(os.getenv("DESIGNER_PDP_REFRESH_SECONDS", "600"))
    DESIGNER_PDP_IMAGE_TTL_SECONDS: int = int(os.getenv("DESIGNER_PDP_IMAGE_TTL_SECONDS", "1800"))
    DESIGNER_PDP_WARM: bool = os.getenv("DESIGNER_PDP_WARM", "true").lower() in ("1", "true", "yes")
    PRODUCT_SHEET_ID: str = os.getenv(
        "PRODUCT_SHEET_ID",
        "1ukT3NvNI8PXNUiv3yeqIj4eyl9GP4I477AHtchT_5mM",
    )
    PRODUCT_SHEET_TAB: str = os.getenv("PRODUCT_SHEET_TAB", "Sheet1")
    PRODUCT_BULK_TAGS_SHEET_ID: str = os.getenv(
        "PRODUCT_BULK_TAGS_SHEET_ID",
        "1Nv3W7ZqVC-EfL5A7UmbKT6yV3Kwfg1gGNnAwmkMiFOg",
    )
    PRODUCT_BULK_TAGS_SHEET_GID: int = int(os.getenv("PRODUCT_BULK_TAGS_SHEET_GID", "1189404911"))
    PRODUCT_BULK_TAGS_SHEET_URL: str = os.getenv(
        "PRODUCT_BULK_TAGS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1Nv3W7ZqVC-EfL5A7UmbKT6yV3Kwfg1gGNnAwmkMiFOg/edit?gid=1189404911#gid=1189404911",
    )
    INSTOCK_DB_PATH: str = _resolve_db_path(
        os.getenv(
            "INSTOCK_DB_PATH",
            str(PROJECT_ROOT / "backend" / "instock.db"),
        )
    )
    # Frontend URL used by CORS and redirects
    FRONTEND_URL: str = os.getenv("FRONTEND_URL", "http://localhost:3000")
    BLOG_SHEET_ID: str = os.getenv(
        "BLOG_SHEET_ID",
        "1PFIK8wQ9M_xJ2vZWQJQGyE8X60eHz-37MHshpZBbBTI",
    )
    CONTENT_SHEET_ID: str = os.getenv(
        "CONTENT_SHEET_ID",
        "11-yw4l9GV1S1KDccs0Qo53IMhVqwenZCg3v4NtgwizI",
    )
    CONTENT_SHEET_TAB: str = os.getenv("CONTENT_SHEET_TAB", "Work")
    CONTENT_SYNC_INTERVAL: int = int(os.getenv("CONTENT_SYNC_INTERVAL", "300"))

    # Viktor Listing Queue. The sheet is copied into app.db manually or once
    # nightly after business hours; the UI never reads Google directly.
    VICTOR_LISTING_QUEUE: str = os.getenv("VICTOR_LISTING_QUEUE", "").strip()
    VICTOR_LISTING_QUEUE_TAB: str = os.getenv(
        "VICTOR_LISTING_QUEUE_TAB", "Inventory Review"
    ).strip()
    VICTOR_LISTING_QUEUE_SYNC_TIME: str = os.getenv(
        "VICTOR_LISTING_QUEUE_SYNC_TIME", "23:00"
    ).strip()
    VICTOR_LISTING_QUEUE_SYNC_TIMEZONE: str = os.getenv(
        "VICTOR_LISTING_QUEUE_SYNC_TIMEZONE", "America/New_York"
    ).strip()
    LISTING_INVENTORY_MAX_ROWS: int = int(os.getenv("LISTING_INVENTORY_MAX_ROWS", "500000"))
    LISTING_INVENTORY_BATCH_SIZE: int = max(
        1, min(250, int(os.getenv("LISTING_INVENTORY_BATCH_SIZE", "250")))
    )

    CUSTOMER_MASTER_SHEET_ID: str = os.getenv(
        "CUSTOMER_MASTER_SHEET_ID",
        "12eubVaosgBhLEaEeP0ERAZPOwcC0LVaF3uoZw9gF6-M",
    )
    CUSTOMER_MASTER_SHEET_TAB: str = os.getenv(
        "CUSTOMER_MASTER_SHEET_TAB",
        "Customer_Intel_Master",
    )

    # ── Missing Items from Verified Sources (Listing Maintenance) ──
    # Committed defaults, overridable by env. The literals live here so a merge
    # shows reviewers exactly which workbooks the tab reads.
    MISSING_ITEMS_TRACKER_SHEET_ID: str = os.getenv(
        "MISSING_ITEMS_TRACKER_SHEET_ID",
        "1E8UvDfdatUEZ6tWF1EMEkDlDVNQksbZdwWlCE1NURPA",
    )
    MISSING_ITEMS_TRACKER_SHEET_URL: str = os.getenv(
        "MISSING_ITEMS_TRACKER_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1E8UvDfdatUEZ6tWF1EMEkDlDVNQksbZdwWlCE1NURPA/edit",
    )
    MISSING_ITEMS_SOURCES_SHEET_ID: str = os.getenv(
        "MISSING_ITEMS_SOURCES_SHEET_ID",
        "1gfv2wC_cNHIuLCA0lQrtx1COhh6hiIYoGg_tcGA3L4A",
    )
    MISSING_ITEMS_SOURCES_SHEET_URL: str = os.getenv(
        "MISSING_ITEMS_SOURCES_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1gfv2wC_cNHIuLCA0lQrtx1COhh6hiIYoGg_tcGA3L4A/edit",
    )
    MISSING_ITEMS_SOURCES_SHEET_TAB: str = os.getenv(
        "MISSING_ITEMS_SOURCES_SHEET_TAB",
        "TDO_vendor_two_verified_sources.csv",
    )

    REVIEWS_SHEET_URL: str = os.getenv(
        "REVIEWS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1xRe4By1fkmU_odFyFAQc5EEt8B_MzkE7ILNDrGmkABM/edit"
    )

    SOP_SPREADSHEET_ID: str = os.getenv(
        "SOP_SPREADSHEET_ID",
        "1Yym0ZmGn-YJnrBvSJVDuo3dVU8PeDneHImTmy5KSzw4",
    )
    SOP_SHEET_TAB: str = os.getenv("SOP_SHEET_TAB", "Listings")
    # The "Listings Review" tab of the SAME SOP spreadsheet — a derived review of
    # the Listings tab. Listings stays the source of truth (and the only tab the
    # dashboard writes back to); this tab is read purely to pick up the columns
    # Listings does not carry, currently "Recommended next step". Configurable so
    # the tab can be renamed without a code change.
    SOP_REVIEW_TAB: str = os.getenv("SOP_REVIEW_TAB", "Listings Review")
    # The "Wholesale" tab of the SAME SOP spreadsheet. Its structured block
    # (rows with a Task in column A) is the wholesale SOP; the trailing block
    # BELOW it — blank column A, a name in column B — is the Wholesale Customer
    # Service list the owner asked for, and that is what the new department tab
    # reads. Kept configurable so the tab can be renamed without a code change.
    SOP_WHOLESALE_TAB: str = os.getenv("SOP_WHOLESALE_TAB", "Wholesale")

    SOP_SHEET_URL: str = os.getenv(
        "SOP_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1Yym0ZmGn-YJnrBvSJVDuo3dVU8PeDneHImTmy5KSzw4/edit#gid=121840031"
    )

    CS_TICKET_LOG_SHEET_URL: str = os.getenv(
        "CS_TICKET_LOG_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E/edit?gid=1280757628#gid=1280757628"
    )

    WDO_CAMPAIGN_SHEET_URL: str = os.getenv(
        "WDO_CAMPAIGN_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1y59MJxuJeY-OvobF7p1okmUO73zdfRg3iQABxGP9Bn0/edit?gid=0#gid=0"
    )

    KOS_CAMPAIGN_SHEET_URL: str = os.getenv("KOS_CAMPAIGN_SHEET_URL", "")
    IM_CAMPAIGN_SHEET_URL: str = os.getenv("IM_CAMPAIGN_SHEET_URL", "")
    CONVERSION_SHEET_URL: str = os.getenv("CONVERSION_SHEET_URL", "")

    KLAVIYO_API_KEY: str = os.getenv("KLAVIYO_API_KEY", "")
    # Local development only: create Task Management tasks without appending
    # them to the task Google Sheet (for machines with no Google credentials).
    # Off unless the backend is started with TASKS_LOCAL_ONLY=1.
    TASKS_LOCAL_ONLY: bool = os.getenv("TASKS_LOCAL_ONLY", "") == "1"
    KLAVIYO_MAIN_LIST_ID: str = os.getenv("KLAVIYO_MAIN_LIST_ID", "NN2KNJ")
    KLAVIYO_FIX_NOW_SHEET_ID: str = os.getenv(
        "KLAVIYO_FIX_NOW_SHEET_ID",
        "1P2qDy2jRnhxNT96ZNgmGSnobwMZRa5l1bEUMvH4WG50",
    )
    KLAVIYO_FIX_NOW_SHEET_GID: str = os.getenv("KLAVIYO_FIX_NOW_SHEET_GID", "0")
    KLAVIYO_EXECUTIVE_SUMMARY_GID: str = os.getenv("KLAVIYO_EXECUTIVE_SUMMARY_GID", "1203777898")
    KLAVIYO_FLOW_REVENUE_GID: str = os.getenv("KLAVIYO_FLOW_REVENUE_GID", "749156802")
    KLAVIYO_FLOW_FAILURES_GID: str = os.getenv("KLAVIYO_FLOW_FAILURES_GID", "1041574884")
    KLAVIYO_ABANDONED_CART_GID: str = os.getenv("KLAVIYO_ABANDONED_CART_GID", "386237117")
    KLAVIYO_REVENUE_LEAKS_GID: str = os.getenv("KLAVIYO_REVENUE_LEAKS_GID", "1375038288")
    KLAVIYO_WINBACK_FAILURES_GID: str = os.getenv("KLAVIYO_WINBACK_FAILURES_GID", "360393858")
    KLAVIYO_LIST_QUALITY_GID: str = os.getenv("KLAVIYO_LIST_QUALITY_GID", "1779829252")
    KLAVIYO_LIFECYCLE_GAPS_GID: str = os.getenv("KLAVIYO_LIFECYCLE_GAPS_GID", "737706180")
    KLAVIYO_WHAT_CHANGED_GID: str = os.getenv("KLAVIYO_WHAT_CHANGED_GID", "968876999")
    CUSTOMER_INTEL_SHEET_ID: str = os.getenv(
        "CUSTOMER_INTEL_SHEET_ID",
        "12eubVaosgBhLEaEeP0ERAZPOwcC0LVaF3uoZw9gF6-M",
    )
    CUSTOMER_INTEL_SHEET_TAB: str = os.getenv("CUSTOMER_INTEL_SHEET_TAB", "Customer_Intel_Master")
    SHIPPING_SHEET_ID: str = os.getenv(
        "SHIPPING_SHEET_ID",
        "1766EhIDDEi1JZAyIFw7Qfku8NiffwEwt0IfAip1f3LQ",
    )
    SHIPPING_COST_CONTROL_SHEET_ID: str = os.getenv(
        "SHIPPING_COST_CONTROL_SHEET_ID",
        "1YhwYYvmKDbF1E-eENzUog2NY78dnu_OlJRf4xsTo0CM",
    )
    LISTING_OVERVIEW_SHEET_ID: str = os.getenv(
        "LISTING_OVERVIEW_SHEET_ID",
        "1hUwcTNMGtAcD1dydFPpq7U5agMCP3Xi0scD8b_s-udw",
    )
    # Bot health dashboards (Inventory › Inventory Health, Customers and Support ›
    # Customer Service Health, Listing › Product Listings Health). One Grok tracker
    # sheet each, written by the bots; the dashboards only read them.
    INVENTORY_HEALTH_SHEET_ID: str = os.getenv(
        "INVENTORY_HEALTH_SHEET_ID",
        "1NQOlnd3CdzLI2nbUnyhwd-v-s5mUJHq5f6Ton798jjE",
    )
    CUSTOMER_SERVICE_HEALTH_SHEET_ID: str = os.getenv(
        "CUSTOMER_SERVICE_HEALTH_SHEET_ID",
        "1k0g3RrXkOr1K1AWMBSLn5kDf9uX9KgMtY52dK2dEoUU",
    )
    LISTINGS_HEALTH_SHEET_ID: str = os.getenv(
        "LISTINGS_HEALTH_SHEET_ID",
        "1VzYJzQ2S_wF4sCYkaf0khHbp0AYQ7zjsnZETUtr9s0k",
    )
    # Returns › Returns Health (Grok Returns sheet, written by the Returns Bot).
    RETURNS_HEALTH_SHEET_ID: str = os.getenv(
        "RETURNS_HEALTH_SHEET_ID",
        "12U2YHI70gg_DEzs5TEZzYb4RUOqvPj9DowI7XKwrjHA",
    )
    # Products › Image Health (Grok Taste Tracker sheet, written by the Image Taste bot and Viktor).
    IMAGE_HEALTH_SHEET_ID: str = os.getenv(
        "IMAGE_HEALTH_SHEET_ID",
        "1X2Mu1lGTM6yJhpJg3UhVz0Nr_xCFzDb__BzYtXdwiGg",
    )
    # Orders › Order Shipping Health (Grok Shipping Bot sheet, written by the shipping bot).
    ORDER_SHIPPING_HEALTH_SHEET_ID: str = os.getenv(
        "ORDER_SHIPPING_HEALTH_SHEET_ID",
        "1OdpOvC1z-c2WfglBa70x23eKiLOgHgVNpX2WksKoiyk",
    )
    # Orders › Out of Stock Health (Grok Out of Stock sheet, written by the out-of-stock bot and Viktor).
    OOS_HEALTH_SHEET_ID: str = os.getenv(
        "OOS_HEALTH_SHEET_ID",
        "1k__ugvOqjRxQx5xDXr3W_BOtGdh7CLP0cBOWDBp8RVg",
    )
    LISTING_OVERVIEW_TODAY_TAB: str = os.getenv(
        "LISTING_OVERVIEW_TODAY_TAB",
        "Today's Listings",
    )
    LISTING_OVERVIEW_MTD_TAB: str = os.getenv(
        "LISTING_OVERVIEW_MTD_TAB",
        "MTD Tally",
    )
    SHIPSTATION_SUMMARY_SHEET_ID: str = os.getenv(
        "SHIPSTATION_SUMMARY_SHEET_ID",
        "1N_CeWo0U5Vf3ulbo2fAzvfGYRIuu5mhgPKenSmdAybM",
    )
    SHIPSTATION_SUMMARY_SHEET_GID: int = int(os.getenv(
        "SHIPSTATION_SUMMARY_SHEET_GID", "2047532968",
    ))
    SHIPSTATION_SUMMARY_SHEET_TAB: str = os.getenv(
        "SHIPSTATION_SUMMARY_SHEET_TAB",
        "",
    )
    # Shared workbook used only as a container for page-owned tag worksheets
    # when a database-backed Custom Section has no Google Sheet connection.
    CUSTOM_PAGE_TAG_CATALOG_SHEET_ID: str = os.getenv(
        "CUSTOM_PAGE_TAG_CATALOG_SHEET_ID",
        SHIPSTATION_SUMMARY_SHEET_ID,
    )
    STYLEHUB_TAG_CATALOG_SHEET_ID: str = os.getenv("STYLEHUB_TAG_CATALOG_SHEET_ID", CUSTOM_PAGE_TAG_CATALOG_SHEET_ID)
    STYLEHUB_TAG_CATALOG_TAB: str = os.getenv("STYLEHUB_TAG_CATALOG_TAB", "Pic Bank Tags")

    # ── ShipStation Issues Queue (Google Sheet) ──────────────
    SHIPSTATION_ISSUES_SHEET_ID: str = os.getenv(
        "SHIPSTATION_ISSUES_SHEET_ID",
        "1HBQxqzSBLcFtsR5IHrzRfFlZYj4Rr8EQM-YC9LpprlM",
    )
    SHIPSTATION_ISSUES_SHEET_GID: int = int(os.getenv(
        "SHIPSTATION_ISSUES_SHEET_GID", "726653235",
    ))

    # ── ShipStation Exception Queue (Google Sheet) ───────────
    # The 9-column exceptions sheet behind /api/shipstation-exceptions.
    # Distinct from SHIPSTATION_ISSUES_SHEET_ID (the legacy 17-column queue)
    # and from anything the Shipping Cost Control dashboard reads.
    SHIPSTATION_EXCEPTION_QUEUE_SHEET_ID: str = os.getenv(
        "SHIPSTATION_EXCEPTION_QUEUE_SHEET_ID",
        "1NN81_eGcoqrn-8mOe59-JBybr1QimqRys1QKNQmnW8k",
    )
    SHIPSTATION_EXCEPTION_QUEUE_SHEET_GID: int = int(os.getenv(
        "SHIPSTATION_EXCEPTION_QUEUE_SHEET_GID", "0",
    ))

    # ── Merchant Center (product feed issues sheet) ──────────
    MERCHANT_CENTER_SHEET_ID: str = os.getenv(
        "MERCHANT_CENTER_SHEET_ID",
        "1lFm87QwBxvttaQkJRWzfomlGdjbAABXcZT2EV2WYhJ8",
    )

    # ── Product Tags (title/length audit sheet) ──────────────
    PRODUCT_TAGS_SHEET_ID: str = os.getenv(
        "PRODUCT_TAGS_SHEET_ID",
        "1ulVvgBazFT60dIemaQL5NUGlfGo0EBJZ",
    )
    PRODUCT_TAGS_SHEET_GID: int = int(os.getenv(
        "PRODUCT_TAGS_SHEET_GID", "774211484",
    ))

    # ── Vendor List (merchandising) ──────────────────────────
    VENDOR_LIST_SHEET_ID: str = os.getenv(
        "VENDOR_LIST_SHEET_ID",
        "1CDCTVPLQEFc0e4A1xs27MC_PAB0ikWcShApWIIic7HU",
    )
    VENDOR_LIST_SHEET_GID: int = int(os.getenv(
        "VENDOR_LIST_SHEET_GID", "0",
    ))

    # ── Vendor Tracker (operations) ──
    VENDOR_TRACKER_SHEET_ID: str = os.getenv(
        "VENDOR_TRACKER_SHEET_ID",
        "1PPEIIIqU74SScTZQ95TeGUBbVhgssugiZSgGvux89HI",
    )
    VENDOR_TRACKER_SHEET_GID: int = int(os.getenv(
        "VENDOR_TRACKER_SHEET_GID", "0",
    ))
    VENDOR_TRACKER_SHEET_TAB: str = os.getenv(
        "VENDOR_TRACKER_SHEET_TAB", "Vendor Tracker Data",
    )
    # Vendor Coverage reads the boss-owned reference tab only. The operations
    # tracker above remains a separate, writable projection.
    VENDOR_COVERAGE_TRACKER_SHEET_ID: str = os.getenv(
        "VENDOR_COVERAGE_TRACKER_SHEET_ID", VENDOR_TRACKER_SHEET_ID,
    )
    VENDOR_COVERAGE_TRACKER_SHEET_GID: int = int(os.getenv(
        "VENDOR_COVERAGE_TRACKER_SHEET_GID", "0",
    ))
    VENDOR_COVERAGE_TRACKER_SHEET_TAB: str = os.getenv(
        "VENDOR_COVERAGE_TRACKER_SHEET_TAB", "Sheet1",
    )

    PRODUCT_PERFORMANCE_SHEET_ID: str = os.getenv(
        "PRODUCT_PERFORMANCE_SHEET_ID",
        "1ukT3NvNI8PXNUiv3yeqIj4eyl9GP4I477AHtchT_5mM",
    )

    TEMPLATE_SHEET_URL: str = os.getenv(
        "TEMPLATE_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/17PYoN7yfuXyOw89cXH8aQ917emj5RgOzC0olaaRr4I0/edit?gid=0#gid=0",
    )
    ALT_TAG_SHEET_URL: str = os.getenv(
        "ALT_TAG_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1z7dMxlKSoXX25AnbJdc43HJ7Gk6NinvMi97qc5ch-R8/edit?usp=sharing",
    )
    WHOLESALE_OOS_SHEET_URL: str = os.getenv(
        "WHOLESALE_OOS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1VtXFVgKvUn-yP0WVTCdvkiVwkRRAlzfFOHSC5EHCTA4/edit?gid=0#gid=0",
    )
    ECOMMERCE_DISCOUNT_SHEET_URL: str = os.getenv(
        "ECOMMERCE_DISCOUNT_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1UENs03M_0HJpFpTiYBjCFC-2hNWO3wUlwuReEeJfRx0/edit?gid=0#gid=0",
    )
    ECOMMERCE_SIZE_CHART_SHEET_URL: str = os.getenv(
        "ECOMMERCE_SIZE_CHART_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1WbF9Iu8dF30HBze1J1A_RrDcwa42Vhee9EK4aQ_w1cM/edit?gid=0#gid=0",
    )

    WHOLESALE_OOS_CACHE_TTL: int = int(os.getenv("WHOLESALE_OOS_CACHE_TTL", "300"))
    # How often the warm-up loop re-reads the sheet on its own. The five-minute
    # TTL above is the freshness guarantee; this only keeps it from going cold.
    WHOLESALE_OOS_REFRESH_HOURS: float = float(os.getenv("WHOLESALE_OOS_REFRESH_HOURS", "6"))

    VIKTOR_LOGS_SHEET_URL: str = os.getenv(
        "VIKTOR_LOGS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1XR_BzGwe_y7Qf1VdzK6ZWq0Ifq8MpKkLauwr_QSZcHo/edit?gid=0#gid=0",
    )

    DROPSHIP_CHECKER_SHEET_URL: str = os.getenv(
        "DROPSHIP_CHECKER_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1eCsgkfGXpM0mPg1mu11NE0QOgplrOKxsarrBMbH55BA/edit?gid=0#gid=0",
    )
    VIKTOR_API_KEY: str = os.getenv("VIKTOR_API_KEY", "")
    VIKTOR_API_BASE_URL: str = os.getenv("VIKTOR_API_BASE_URL", "https://api.viktor.com/api/public/v1")
    VIKTOR_COMPAT_BASE_URL: str = os.getenv("VIKTOR_COMPAT_BASE_URL", "")
    VIKTOR_CHAT_MODEL: str = os.getenv("VIKTOR_CHAT_MODEL", "viktor")
    VIKTOR_MAX_TOOL_ROUNDS: int = int(os.getenv("VIKTOR_MAX_TOOL_ROUNDS", "2"))
    VIKTOR_MAX_TOOL_CALLS_PER_ROUND: int = int(os.getenv("VIKTOR_MAX_TOOL_CALLS_PER_ROUND", "4"))
    VIKTOR_CREDIT_USD_RATE: float = float(os.getenv("VIKTOR_CREDIT_USD_RATE", "0") or 0)
    VIKTOR_ASSISTANT_TIMEOUT_SECONDS: int = int(os.getenv("VIKTOR_ASSISTANT_TIMEOUT_SECONDS", "120"))
    VENDOR_COVERAGE_AI_MIN_CONFIDENCE: float = float(os.getenv(
        "VENDOR_COVERAGE_AI_MIN_CONFIDENCE", "0.85",
    ))
    DASHBOARD_MCP_ENABLED: bool = os.getenv("DASHBOARD_MCP_ENABLED", "false").lower() in ("1", "true", "yes")
    DASHBOARD_MCP_URL: str = os.getenv("DASHBOARD_MCP_URL", "http://127.0.0.1:8000/mcp")
    DASHBOARD_MCP_TOKEN: str = os.getenv("DASHBOARD_MCP_TOKEN", "")
    DASHBOARD_MCP_TIMEOUT_SECONDS: int = int(os.getenv("DASHBOARD_MCP_TIMEOUT_SECONDS", "10"))

    WORKFOLIO_PRODUCTIVITY_SHEET_URL: str = os.getenv(
        "WORKFOLIO_PRODUCTIVITY_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1L3RcoovDrMLd2spnV-DFQM3OXOwTVjk3NyQSuuRGTwM/edit?usp=sharing",
    )
    WORKFOLIO_SCREENSHOT_INTERVAL: int = int(os.getenv("WORKFOLIO_SCREENSHOT_INTERVAL", "60"))
    WORKFOLIO_SCREENSHOT_BATCH: int = int(os.getenv("WORKFOLIO_SCREENSHOT_BATCH", "30"))
    WORKFOLIO_VIKTOR_IMAGES_PER_REQUEST: int = int(
        os.getenv("WORKFOLIO_VIKTOR_IMAGES_PER_REQUEST", "10")
    )
    WORKFOLIO_VIKTOR_REQUESTS_PER_MINUTE: int = int(
        os.getenv("WORKFOLIO_VIKTOR_REQUESTS_PER_MINUTE", "4")
    )
    WORKFOLIO_VIKTOR_DAILY_REQUEST_LIMIT: int = int(
        os.getenv(
            "WORKFOLIO_VIKTOR_DAILY_LIMIT",
            os.getenv("WORKFOLIO_VIKTOR_DAILY_REQUEST_LIMIT", "2000"),
        )
    )
    WORKFOLIO_VIKTOR_RETRY_LIMIT: int = int(os.getenv("WORKFOLIO_VIKTOR_RETRY_LIMIT", "3"))
    # Token is created in the Workfolio admin dashboard under Settings -> API Token.
    # It stays on the server. The browser never receives it.
    WORKFOLIO_API_BASE_URL: str = os.getenv(
        "WORKFOLIO_API_BASE_URL",
        "https://devbackend.getworkfolio.com",
    )
    WORKFOLIO_API_TOKEN: str = os.getenv("WORKFOLIO_API_TOKEN", "")

    PRODUCT_ISSUES_SHEET_URL: str = os.getenv(
        "PRODUCT_ISSUES_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1QDBLDLmSSa7Oj1Wj9tkZ4MD3E00J9sddOnvAEQi7fjg/edit?usp=sharing",
    )

    PRODUCT_FEED_AUDIT_SHEET_ID: str = os.getenv(
        "PRODUCT_FEED_AUDIT_SHEET_ID",
        "1uZUoV47nkMrZW4O55tWCVQmjGbK0XAAyxE-3rRmvjMo",
    )
    PRODUCT_FEED_AUDIT_SHEET_TAB: str = os.getenv(
        "PRODUCT_FEED_AUDIT_SHEET_TAB",
        "Product Feed Audit",
    )
    PRODUCT_FEED_AUDIT_SHEET_GID: str = os.getenv("PRODUCT_FEED_AUDIT_SHEET_GID", "922861842")



    MANUAL_RETURNS_SHEET_URL: str = os.getenv(
        "MANUAL_RETURNS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1rQEsnBgiHXPusQo0RQPQp3Kk0I2s5jsZQeJXfaiqxrY/edit?gid=96362075#gid=96362075",
    )

    WHOLESALE_OOS_SHEET_URL: str = os.getenv(
        "WHOLESALE_OOS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1VtXFVgKvUn-yP0WVTCdvkiVwkRRAlzfFOHSC5EHCTA4/edit?gid=0#gid=0",
    )

    # ── Google Search Console Issues ─────────────────────────
    GSC_ISSUES_SHEET_ID: str = os.getenv(
        "GSC_ISSUES_SHEET_ID",
        "1IDNM8ho8SH5i1R6ubT1pNh_yC8Ns_U3KxzR2S7NHkhA",
    )

    # SEO Sheet Data tab (Google Sheet shown inside the SEO dashboard)
    SEO_SHEET_ID: str = os.getenv(
        "SEO_SHEET_ID",
        "1lFm87QwBxvttaQkJRWzfomlGdjbAABXcZT2EV2WYhJ8",
    )
    SEO_SHEET_TABS: str = os.getenv(
        "SEO_SHEET_TABS",
        "TDO,pages,Kos product issue,Wholesaletdo",
    )

    # ── Shopify (fallback — prefer DB store_credentials) ──────
    SHOPIFY_API_VERSION: str = os.getenv("SHOPIFY_API_VERSION", "2024-04")
    # Shared fallback HMAC secret. Used when a store has no secret of its own.
    SHOPIFY_WEBHOOK_SECRET: str = os.getenv("SHOPIFY_WEBHOOK_SECRET", "")
    # Per-store HMAC secrets for the same POST /api/products/webhook endpoint.
    # Set TDO_SHOPIFY_WEBHOOK_SECRET, WDO_SHOPIFY_WEBHOOK_SECRET, and so on.
    SHOPIFY_WEBHOOK_SECRETS: dict[str, str] = {}
    for _store in ("TDO", "WDO", "KOS", "IM"):
        _secret = (os.getenv(f"{_store}_SHOPIFY_WEBHOOK_SECRET") or "").strip()
        if _secret:
            SHOPIFY_WEBHOOK_SECRETS[_store] = _secret

    # Extra webhook shop domains → store, e.g.
    # SHOPIFY_WEBHOOK_DOMAIN_ALIASES=tdostagingaiteam.myshopify.com:TDO
    SHOPIFY_WEBHOOK_DOMAIN_ALIASES: dict[str, str] = {}
    for _alias in (os.getenv("SHOPIFY_WEBHOOK_DOMAIN_ALIASES") or "").split(","):
        _alias = _alias.strip()
        if not _alias or ":" not in _alias:
            continue
        _domain, _store = _alias.rsplit(":", 1)
        _domain = _domain.strip().lower()
        _store = _store.strip().upper()
        if _domain and _store in {"TDO", "WDO", "KOS", "IM"}:
            SHOPIFY_WEBHOOK_DOMAIN_ALIASES[_domain] = _store

    # Per-store env var tokens (override DB credentials on startup)
    STORE_TOKENS: dict[str, str] = {}
    STORE_DOMAINS: dict[str, str] = {}
    for store in ("TDO", "WDO", "KOS", "IM"):
        tok = os.getenv(f"{store}_SHOPIFY_TOKEN")
        dom = os.getenv(f"{store}_SHOP_DOMAIN")
        if tok:
            STORE_TOKENS[store.lower()] = tok
        if dom:
            STORE_DOMAINS[store.lower()] = dom

    # ── In-Stock DB (source for store_credentials) ────────────
    INSTOCK_DB_PATH: str = _resolve_db_path(
        os.getenv(
            "INSTOCK_DB_PATH",
            str(PROJECT_ROOT / "backend" / "in_stock_3.db"),
        )
    )

    # ── Frontend ──────────────────────────────────────────────
    FRONTEND_URL: str = os.getenv("FRONTEND_URL", "http://localhost:5173")


    # ── Anthropic ─────────────────────────────────────────────
    ANTHROPIC_API_KEY: str = os.getenv("ANTHROPIC_API_KEY", "")
    ANTHROPIC_MODEL: str = os.getenv("ANTHROPIC_MODEL", "claude-haiku-4-5")
    ANTHROPIC_MODEL_INSIGHTS: str = os.getenv("ANTHROPIC_MODEL_INSIGHTS", "claude-opus-4-7")

    # ── OpenAI ────────────────────────────────────────────────
    OPENAI_API_KEY: str = os.getenv("OPENAI_API_KEY", "")
    OPENAI_MODEL: str = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    OPENAI_MODEL_INSIGHTS: str = os.getenv("OPENAI_MODEL_INSIGHTS", "gpt-4o")

    # ── DeepSeek ────────────────────────────────────────────────
    DEEPSEEK_API_KEY: str = os.getenv("DEEPSEEK_API_KEY", "")
    DEEPSEEK_BASE_URL: str = os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com")
    DEEPSEEK_MODEL: str = os.getenv("DEEPSEEK_MODEL", "deepseek-chat")
    DEEPSEEK_MODEL_INSIGHTS: str = os.getenv("DEEPSEEK_MODEL_INSIGHTS", "deepseek-chat")

    # ── Groq (free ultra-fast speech-to-text & vision mediator) ───────────────
    # Used by the AI Assistant multi-modal pipeline to transcribe audio/video
    # files and video links before passing clean text to Viktor AI.
    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "").strip(' "\'')
    GROQ_WHISPER_MODEL: str = os.getenv("GROQ_WHISPER_MODEL", "whisper-large-v3")
    GROQ_VISION_MODEL: str = os.getenv("GROQ_VISION_MODEL", "llama-3.2-11b-vision-preview")

    # ── ShipStation ───────────────────────────────────────────
    SHIPSTATION_API_KEY: str = os.getenv("SHIPSTATION_API_KEY", "aBNcfqDRee2J+6rGmVNa9yaILTd0pWcpmVnmfROdtBM")
    SHIPSTATION_EXCEPTIONS_SHEET_ID: str = os.getenv(
        "SHIPSTATION_EXCEPTIONS_SHEET_ID",
        "1HBQxqzSBLcFtsR5IHrzRfFlZYj4Rr8EQM-YC9LpprlM",
    )
    SHIPSTATION_EXCEPTIONS_SHEET_TAB: str = os.getenv(
        "SHIPSTATION_EXCEPTIONS_SHEET_TAB",
        "Exceptions",
    )
    SHIPSTATION_ISSUES_SHEET_ID: str = os.getenv(
        "SHIPSTATION_ISSUES_SHEET_ID",
        SHIPSTATION_EXCEPTIONS_SHEET_ID,
    )
    _issues_gid = os.getenv("SHIPSTATION_ISSUES_SHEET_GID")
    SHIPSTATION_ISSUES_SHEET_GID: int | None = int(_issues_gid) if _issues_gid else None

    # ── SerpAPI (Google Trends for blog_topics service) ───────
    SERPAPI_KEY: str = os.getenv("SERPAPI_KEY", "")
    TAVILY_API_KEY: str = os.getenv("TAVILY_API_KEY", "")

    # ── Meta Ads API ─────────────────────────────────────────
    META_ADS_ACCESS_TOKEN: str = os.getenv("META_ADS_ACCESS_TOKEN", "")
    META_ADS_ACCOUNT_ID: str = os.getenv("META_ADS_ACCOUNT_ID", "")
    META_ADS_API_VERSION: str = "v22.0"

    # ── Freshdesk (Customer Service module) ───────────────────
    FRESHDESK_DOMAIN: str = os.getenv("FRESHDESK_DOMAIN", "")
    FRESHDESK_API_KEY: str = os.getenv("FRESHDESK_API_KEY", "")
    FRESHDESK_SYNC_INTERVAL: int = int(os.getenv("FRESHDESK_SYNC_INTERVAL", "3600"))   # 1h
    FRESHDESK_LOOKBACK_DAYS: int = int(os.getenv("FRESHDESK_LOOKBACK_DAYS", "15"))
    VENDOR_COVERAGE_FRESHDESK_LOOKBACK_DAYS: int = max(1, int(os.getenv(
        "VENDOR_COVERAGE_FRESHDESK_LOOKBACK_DAYS", "90",
    )))
    INVENTORY_VENDOR_UPDATE_DAYS: int = max(1, int(os.getenv(
        "INVENTORY_VENDOR_UPDATE_DAYS", "90",
    )))
    VENDOR_COVERAGE_FRESHDESK_TICKET_LIMIT: int = max(1, min(100, int(os.getenv(
        "VENDOR_COVERAGE_FRESHDESK_TICKET_LIMIT", "50",
    ))))
    VENDOR_COVERAGE_INBOXES: tuple[str, ...] = tuple(
        value.strip().casefold()
        for value in os.getenv("VENDOR_COVERAGE_INBOXES", "").split(",")
        if value.strip()
    )
    VENDOR_COVERAGE_EMAILS_SHEET_ID: str = os.getenv(
        "VENDOR_COVERAGE_EMAILS_SHEET_ID",
        "1wrFOm0HGm3qUhvVib63lPhJYhmfu0kPGEffDYWp3UN0",
    ).strip()
    VENDOR_COVERAGE_EMAILS_SHEET_GID: int = int(os.getenv(
        "VENDOR_COVERAGE_EMAILS_SHEET_GID", "1540106031",
    ))
    VENDOR_COVERAGE_EMAILS_SHEET_TAB: str = os.getenv(
        "VENDOR_COVERAGE_EMAILS_SHEET_TAB", "Vendor Directory",
    ).strip()
    VENDOR_COVERAGE_EMAILS_CACHE_TTL: int = max(30, int(os.getenv(
        "VENDOR_COVERAGE_EMAILS_CACHE_TTL", "300",
    )))
    VENDOR_COVERAGE_SYNC_INTERVAL_SECONDS: int = int(os.getenv(
        "VENDOR_COVERAGE_SYNC_INTERVAL_SECONDS", str(FRESHDESK_SYNC_INTERVAL),
    ))
    CS_AI_CACHE_HOURS: int = int(os.getenv("CS_AI_CACHE_HOURS", "48"))                 # 48h

    # Zoho Mail (also feeds Product Errors -> Inventory Update)
    ZOHO_CLIENT_ID: str = os.getenv("ZOHO_CLIENT_ID", "")
    ZOHO_CLIENT_SECRET: str = os.getenv("ZOHO_CLIENT_SECRET", "")
    ZOHO_ACCOUNT_ID: str = os.getenv("ZOHO_ACCOUNT_ID") or os.getenv("ZOHO_MAIL_ACCOUNT_ID", "")
    ZOHO_REFRESH_TOKEN: str = os.getenv("ZOHO_REFRESH_TOKEN") or os.getenv("ZOHO_MAIL_REFRESH_TOKEN", "")
    ZOHO_ACCESS_TOKEN: str = os.getenv("ZOHO_ACCESS_TOKEN") or os.getenv("ZOHO_MAIL_ACCESS_TOKEN", "")
    ZOHO_REGION: str = os.getenv("ZOHO_REGION", "com")
    ZOHO_SOID: str = os.getenv("ZOHO_SOID") or os.getenv("ZOHO_ORG_ID") or os.getenv("ZOHO_ZSOID", "")
    ZOHO_SCOPE: str = os.getenv("ZOHO_SCOPE", "ZohoMail.messages.READ")

    # ── Freshdesk data retention ──────────────────────────────
    # Tickets older than this are purged from app.db on each sync.
    # Default 90 days — keeps DB lean while covering the 30d analytics window.
    FRESHDESK_RETENTION_DAYS: int = int(os.getenv("FRESHDESK_RETENTION_DAYS", "90"))

    # ── CS Audit: SLA targets ──────────────────────────────────
    # These define what "on time" means for the SLA compliance % KPI.
    CS_SLA_FIRST_RESPONSE_SECS: int = int(os.getenv("CS_SLA_FIRST_RESPONSE_SECS", "14400"))   # 4h
    CS_SLA_RESOLUTION_SECS: int     = int(os.getenv("CS_SLA_RESOLUTION_SECS", "86400"))       # 24h
    CS_SLA_REFUND_SECS: int         = int(os.getenv("CS_SLA_REFUND_SECS", "172800"))           # 48h

    # ── CS Audit: Shopify refund sync interval ─────────────────
    CS_REFUND_SYNC_INTERVAL: int = int(os.getenv("CS_REFUND_SYNC_INTERVAL", "14400"))  # 4h
    CS_AUDIT_AI_CACHE_HOURS: int = int(os.getenv("CS_AUDIT_AI_CACHE_HOURS", "24"))    # Cache AI report 24h

    # ── AI token cost monitoring ──────────────────────────────
    # Prices per 1M tokens (USD). Update when model pricing changes.
    # claude-haiku-4-5: $0.80 input / $4.00 output per 1M tokens
    # claude-opus-4-7:  $15.00 input / $75.00 output per 1M tokens
    AI_COST_INPUT_PER_1M: float  = float(os.getenv("AI_COST_INPUT_PER_1M",  "0.80"))
    AI_COST_OUTPUT_PER_1M: float = float(os.getenv("AI_COST_OUTPUT_PER_1M", "4.00"))

    # ── Redo Returns API ───────────────────────────────────────────────────
    # Support both current and legacy/local env names.
    REDO_API: str      = os.getenv("REDO_API") or os.getenv("REDO_API_TOKEN", "")
    # Support both "REDO_STORE_ID" and "EDO_STORE_ID" (env typo fallback).
    REDO_STORE_ID: str = os.getenv("REDO_STORE_ID") or os.getenv("EDO_STORE_ID", "")
    REDO_BASE_URL: str = os.getenv("REDO_BASE_URL", "https://api.getredo.com/v2.2")

    # Completion reporting uses business calendar days, independent of browser timezone.
    SOP_COMPLETION_TIMEZONE: str = os.getenv("SOP_COMPLETION_TIMEZONE", "America/New_York")
    SOP_COMPLETION_MAX_SOURCE_AGE_HOURS: int = int(os.getenv("SOP_COMPLETION_MAX_SOURCE_AGE_HOURS", "24"))
    SOP_COMPLIANCE_CRITICAL_MISSED_DAYS: int = int(os.getenv("SOP_COMPLIANCE_CRITICAL_MISSED_DAYS", "2"))
    SOP_COMPLIANCE_GOOD_LABEL: str = os.getenv("SOP_COMPLIANCE_GOOD_LABEL", "Good")
    SOP_COMPLIANCE_MISSING_LABEL: str = os.getenv("SOP_COMPLIANCE_MISSING_LABEL", "Missing")
    SOP_COMPLIANCE_CRITICAL_LABEL: str = os.getenv("SOP_COMPLIANCE_CRITICAL_LABEL", "Critical")

    # ── Productivity Google Sheet ──────────────────────────────────────────
    PRODUCTIVITY_SHEET_URL: str = os.getenv(
        "PRODUCTIVITY_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/113DfcWa-pcvYqMdp7fQaw5yV6eOCo6iF_KlfU0fd00w/edit?gid=1278965118#gid=1278965118"
    )
    PRODUCTIVITY_SHEET_ID: str = os.getenv(
        "PRODUCTIVITY_SHEET_ID",
        "113DfcWa-pcvYqMdp7fQaw5yV6eOCo6iF_KlfU0fd00w"
    )

    # ── Missed Calls (weekly Ooma call review sheet) ───────────
    # Set these env vars to point the dashboard at a different workbook or tab —
    # no code change and no redeploy.
    MISSED_CALLS_SHEET_ID: str = os.getenv(
        "MISSED_CALLS_SHEET_ID",
        "1Ned4TZTlVcJiwUIUS5zfwx2jeWkRiYqsorgNuYXBFGA",
    )
    MISSED_CALLS_SHEET_GID: str = os.getenv("MISSED_CALLS_SHEET_GID", "0")
    # How long a fetched copy is served before the sheet is read again. The
    # source is refreshed weekly, so this only bounds how stale a live view can
    # be after a fresh export is pasted in; "Refresh" bypasses it entirely.
    MISSED_CALLS_CACHE_TTL: int = int(os.getenv("MISSED_CALLS_CACHE_TTL", "300"))
    # How often the server re-reads the sheet on its own, with nobody watching.
    # This is a keep-warm cadence, not the freshness guarantee: opening the page
    # already re-reads anything older than MISSED_CALLS_CACHE_TTL. Set to 0 to
    # turn the background refresh off entirely.
    MISSED_CALLS_REFRESH_HOURS: float = float(os.getenv("MISSED_CALLS_REFRESH_HOURS", "12"))

    # ── Style stock / Products-linkability index ───────────
    # How often the styles index behind the W List "Stock" column is rebuilt.
    # It is a read-only projection of three tables that other syncs rewrite, so
    # this is how quickly a style REMOVED from the Products dashboard stops
    # being offered as a link, and how quickly a new one starts.
    #
    # Daily by default, matching the cadence of the syncs that feed it. Lower it
    # if the dashboard is edited through the day and links should follow sooner;
    # the build is a couple of hundred milliseconds, so a shorter interval is
    # cheap. 0 turns the background rebuild off, leaving the 30-minute
    # staleness backstop in `style_stock.MAX_AGE_SECONDS` to rebuild on read.
    STYLE_STOCK_REFRESH_HOURS: float = float(os.getenv("STYLE_STOCK_REFRESH_HOURS", "24"))

    # ── Faire customer details (enrichment sheet) ──────────────
    # One row per Faire wholesale account, keyed by the customer's own name, with
    # the business details and social links that Faire itself does not return:
    # storefront address and phone, public contact details, and the shop's
    # Instagram, Facebook and the rest. Produced by an enrichment run, so rows
    # carry a `result_status` saying how confident that run was.
    # Declared the way every other sheet in this file is: ONE full URL, gid and
    # all, so repointing the dashboard is a single env var and the value can be
    # pasted straight out of a browser. The id and gid are parsed back out of it
    # by the service, rather than being a second pair of vars that can disagree
    # with the URL.
    FAIRE_DETAILS_SHEET_URL: str = os.getenv(
        "FAIRE_DETAILS_SHEET_URL",
        "https://docs.google.com/spreadsheets/d/1POwzvTxAtx3I6n5HLRlaWqdk71ieHNP5qEqfww-wxT8/edit?gid=1116044514#gid=1116044514",
    )
    # The tab's own name, for the Connections card. Display only — the export
    # is addressed by gid, which is what survives a tab being renamed.
    FAIRE_DETAILS_SHEET_TAB: str = os.getenv("FAIRE_DETAILS_SHEET_TAB", "faire_customer_details")
    # How often the server re-reads the sheet on its own. The enrichment run is
    # occasional, so this is a keep-warm cadence rather than a freshness
    # guarantee — "Refresh" on the dashboard re-reads immediately. 0 turns the
    # background refresh off.
    FAIRE_DETAILS_REFRESH_HOURS: float = float(os.getenv("FAIRE_DETAILS_REFRESH_HOURS", "24"))

    # ── The other three customer directories (TDO, WDO, KOS) ──────────────
    # The same idea as FAIRE above, for the three own-brand stores: an
    # enrichment run per store, each into its own workbook, each holding the
    # public facts about a customer that our own record does not carry.
    #
    # THE FILE NAMES ARE NOT THE STORE. Read this before repointing any of
    # them. The workbook titled "WDO_Customer_Directory" holds TDO's customers:
    # its own `Store` column says TDO on all 817 rows, and all 817 names match
    # `customer_master` rows in store TDO and only 12 in WDO. The workbook with
    # no store column in it is the WDO one, on the same evidence — 791 of 791.
    # These vars are therefore named for the store whose customers the sheet
    # actually contains, which is the only thing the join can key on. Verified
    # against the live table on 16 Sep 2026; if a sheet is ever swapped out,
    # re-check the match rate before trusting its title.
    #
    # Each sheet spells its columns differently ("Public Emails" vs "Additional
    # Email" vs "Emails Found Online"). That is not handled here — see
    # `services/customer_directory.py`, which maps every sheet onto one set of
    # canonical names so the popup reads one shape.
    # Each is a COMMA-SEPARATED list of tab URLs, not a single one, and EVERY
    # tab of the workbook is listed — including the "no additional data" ones.
    #
    # WHY EVERY TAB, WHEN MOST OF THOSE ROWS ARE EMPTY
    # The first version listed only the findings tab of each workbook and left
    # the blank ones out, on the reasoning that storing 4,485 empty rows buys
    # nothing. That reasoning was right about the storage and wrong about the
    # sheet: it is not a fixed document, it is a worksheet somebody fills in
    # daily. A customer the run drew a blank on last week gets their row filled
    # in this week — and whether that row is MOVED to the findings tab or
    # simply completed where it sits is the scraper's habit, not a contract we
    # can rely on. Keying on the tab meant a customer could be enriched and
    # stay invisible forever, silently, with nobody able to tell the difference
    # between "nothing found" and "we stopped looking at that tab".
    #
    # So every tab is read, and WHAT IS IN THE ROW decides — a row with no
    # findings is dropped at sync time (see `sync_store`), wherever it lives.
    # The cache holds exactly the same thing either way; the difference is that
    # this version keeps holding it after the sheet changes shape.
    #
    # It costs one extra CSV fetch per store per sync — about 4,500 rows, once
    # a day, discarded in memory. That is the cheapest insurance in this file.
    TDO_DIRECTORY_SHEET_URLS: str = os.getenv(
        "TDO_DIRECTORY_SHEET_URLS",
        "https://docs.google.com/spreadsheets/d/1iWxH5NTyVOIOilXurfpw3SR-cP2sbZaviOo_I9G3B7A/edit?gid=433543867#gid=433543867,"
        "https://docs.google.com/spreadsheets/d/1iWxH5NTyVOIOilXurfpw3SR-cP2sbZaviOo_I9G3B7A/edit?gid=1728288221#gid=1728288221",
    )
    WDO_DIRECTORY_SHEET_URLS: str = os.getenv(
        "WDO_DIRECTORY_SHEET_URLS",
        "https://docs.google.com/spreadsheets/d/1hGbCRWV6Zba3FqpRu84c-K4SZM607XSGusU2XFswMeg/edit?gid=2095944119#gid=2095944119,"
        "https://docs.google.com/spreadsheets/d/1hGbCRWV6Zba3FqpRu84c-K4SZM607XSGusU2XFswMeg/edit?gid=1566830750#gid=1566830750",
    )
    # IA is the largest store (3,942 customers) and the last to get a
    # directory. Its workbook already writes the CANONICAL column names —
    # `input_customer_name`, `website_url`, `public_emails` — so unlike TDO,
    # WDO and KOS it needs no renaming at all. Both tabs listed for the same
    # reason as the others: the second one is the run's "nothing found" list
    # today, and three of its rows have already been filled in, which is
    # exactly the drift that keying on a tab would have hidden.
    IA_DIRECTORY_SHEET_URLS: str = os.getenv(
        "IA_DIRECTORY_SHEET_URLS",
        "https://docs.google.com/spreadsheets/d/1EgUW8k27oIbzJi1yBbyuQt18EKRTDAMy7gtm6Fpj30g/edit?gid=656867871#gid=656867871,"
        "https://docs.google.com/spreadsheets/d/1EgUW8k27oIbzJi1yBbyuQt18EKRTDAMy7gtm6Fpj30g/edit?gid=1376544199#gid=1376544199",
    )
    KOS_DIRECTORY_SHEET_URLS: str = os.getenv(
        "KOS_DIRECTORY_SHEET_URLS",
        "https://docs.google.com/spreadsheets/d/1ljKnyBO7R3amgvuyZr3ACoa_3JEygzTCkQPRyBNyzZg/edit?gid=806914714#gid=806914714,"
        "https://docs.google.com/spreadsheets/d/1ljKnyBO7R3amgvuyZr3ACoa_3JEygzTCkQPRyBNyzZg/edit?gid=1461779200#gid=1461779200",
    )

    # How often the server re-reads the directory workbooks on its own.
    #
    # Its own setting rather than borrowing FAIRE_DETAILS_REFRESH_HOURS, which
    # is what it did at first: these sheets are worked on DAILY by hand, while
    # the Faire enrichment run is occasional, and tying the two together meant
    # changing one cadence silently changed the other.
    #
    # 12h, not 24h: the sheet is edited during a working day, and a 24-hour
    # cycle lands the read at whatever time the server last restarted — which
    # could be minutes before the day's work begins. Twice a day costs four
    # more CSV fetches and guarantees the dashboard is never more than half a
    # day behind. 0 turns the background refresh off; "Sync Now" always works.
    DIRECTORY_REFRESH_HOURS: float = float(os.getenv("DIRECTORY_REFRESH_HOURS", "12"))


    # ── Product Sync (Grokbot weekly sweep: "Grok Dashboard Sync" workbook) ──
    # Read-only. Grokbot writes the Action Queue / Run Log tabs; Products →
    # Product Sync renders the health board from them.
    PRODUCT_SYNC_SHEET_ID: str = os.getenv(
        "PRODUCT_SYNC_SHEET_ID",
        "1j9RFergOSSFsIP7siislyZNdCp6QAubboZvCt6ThJiA",
    )

    # ── Chargeback Risk (CS prevention queue sheet) ────────────
    # The Chargeback Risk Auditor workbook: one row per at-risk case, produced
    # by the audit run rather than typed by hand. Same env-var contract as the
    # Missed Calls block above — repoint the dashboard without a code change.
    CHARGEBACK_RISK_SHEET_ID: str = os.getenv(
        "CHARGEBACK_RISK_SHEET_ID",
        "1VovO8yO5k81CUmqiqY97w7anrST_SnZnLIJCCbznn18",
    )
    CHARGEBACK_RISK_SHEET_GID: str = os.getenv("CHARGEBACK_RISK_SHEET_GID", "1243810343")
    CHARGEBACK_RISK_CACHE_TTL: int = int(os.getenv("CHARGEBACK_RISK_CACHE_TTL", "300"))
    # Keep-warm cadence only; the TTL above is what bounds staleness. 0 disables.
    CHARGEBACK_RISK_REFRESH_HOURS: float = float(
        os.getenv("CHARGEBACK_RISK_REFRESH_HOURS", "6")
    )
    # Which Shopify store the order actions in the case drawer act on. The
    # audit sheet only covers the TDO storefront today; naming it here means a
    # second storefront is a config change, not a code change.
    CHARGEBACK_RISK_STORE: str = os.getenv("CHARGEBACK_RISK_STORE", "TDO")


settings = Settings()


###
