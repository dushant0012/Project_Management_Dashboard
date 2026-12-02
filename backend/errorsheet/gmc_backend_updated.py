"""
GMC Product Error Extractor — Backend Module
=============================================
Extracts all product issues/errors from Google Merchant Center
and returns structured data for frontend display.

Supports TWO authentication methods:
  1. OAuth2 with token.json  (recommended — what you have)
  2. Service Account JSON key

Token auto-regeneration:
  If your token.json is expired/revoked and can't be refreshed,
  the script automatically launches a new OAuth2 consent flow
  using your client_secret.json to generate a fresh token.

Setup:
  pip install google-api-python-client google-auth google-auth-oauthlib openpyxl

Usage:
  # With token.json (OAuth2):
  export GMC_MERCHANT_ID=123456789
  python gmc_backend.py --token token.json --client-secret client_secret.json

  # With service account:
  export GMC_MERCHANT_ID=123456789
  python gmc_backend.py --service-account service_account.json
"""

import argparse
import json
import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google.oauth2 import service_account
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

SCOPES = ["https://www.googleapis.com/auth/content"]

STORE_DOMAINS = {
    "tdo": ("thedressoutlet.com", "www.thedressoutlet.com", "thedressoutlet.myshopify.com"),
}

DEFAULT_PRODUCTS_DB = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data.db"))
DEFAULT_APP_DB = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app.db"))
DEFAULT_GMC_COUNTRIES = ("US", "CA", "GB", "AU", "AE", "KW", "MX", "SA")


