"""All settings for the TDO SEO audit. Uses the backend's own .env, app.db, service_account.json and .venv."""
import os

ROOT = os.path.dirname(os.path.abspath(__file__))                 # backend/scripts/seo_audit
BACKEND = os.path.dirname(os.path.dirname(ROOT))                    # backend/
DATA = os.path.join(BACKEND, "seo_audit_data")                      # downloads (Shopify, sitemap, Merchant Center) + progress
OUTPUT = os.path.join(BACKEND, "seo_audit_output")                  # <run date>/<Tab>.csv  and latest/
LOGS = os.path.join(OUTPUT, "logs")
ENV_FILE = os.path.join(BACKEND, ".env")
APP_DB = os.path.join(BACKEND, "app.db")                            # Shopify store_credentials (tdo, wdo)
SERVICE_ACCOUNT = os.path.join(BACKEND, "service_account.json")

# Results go to the Google Sheet "TDO - SEO Master Dashboard" (a local CSV copy is kept in seo_audit_output/).
# "sheet" = write to the sheet as each step finishes; "csv" = local CSV only (no sheet writes).
OUTPUT_MODE = os.environ.get("SEO_AUDIT_OUTPUT", "sheet")
SHEET_ID = os.environ.get("SEO_AUDIT_SHEET_ID", "11IQDaE7-qq4cHweOLM2dv9K4TpNI3YpFkk9V84L0jII")
TEST_SHEET_ID = "1CpJpUOGusbLFlaGj2AqVHYU_dAoTE20XcVIMVqq86oQ"     # --test runs write here, never to the master sheet
SUMMARY_TAB = "Audit Summary"
# Audit tab -> EXISTING tab in the sheet to add rows to (never renamed/cleared; matched by column headers,
# URLs already in the tab are skipped). Audit tabs not listed here get their own tab (created if missing).
TAB_MAP = {"404 - Dead Products": "Thedressoutlet.com-404 Error"}

BASE = "https://www.thedressoutlet.com"
STORE = "tdo"                              # store_name in app.db store_credentials
WHOLESALE_STORE = "wdo"
SHOPIFY_API_VERSION = "2025-01"

GMC_ACCOUNT = "7415956"                    # The Dress Outlet in Merchant Center (read via Viktor)
GTIN_VENDORS = {"the dress outlet"}        # GTIN checked only for these vendors

# thresholds
TITLE_MIN, TITLE_MAX = 30, 60
DESC_MIN, DESC_MAX = 70, 160
THIN_WORDS = 50
SLOW_MS = 1500
OVERSIZED_BYTES = 1_000_000
MAX_CLICK_DEPTH = 3
NEAR_DUP_SIMILARITY = 0.85

# speed
WORKERS = int(os.environ.get("WORKERS", 6))   # site requests in parallel (Shopify throttles above ~6)
BATCH = 100
PAGESPEED_ENABLED = False      # page speed / Core Web Vitals switched OFF for now (needs PAGESPEED_API_KEY)
PAGESPEED_SAMPLE = 200

# spelling & grammar - switched OFF for now (set True to include it). provider: "groq" | "openai" | "viktor"
SPELL_ENABLED = False
SPELL_PROVIDER = os.environ.get("SPELL_PROVIDER", "groq")
SPELL_MODEL = {"openai": "gpt-4o-mini", "groq": "llama-3.1-8b-instant", "viktor": "gpt-4o-mini"}
SPELL_BATCH = 15


def env(key, default=""):
    if os.environ.get(key): return os.environ[key]
    try:
        for line in open(ENV_FILE, encoding="utf-8"):
            if line.startswith(key + "="): return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return default