class GMCErrorExtractor:
    """Connects to Google Merchant Center and extracts product errors."""

    def __init__(self, merchant_id: str):
        self.merchant_id = merchant_id
        self.service = None

    # ── Authentication ──────────────────────────────────────────

    def authenticate_with_token(self, token_path: str, client_secret_path: str = None):
        """
        Authenticate using OAuth2 token.json file.

        Flow:
          1. Load token.json → if valid, use it.
          2. If access token expired but refresh_token exists → refresh it.
          3. If refresh also fails (revoked/expired) → re-run full OAuth2
             consent flow using client_secret.json to get a brand-new token.
          4. Save the new/refreshed token back to token.json.

        Args:
            token_path:          Path to token.json
            client_secret_path:  Path to client_secret.json / credentials.json
                                 (required for token regeneration)
        """
        creds = None

        # ── Step 1: Try loading existing token ──────────────────
        if os.path.exists(token_path):
            try:
                # PowerShell can save JSON as UTF-16. Reading bytes lets json
                # detect the encoding instead of treating valid credentials as
                # corrupt and falling through to an unnecessary OAuth flow.
                with open(token_path, "rb") as token_file:
                    token_info = json.load(token_file)
                creds = Credentials.from_authorized_user_info(token_info, SCOPES)
                print(f"📄 Loaded existing token from {token_path}")
            except Exception as e:
                print(f"⚠️  Could not parse {token_path}: {e}")
                creds = None

        # ── Step 2: Refresh if expired ──────────────────────────
        if creds and creds.expired and creds.refresh_token:
            try:
                print("🔄 Token expired, attempting refresh...")
                creds.refresh(Request())
                # Save refreshed token
                with open(token_path, "w", encoding="utf-8") as f:
                    f.write(creds.to_json())
                print("✅ Token refreshed and saved")
            except Exception as e:
                print(f"⚠️  Refresh failed: {e}")
                creds = None  # Fall through to full re-auth

        # ── Step 3: Full re-auth if token is still invalid ──────
        if not creds or not creds.valid:
            if not client_secret_path:
                # Try common filenames in the same directory
                token_dir = os.path.dirname(os.path.abspath(token_path))
                for candidate in ["client_secret.json", "credentials.json", "client_secrets.json"]:
                    candidate_path = os.path.join(token_dir, candidate)
                    if os.path.exists(candidate_path):
                        client_secret_path = candidate_path
                        print(f"🔍 Found client secret: {candidate_path}")
                        break

            if not client_secret_path or not os.path.exists(client_secret_path):
                raise RuntimeError(
                    "❌ Token is invalid and no client_secret.json found for regeneration.\n"
                    "   Provide --client-secret path/to/client_secret.json so we can\n"
                    "   launch the OAuth2 consent flow and generate a new token."
                )

            print("🔑 Launching OAuth2 consent flow to generate a new token...")
            print("   A browser window will open. Log in and grant access.\n")

            flow = InstalledAppFlow.from_client_secrets_file(
                client_secret_path, SCOPES
            )
            # Try launching a local server; fall back to console if headless
            try:
                creds = flow.run_local_server(port=0)
            except Exception:
                creds = flow.run_console()

            # Save the brand-new token
            with open(token_path, "w", encoding="utf-8") as f:
                f.write(creds.to_json())
            print(f"✅ New token generated and saved to {token_path}")

        self.service = build("content", "v2.1", credentials=creds)
        print(f"🔑 Authenticated via OAuth2 token")
        return self

    def authenticate_with_service_account(self, key_path: str):
        """Authenticate using a service account JSON key file."""
        if not os.path.exists(key_path):
            raise FileNotFoundError(f"Service account key not found: {key_path}")

        credentials = service_account.Credentials.from_service_account_file(
            key_path, scopes=SCOPES
        )
        self.service = build("content", "v2.1", credentials=credentials)
        print(f"🔑 Authenticated via service account")
        return self

    # ── Data Fetching ───────────────────────────────────────────

    def _save_fetch_batch(self, rows: list, batch_number: int, batch_dir: str) -> str:
        os.makedirs(batch_dir, exist_ok=True)
        path = os.path.join(batch_dir, f"batch_{batch_number:04d}.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "merchantId": self.merchant_id,
                    "batch": batch_number,
                    "count": len(rows),
                    "products": rows,
                },
                f,
                indent=2,
            )
        return path

    def fetch_product_statuses(self, batch_size: int = 0, batch_dir: str | None = None) -> list:
        """Fetch ALL product statuses from GMC (handles pagination)."""
        if not self.service:
            raise RuntimeError("Call an authenticate method first")

        all_statuses = []
        pending_batch = []
        batch_number = 0
        page = 0
        started_at = time.perf_counter()
        request = self.service.productstatuses().list(
            merchantId=self.merchant_id, maxResults=250
        )

        while request is not None:
            page += 1
            page_started_at = time.perf_counter()
            for attempt in range(1, 5):
                try:
                    response = request.execute()
                    break
                except HttpError as e:
                    status = getattr(e.resp, "status", 0)
                    if status < 500 or attempt == 4:
                        raise
                    wait = attempt * 5
                    print(f"   ⚠️  GMC API {status} on page {page}; retrying in {wait}s...")
                    time.sleep(wait)
            resources = response.get("resources", [])
            all_statuses.extend(resources)
            pending_batch.extend(resources)
            if batch_size and batch_dir:
                while len(pending_batch) >= batch_size:
                    batch_number += 1
                    batch_rows = pending_batch[:batch_size]
                    pending_batch = pending_batch[batch_size:]
                    path = self._save_fetch_batch(batch_rows, batch_number, batch_dir)
                    print(f"   Saved batch {batch_number}: {len(batch_rows)} products -> {path}")
            page_seconds = max(time.perf_counter() - page_started_at, 0.001)
            total_seconds = max(time.perf_counter() - started_at, 0.001)
            page_rate = len(resources) / page_seconds
            avg_rate = len(all_statuses) / total_seconds
            print(f"   Rate: page {page_rate:.1f}/sec, avg {avg_rate:.1f}/sec")
            print(f"   📦 Page {page}: fetched {len(resources)} products (total: {len(all_statuses)})")
            request = self.service.productstatuses().list_next(request, response)

        if batch_size and batch_dir and pending_batch:
            batch_number += 1
            path = self._save_fetch_batch(pending_batch, batch_number, batch_dir)
            print(f"   Saved batch {batch_number}: {len(pending_batch)} products -> {path}")

        return all_statuses

    def fetch_product_statuses_by_ids(
        self,
        product_ids: list[str],
        batch_size: int = 0,
        batch_dir: str | None = None,
    ) -> list:
        """Fetch specific GMC product status IDs instead of listing the whole account."""
        if not self.service:
            raise RuntimeError("Call an authenticate method first")

        statuses = []
        batch_number = 0
        started_at = time.perf_counter()
        total = len(product_ids)
        request_size = batch_size or 400

        for start in range(0, total, request_size):
            chunk = product_ids[start:start + request_size]
            chunk_started_at = time.perf_counter()
            entries = [
                {
                    "batchId": start + offset,
                    "merchantId": self.merchant_id,
                    "method": "get",
                    "productId": product_id,
                }
                for offset, product_id in enumerate(chunk, start=1)
            ]
            for attempt in range(1, 5):
                try:
                    response = self.service.productstatuses().custombatch(
                        body={"entries": entries}
                    ).execute()
                    break
                except HttpError as e:
                    status = getattr(e.resp, "status", 0)
                    if status < 500 or attempt == 4:
                        raise
                    wait = attempt * 5
                    print(f"   GMC API {status} for targeted batch; retrying in {wait}s...")
                    time.sleep(wait)

            found_rows = []
            for entry in response.get("entries", []):
                status = entry.get("productStatus")
                if status:
                    found_rows.append(status)

            statuses.extend(found_rows)
            if batch_dir:
                batch_number += 1
                path = self._save_fetch_batch(found_rows, batch_number, batch_dir)
                print(f"   Saved batch {batch_number}: {len(found_rows)} statuses -> {path}")

            done = start + len(chunk)
            missing = len(chunk) - len(found_rows)
            chunk_seconds = max(time.perf_counter() - chunk_started_at, 0.001)
            total_seconds = max(time.perf_counter() - started_at, 0.001)
            chunk_rate = len(chunk) / chunk_seconds
            avg_rate = done / total_seconds
            print(
                f"   Targets {start + 1}-{done}/{total}: "
                f"found {len(found_rows)}, missing {missing} "
                f"(request {chunk_rate:.1f}/sec, avg {avg_rate:.1f}/sec, statuses: {len(statuses)})"
            )

        return statuses

    @staticmethod
    def _link_matches_domains(link: str, domains: tuple[str, ...]) -> bool:
        """Return True when a GMC product link belongs to one of the domains."""
        if not link:
            return False
        host = (urlparse(link).netloc or link).lower().split("@")[-1].split(":")[0]
        host = host.removeprefix("www.")
        for domain in domains:
            normalized = domain.lower().removeprefix("www.")
            if host == normalized or host.endswith(f".{normalized}"):
                return True
        return False

    def filter_statuses_by_domain(self, statuses: list, domains: tuple[str, ...]) -> list:
        """Keep only GMC product statuses whose product link matches the given domains."""
        if not domains:
            return statuses
        return [
            status
            for status in statuses
            if self._link_matches_domains(status.get("link", ""), domains)
        ]

    @staticmethod
    def _normalize_style(value: str) -> str:
        return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())

    @staticmethod
    def _normalize_link(value: str) -> str:
        if not value:
            return ""
        parsed = urlparse(value)
        host = parsed.netloc.lower().removeprefix("www.")
        path = parsed.path.rstrip("/").lower()
        return f"{host}{path}" if host else path

    @classmethod
    def _status_matches_vendor(cls, status: dict, styles: set[str], links: set[str]) -> bool:
        link = status.get("link", "")
        normalized_link = cls._normalize_link(link)
        if normalized_link and normalized_link in links:
            return True

        product_id = str(status.get("productId", "") or "")
        offer_id = str(status.get("offerId", "") or product_id.rsplit(":", 1)[-1])
        haystack = " ".join([product_id, offer_id, urlparse(link).path])
        tokens = {
            cls._normalize_style(token)
            for token in re.split(r"[^A-Za-z0-9]+", haystack)
            if token
        }
        return any(style in tokens for style in styles)

    def filter_statuses_by_vendor(
        self,
        statuses: list,
        styles: set[str],
        links: set[str],
    ) -> list:
        """Keep GMC statuses matching local vendor styles or product links."""
        if not styles and not links:
            return []
        return [
            status
            for status in statuses
            if self._status_matches_vendor(status, styles, links)
        ]

    # ── Error Extraction ────────────────────────────────────────

    def extract_errors(self, statuses: list) -> dict:
        """
        Parse product statuses into a structured error report.

        Returns dict with:
          - summary: totals, severity counts
          - errorTypes: grouped by issue code
          - products: each product with its issues list
        """
        products_with_issues = []
        severity_counts = {"error": 0, "warning": 0, "info": 0}
        total_products = len(statuses)
        error_type_summary = {}

        for status in statuses:
            product_id = status.get("productId", "unknown")
            title = status.get("title", "Untitled")
            link = status.get("link", "")
            issues = status.get("itemLevelIssues", [])

            if not issues:
                continue

            product_issues = []
            for issue in issues:
                severity = (issue.get("severity") or "info").lower()
                code = issue.get("code", "unknown")
                description = issue.get("description", "")
                detail = issue.get("detail", "")
                documentation = issue.get("documentation", "")
                servability = issue.get("servability", "")
                destination = issue.get("destination", "")
                resolution = issue.get("resolution", "")

                severity_counts[severity] = severity_counts.get(severity, 0) + 1

                if code not in error_type_summary:
                    error_type_summary[code] = {
                        "code": code,
                        "description": description,
                        "severity": severity,
                        "count": 0,
                        "documentation": documentation,
                    }
                error_type_summary[code]["count"] += 1

                product_issues.append({
                    "code": code,
                    "severity": severity,
                    "description": description,
                    "detail": detail,
                    "documentation": documentation,
                    "servability": servability,
                    "destination": destination,
                    "resolution": resolution,
                })

            severity_order = {"error": 0, "warning": 1, "info": 2}
            product_issues.sort(key=lambda x: severity_order.get(x["severity"], 3))

            products_with_issues.append({
                "productId": product_id,
                "title": title,
                "link": link,
                "issueCount": len(product_issues),
                "issues": product_issues,
            })

        products_with_issues.sort(key=lambda x: x["issueCount"], reverse=True)
        sorted_error_types = sorted(
            error_type_summary.values(), key=lambda x: x["count"], reverse=True
        )

        return {
            "extractedAt": datetime.now(timezone.utc).isoformat(),
            "merchantId": self.merchant_id,
            "summary": {
                "totalProducts": total_products,
                "productsWithIssues": len(products_with_issues),
                "productsClean": total_products - len(products_with_issues),
                "severityCounts": severity_counts,
                "totalIssues": sum(severity_counts.values()),
            },
            "errorTypes": sorted_error_types,
            "products": products_with_issues,
        }

    # ── Full Pipeline ───────────────────────────────────────────

    def run(
        self,
        token_path: str = None,
        service_account_path: str = None,
        client_secret_path: str = None,
        domains: tuple[str, ...] = (),
        store: str | None = None,
        vendor: str | None = None,
        vendor_styles: set[str] | None = None,
        vendor_links: set[str] | None = None,
        batch_size: int = 0,
        batch_dir: str | None = None,
        target_product_ids: list[str] | None = None,
    ) -> dict:
        """Full pipeline: authenticate → fetch → extract."""
        if token_path:
            self.authenticate_with_token(token_path, client_secret_path)
        elif service_account_path:
            self.authenticate_with_service_account(service_account_path)
        else:
            raise ValueError("Provide either token_path or service_account_path")

        if target_product_ids is not None:
            print(
                f"\n📡 Fetching {len(target_product_ids)} targeted product statuses "
                f"for merchant {self.merchant_id}..."
            )
            statuses = self.fetch_product_statuses_by_ids(
                target_product_ids,
                batch_size=batch_size,
                batch_dir=batch_dir,
            )
        else:
            print(f"\n📡 Fetching product statuses for merchant {self.merchant_id}...")
            statuses = self.fetch_product_statuses(batch_size=batch_size, batch_dir=batch_dir)
        print(f"   Found {len(statuses)} total products\n")

        if domains:
            before = len(statuses)
            statuses = self.filter_statuses_by_domain(statuses, domains)
            label = store.upper() if store else ", ".join(domains)
            print(f"   Filtered to {len(statuses)} {label} products by link domain (from {before})\n")

        if vendor and target_product_ids is None:
            before = len(statuses)
            statuses = self.filter_statuses_by_vendor(
                statuses,
                vendor_styles or set(),
                vendor_links or set(),
            )
            print(f"   Filtered to {len(statuses)} {vendor} vendor products (from {before})\n")

        report = self.extract_errors(statuses)
        if domains:
            report["filter"] = {"store": store, "domains": list(domains)}
        if vendor:
            report["filter"] = {
                **report.get("filter", {}),
                "vendor": vendor,
                "vendorStyles": len(vendor_styles or set()),
                "vendorLinks": len(vendor_links or set()),
            }
        if batch_dir:
            report["rawBatchDir"] = batch_dir
        return report


# ─── Excel Export ──────────────────────────────────────────────

def save_to_excel(report: dict, path: str = "gmc_product_errors.xlsx"):
    """Save full report to a styled Excel workbook."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter

    HEADER_FONT = Font(bold=True, color="FFFFFF", size=11)
    HEADER_FILL = PatternFill(start_color="2C3E50", end_color="2C3E50", fill_type="solid")
    ERROR_FILL = PatternFill(start_color="FADBD8", end_color="FADBD8", fill_type="solid")
    WARNING_FILL = PatternFill(start_color="FEF9E7", end_color="FEF9E7", fill_type="solid")
    INFO_FILL = PatternFill(start_color="D6EAF8", end_color="D6EAF8", fill_type="solid")
    THIN_BORDER = Border(
        left=Side(style="thin"), right=Side(style="thin"),
        top=Side(style="thin"), bottom=Side(style="thin"),
    )
    SEVERITY_FILLS = {"error": ERROR_FILL, "warning": WARNING_FILL, "info": INFO_FILL}

    def style_header(ws, cols):
        for c in range(1, cols + 1):
            cell = ws.cell(row=1, column=c)
            cell.font = HEADER_FONT
            cell.fill = HEADER_FILL
            cell.alignment = Alignment(horizontal="center", vertical="center")
            cell.border = THIN_BORDER

    def auto_width(ws):
        for col_cells in ws.columns:
            mx = max((len(str(c.value or "")) for c in col_cells), default=10)
            ws.column_dimensions[get_column_letter(col_cells[0].column)].width = min(mx + 4, 50)

    wb = Workbook()

    # Sheet 1: Summary
    ws = wb.active
    ws.title = "Summary"
    s = report["summary"]
    data = [
        ["GMC Product Error Report"], [],
        ["Extracted At", report["extractedAt"]],
        ["Merchant ID", report["merchantId"]], [],
        ["Metric", "Value"],
        ["Total Products", s["totalProducts"]],
        ["Products with Issues", s["productsWithIssues"]],
        ["Clean Products", s["productsClean"]],
        ["Total Issues", s["totalIssues"]], [],
        ["Severity", "Count"],
        ["🔴 Errors", s["severityCounts"].get("error", 0)],
        ["🟡 Warnings", s["severityCounts"].get("warning", 0)],
        ["🔵 Info", s["severityCounts"].get("info", 0)],
    ]
    for row in data:
        ws.append(row)
    ws.cell(row=1, column=1).font = Font(bold=True, size=16, color="2C3E50")
    ws.merge_cells("A1:B1")
    for r in [6, 12]:
        for c in [1, 2]:
            cell = ws.cell(row=r, column=c)
            cell.font = HEADER_FONT
            cell.fill = HEADER_FILL
            cell.border = THIN_BORDER
    ws.cell(row=13, column=1).fill = ERROR_FILL
    ws.cell(row=13, column=2).fill = ERROR_FILL
    ws.cell(row=14, column=1).fill = WARNING_FILL
    ws.cell(row=14, column=2).fill = WARNING_FILL
    ws.cell(row=15, column=1).fill = INFO_FILL
    ws.cell(row=15, column=2).fill = INFO_FILL
    auto_width(ws)

    # Sheet 2: Error Types
    ws2 = wb.create_sheet("Error Types")
    headers2 = ["Error Code", "Description", "Severity", "Affected Products", "Documentation"]
    ws2.append(headers2)
    style_header(ws2, len(headers2))
    for i, et in enumerate(report["errorTypes"], start=2):
        ws2.append([et["code"], et["description"], et["severity"].upper(), et["count"], et["documentation"]])
        fill = SEVERITY_FILLS.get(et["severity"])
        if fill:
            for c in range(1, len(headers2) + 1):
                ws2.cell(row=i, column=c).fill = fill
                ws2.cell(row=i, column=c).border = THIN_BORDER
    auto_width(ws2)

    # Sheet 3: Product Issues (flat)
    ws3 = wb.create_sheet("Product Issues")
    headers3 = [
        "Product ID", "Title", "Link", "# Issues",
        "Issue Code", "Severity", "Description", "Detail",
        "Servability", "Destination", "Resolution", "Documentation",
    ]
    ws3.append(headers3)
    style_header(ws3, len(headers3))
    row_num = 2
    for product in report["products"]:
        for issue in product["issues"]:
            ws3.append([
                product["productId"], product["title"], product["link"], product["issueCount"],
                issue["code"], issue["severity"].upper(), issue["description"], issue["detail"],
                issue["servability"], issue["destination"], issue["resolution"], issue["documentation"],
            ])
            fill = SEVERITY_FILLS.get(issue["severity"])
            if fill:
                for c in range(1, len(headers3) + 1):
                    ws3.cell(row=row_num, column=c).fill = fill
                    ws3.cell(row=row_num, column=c).border = THIN_BORDER
            row_num += 1
    auto_width(ws3)
    ws3.auto_filter.ref = ws3.dimensions

    wb.save(path)
    return path


def save_to_json(report: dict, path: str = "gmc_product_errors.json"):
    """Save report as JSON."""
    with open(path, "w") as f:
        json.dump(report, f, indent=2)
    return path


def load_vendor_filter(db_path: str, vendor: str) -> tuple[set[str], set[str]]:
    """Load local product styles/links for a vendor from backend/data.db."""
    if not vendor:
        return set(), set()
    if not os.path.exists(db_path):
        raise FileNotFoundError(f"Products DB not found: {db_path}")

    styles: set[str] = set()
    links: set[str] = set()
    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT style, tdo_store_link, wdo_store_link, kos_store_link, im_store_link
            FROM dashboard
            WHERE UPPER(TRIM(vendor)) = UPPER(TRIM(?))
              AND style IS NOT NULL
              AND TRIM(style) != ''
              AND TRIM(style) NOT LIKE '#%'
            """,
            (vendor,),
        ).fetchall()

    for row in rows:
        style = GMCErrorExtractor._normalize_style(row["style"])
        if style:
            styles.add(style)
        for key in ("tdo_store_link", "wdo_store_link", "kos_store_link", "im_store_link"):
            link = GMCErrorExtractor._normalize_link(row[key] or "")
            if link:
                links.add(link)
    return styles, links


def build_vendor_gmc_product_ids(
    products_db: str,
    app_db: str,
    vendor: str,
    countries: tuple[str, ...],
    store_name: str = "TDO",
) -> list[str]:
    """Build GMC product status IDs for local vendor variants."""
    styles, _links = load_vendor_filter(products_db, vendor)
    if not styles:
        return []
    if not os.path.exists(app_db):
        raise FileNotFoundError(f"App DB not found: {app_db}")

    with sqlite3.connect(app_db) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT product_id, variant_id, style_number
            FROM product_variants
            WHERE UPPER(TRIM(store_name)) = UPPER(TRIM(?))
              AND product_id IS NOT NULL
              AND TRIM(product_id) != ''
              AND variant_id IS NOT NULL
              AND TRIM(variant_id) != ''
            """,
            (store_name,),
        ).fetchall()

    ids: list[str] = []
    seen: set[str] = set()
    for row in rows:
        style = GMCErrorExtractor._normalize_style(row["style_number"])
        if style not in styles:
            continue
        product_id = str(row["product_id"]).strip()
        variant_id = str(row["variant_id"]).strip()
        for country in countries:
            country = country.strip().upper()
            if not country:
                continue
            gmc_id = f"online:en:{country}:shopify_{country}_{product_id}_{variant_id}"
            if gmc_id not in seen:
                seen.add(gmc_id)
                ids.append(gmc_id)
    return ids


# ─── CLI ───────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Extract GMC product errors")
    parser.add_argument("--token", default="token.json", help="Path to OAuth2 token.json")
    parser.add_argument("--client-secret", default=None,
                        help="Path to client_secret.json / credentials.json "
                             "(needed to regenerate token if it expires)")
    parser.add_argument("--service-account", default=None, help="Path to service account JSON key")
    parser.add_argument("--merchant-id", default=os.environ.get("GMC_MERCHANT_ID", ""), help="Merchant Center ID")
    parser.add_argument("--output", default="gmc_product_errors", help="Output filename (without extension)")
    parser.add_argument("--store", default="", choices=["", *STORE_DOMAINS.keys()], help="Store filter, e.g. tdo")
    parser.add_argument("--domain", action="append", default=[], help="Filter product links by domain. Can be repeated.")
    parser.add_argument("--vendor", default="", help='Local Products vendor filter, e.g. "The Dress Outlet"')
    parser.add_argument("--products-db", default=DEFAULT_PRODUCTS_DB, help="Path to local Products data.db")
    parser.add_argument("--app-db", default=DEFAULT_APP_DB, help="Path to local app.db with product_variants")
    parser.add_argument("--targeted-vendor", action="store_true", help="Fetch only local vendor variant GMC IDs instead of listing all GMC statuses")
    parser.add_argument("--countries", default=",".join(DEFAULT_GMC_COUNTRIES), help="Comma-separated GMC target countries for targeted vendor fetch")
    parser.add_argument("--batch-size", type=int, default=400, help="Save raw GMC fetch checkpoints every N products")
    parser.add_argument("--batch-dir", default="gmc_fetch_batches", help="Directory for raw GMC fetch batches")
    parser.add_argument("--no-batches", action="store_true", help="Disable raw fetch batch checkpoint files")
    args = parser.parse_args()

    merchant_id = args.merchant_id
    if not merchant_id:
        print("❌ Set your Merchant ID:")
        print("   export GMC_MERCHANT_ID=123456789")
        print("   or: python gmc_backend.py --merchant-id 123456789")
        exit(1)

    extractor = GMCErrorExtractor(merchant_id)
    store = args.store.lower() or None
    domains = tuple(args.domain or STORE_DOMAINS.get(store or "", ()))
    vendor = args.vendor.strip() or None
    vendor_styles: set[str] = set()
    vendor_links: set[str] = set()
    if vendor:
        vendor_styles, vendor_links = load_vendor_filter(args.products_db, vendor)
        print(
            f"Loaded vendor filter '{vendor}' from {args.products_db}: "
            f"{len(vendor_styles)} styles, {len(vendor_links)} links"
        )
    batch_size = 0 if args.no_batches else max(args.batch_size, 0)
    batch_dir = None
    if batch_size:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        batch_dir = os.path.abspath(os.path.join(args.batch_dir, stamp))
        print(f"Raw fetch batches: {batch_size} products each -> {batch_dir}")
    target_product_ids = None
    if args.targeted_vendor:
        if not vendor:
            raise RuntimeError("--targeted-vendor requires --vendor")
        countries = tuple(c.strip().upper() for c in args.countries.split(",") if c.strip())
        target_product_ids = build_vendor_gmc_product_ids(
            args.products_db,
            args.app_db,
            vendor,
            countries,
        )
        print(
            f"Built {len(target_product_ids)} targeted GMC IDs "
            f"for vendor '{vendor}' across countries: {', '.join(countries)}"
        )

    if args.service_account:
        report = extractor.run(
            service_account_path=args.service_account,
            domains=domains,
            store=store,
            vendor=vendor,
            vendor_styles=vendor_styles,
            vendor_links=vendor_links,
            batch_size=batch_size,
            batch_dir=batch_dir,
            target_product_ids=target_product_ids,
        )
    else:
        report = extractor.run(
            token_path=args.token,
            client_secret_path=args.client_secret,
            domains=domains,
            store=store,
            vendor=vendor,
            vendor_styles=vendor_styles,
            vendor_links=vendor_links,
            batch_size=batch_size,
            batch_dir=batch_dir,
            target_product_ids=target_product_ids,
        )

    # Save both formats
    output_base = args.output
    if args.output == "gmc_product_errors" and store:
        output_base = f"gmc_{store}_product_errors"
    if args.output == "gmc_product_errors" and vendor:
        output_base = "gmc_tdo_vendor_errors" if vendor.lower() == "the dress outlet" else f"gmc_{vendor.lower().replace(' ', '_')}_vendor_errors"
    json_path = save_to_json(report, f"{output_base}.json")
    xlsx_path = save_to_excel(report, f"{output_base}.xlsx")

    # Print summary
    s = report["summary"]
    print(f"{'='*50}")
    print(f"  GMC Product Error Report")
    print(f"{'='*50}")
    if report.get("filter"):
        f = report["filter"]
        print(f"  Filter:               {f.get('vendor') or f.get('store') or ', '.join(f.get('domains', []))}")
    print(f"  Total Products:       {s['totalProducts']}")
    print(f"  Products with Issues: {s['productsWithIssues']}")
    print(f"  Clean Products:       {s['productsClean']}")
    print(f"  ─────────────────────────────")
    print(f"  🔴 Errors:   {s['severityCounts'].get('error', 0)}")
    print(f"  🟡 Warnings: {s['severityCounts'].get('warning', 0)}")
    print(f"  🔵 Info:     {s['severityCounts'].get('info', 0)}")
    print(f"{'='*50}")
    print(f"\n✅ Saved: {json_path} & {xlsx_path}")


if __name__ == "__main__":
    main()
