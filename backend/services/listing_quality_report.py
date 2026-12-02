"""
PDF report generator for Listing Quality Audit (Copy & Meta Description).
Generates a professional multi-page PDF report using fpdf2 + matplotlib.
"""
from __future__ import annotations
import io, json, re, textwrap
from collections import Counter
from datetime import datetime

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches

from fpdf import FPDF
from database import get_db

BRAND_BLUE   = "#1e3a5f"
ACCENT_ROSE  = "#e11d48"
ACCENT_AMBER = "#d97706"
ACCENT_VIOLET = "#7c3aed"
ACCENT_INDIGO = "#4f46e5"
LIGHT_BG     = "#f8fafc"


def _safe(text: str, maxlen: int = 0) -> str:
    """Sanitise text for fpdf2 Helvetica (latin-1 range only)."""
    text = (text or "")
    # Replace common unicode punctuation with ASCII equivalents
    text = text.replace("\u2014", "--").replace("\u2013", "-")
    text = text.replace("\u2018", "'").replace("\u2019", "'")
    text = text.replace("\u201c", '"').replace("\u201d", '"')
    text = text.replace("\u2026", "...").replace("\u00a0", " ")
    # Drop any remaining non-latin-1 characters
    text = text.encode("latin-1", errors="ignore").decode("latin-1")
    if maxlen:
        text = text[:maxlen]
    return text


# ── Chart helpers ────────────────────────────────────────────────────────────

def _issue_breakdown_chart(metrics: dict) -> bytes:
    """Horizontal bar chart of issue counts."""
    items = [
        ("Missing Meta Desc",   metrics.get("missing_meta_description_count", 0), ACCENT_ROSE),
        ("Meta Too Long",       metrics.get("meta_too_long_count", 0),            ACCENT_AMBER),
        ("Thin Description",    metrics.get("thin_description_count", 0),         ACCENT_VIOLET),
        ("Copy-Pasted Meta",    metrics.get("lazy_copy_paste_count", 0),          "#6b7280"),
    ]
    items = [(l, v, c) for l, v, c in items if v > 0]
    if not items:
        return b""

    labels  = [l for l, v, c in items]
    values  = [v for l, v, c in items]
    colors  = [c for l, v, c in items]

    fig, ax = plt.subplots(figsize=(6.5, max(1.8, len(items) * 0.55)))
    bars = ax.barh(labels, values, color=colors, height=0.55)
    max_v = max(values) if values else 1
    for b, v in zip(bars, values):
        ax.text(b.get_width() + max_v * 0.02, b.get_y() + b.get_height() / 2,
                f"{v:,}", va="center", fontsize=8.5, fontweight="bold", color="#333")
    ax.set_xlim(0, max_v * 1.3)
    ax.set_xlabel("Products", fontsize=8)
    for sp in ["top", "right", "left"]:
        ax.spines[sp].set_visible(False)
    ax.spines["bottom"].set_color("#ddd")
    ax.tick_params(labelsize=8)
    ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda x, _: f"{int(x):,}"))
    fig.tight_layout(pad=0.6)

    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=150, facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf.read()


def _vendor_issue_chart(vendor_counts: list[tuple[str, int]]) -> bytes:
    """Top vendors by flagged item count — horizontal bar."""
    top = vendor_counts[:10]
    if not top:
        return b""

    labels = [v[:22] for v, _ in top]
    values = [c for _, c in top]

    fig, ax = plt.subplots(figsize=(6.5, max(2, len(top) * 0.5)))
    ax.barh(range(len(labels)), values, color=ACCENT_INDIGO, height=0.55)
    for i, v in enumerate(values):
        ax.text(v + max(values) * 0.02, i, f"{v:,}", va="center", fontsize=8, color="#333")
    ax.set_yticks(range(len(labels)))
    ax.set_yticklabels(labels, fontsize=7.5)
    ax.set_xlim(0, max(values) * 1.3)
    ax.set_xlabel("Flagged Products", fontsize=8)
    for sp in ["top", "right", "left"]:
        ax.spines[sp].set_visible(False)
    ax.spines["bottom"].set_color("#ddd")
    ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda x, _: f"{int(x):,}"))
    fig.tight_layout(pad=0.6)

    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=150, facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf.read()


# ── PDF class ────────────────────────────────────────────────────────────────

class ListingQualityPDF(FPDF):

    def header(self):
        if self.page_no() > 1:
            self.set_font("Helvetica", "I", 6.5)
            self.set_text_color(160, 160, 160)
            self.cell(0, 4, "Listing Quality Audit Report -- Product Copy & Meta Descriptions", align="L")
            self.cell(0, 4, f"Page {self.page_no()}/{{nb}}", align="R", ln=1)
            self.set_draw_color(220, 220, 220)
            self.line(10, 11, 200, 11)
            self.ln(3)

    def footer(self):
        self.set_y(-11)
        self.set_font("Helvetica", "I", 6)
        self.set_text_color(180, 180, 180)
        self.cell(0, 4, f"Generated {datetime.now().strftime('%B %d, %Y at %I:%M %p')}  |  The Dress Outlet -- Product Management Dashboard", align="C")

    def section_title(self, title: str, color_hex: str = BRAND_BLUE):
        self.ln(3)
        r, g, b = int(color_hex[1:3], 16), int(color_hex[3:5], 16), int(color_hex[5:7], 16)
        self.set_font("Helvetica", "B", 11)
        self.set_text_color(r, g, b)
        self.cell(0, 7, title, ln=1)
        self.set_draw_color(r, g, b)
        self.set_line_width(0.4)
        self.line(10, self.get_y(), 200, self.get_y())
        self.set_line_width(0.2)
        self.ln(3)

    def kpi_box(self, x: float, y: float, w: float, h: float,
                label: str, value: str, sub: str,
                fill_hex: str = "#f1f5f9", accent_hex: str = ACCENT_INDIGO):
        r_f, g_f, b_f = int(fill_hex[1:3], 16), int(fill_hex[3:5], 16), int(fill_hex[5:7], 16)
        r_a, g_a, b_a = int(accent_hex[1:3], 16), int(accent_hex[3:5], 16), int(accent_hex[5:7], 16)

        self.set_fill_color(r_f, g_f, b_f)
        self.set_draw_color(r_a, g_a, b_a)
        self.set_line_width(0.6)
        self.rect(x, y, w, h, "DF")
        # Top accent bar
        self.set_fill_color(r_a, g_a, b_a)
        self.rect(x, y, w, 1.5, "F")

        self.set_xy(x + 2, y + 3)
        self.set_font("Helvetica", "", 6)
        self.set_text_color(100, 100, 100)
        self.cell(w - 4, 4, label.upper(), ln=1)

        self.set_xy(x + 2, y + 7)
        self.set_font("Helvetica", "B", 14)
        self.set_text_color(r_a, g_a, b_a)
        self.cell(w - 4, 8, value, ln=1)

        self.set_xy(x + 2, y + 15)
        self.set_font("Helvetica", "", 5.5)
        self.set_text_color(130, 130, 130)
        self.cell(w - 4, 3, sub, ln=1)

        self.set_line_width(0.2)


# ── Main generator ───────────────────────────────────────────────────────────

def generate_listing_quality_pdf() -> bytes:
    """Generate and return the listing quality PDF as bytes."""
    strip_html = re.compile(r'<[^>]+>')

    # ── Load data from DB ──────────────────────────────────────────────────
    with get_db() as conn:
        row = conn.execute(
            """SELECT flagged_items, impact_metrics, summary_json, completed_at
               FROM listing_audit_results
               WHERE audit_type = 'listing_quality' AND status = 'completed'
               ORDER BY completed_at DESC LIMIT 1"""
        ).fetchone()

    if not row:
        # Return minimal PDF with error
        pdf = ListingQualityPDF()
        pdf.add_page()
        pdf.set_font("Helvetica", "B", 14)
        pdf.cell(0, 10, "No listing quality audit data available.", ln=1)
        return bytes(pdf.output())

    flagged_all  = json.loads(row["flagged_items"]) if row["flagged_items"] else []
    metrics      = json.loads(row["impact_metrics"]) if row["impact_metrics"] else {}
    ai_summary   = json.loads(row["summary_json"]) if row["summary_json"] else {}
    completed_at = row["completed_at"] or ""

    # Build copy/meta flagged list
    def get_copy_issues(f):
        issues = f.get("issues") or []
        ci = [i for i in issues if "description" in i.lower() or "meta" in i.lower() or "duplicate" in i.lower()]
        if f.get("issue") == "no_description" and not ci:
            ci = ["Product description is missing"]
        return ci

    copy_flagged = []
    for f in flagged_all:
        ci = get_copy_issues(f)
        if ci:
            copy_flagged.append({**f, "copyIssues": ci})

    # Vendor breakdown from flagged items
    vendor_counts: Counter = Counter()
    for f in copy_flagged:
        if f.get("vendor"):
            vendor_counts[f["vendor"]] += 1
    top_vendors = vendor_counts.most_common(15)

    total_audited  = metrics.get("total_products_audited", 0)
    copy_flagged_c = metrics.get("copy_flagged_count", len(copy_flagged))
    missing_meta   = metrics.get("missing_meta_description_count", 0)
    meta_too_long  = metrics.get("meta_too_long_count", 0)
    thin_desc      = metrics.get("thin_description_count", 0)
    avg_score      = metrics.get("avg_listing_score", 0)
    coverage_pct   = round((total_audited - copy_flagged_c) / max(total_audited, 1) * 100, 1)

    # ── Build PDF ─────────────────────────────────────────────────────────
    pdf = ListingQualityPDF()
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.set_margins(10, 10, 10)

    # ════ Page 1: Cover ════════════════════════════════════════════════════
    pdf.add_page()

    # Header banner
    pdf.set_fill_color(30, 58, 95)
    pdf.rect(0, 0, 210, 42, "F")
    pdf.set_xy(10, 8)
    pdf.set_font("Helvetica", "B", 20)
    pdf.set_text_color(255, 255, 255)
    pdf.cell(0, 10, "Listing Quality Audit Report", ln=1)
    pdf.set_xy(10, 20)
    pdf.set_font("Helvetica", "", 10)
    pdf.set_text_color(180, 205, 235)
    pdf.cell(0, 6, "Product Copy & Meta Description Analysis -- TDO Store (Jan 2023 to Present)", ln=1)
    pdf.set_xy(10, 28)
    pdf.set_font("Helvetica", "", 8)
    pdf.set_text_color(150, 185, 220)
    pdf.cell(0, 5, _safe(f"Generated: {datetime.now().strftime('%B %d, %Y at %I:%M %p')}   |   Last Audit: {completed_at[:16] if completed_at else 'N/A'}"), ln=1)
    pdf.ln(10)

    # KPI boxes (2 rows × 3)
    kpi_data = [
        ("Products Audited",    f"{total_audited:,}",         "TDO catalog since Jan 2023",    "#eef2ff", ACCENT_INDIGO),
        ("Flagged Copy Gaps",   f"{copy_flagged_c:,}",        "with description/meta issues",  "#fff1f2", ACCENT_ROSE),
        ("Avg Listing Score",   f"{avg_score:.1f}/100",        "catalog health score",          "#fffbeb", ACCENT_AMBER),
        ("Missing Meta Desc",   f"{missing_meta:,}",          "need meta description added",   "#fff1f2", ACCENT_ROSE),
        ("Meta Too Long",       f"{meta_too_long:,}",         ">160 chars, will be truncated", "#fffbeb", ACCENT_AMBER),
        ("Thin Descriptions",   f"{thin_desc:,}",             "<50 words -- too short",        "#f5f3ff", ACCENT_VIOLET),
    ]
    box_w, box_h = 59, 24
    start_y = 55
    for i, (label, val, sub, fill, accent) in enumerate(kpi_data):
        col = i % 3
        row = i // 3
        x = 10 + col * (box_w + 2.5)
        y = start_y + row * (box_h + 3)
        pdf.kpi_box(x, y, box_w, box_h, label, val, sub, fill, accent)

    pdf.set_y(start_y + 2 * (box_h + 3) + 8)
    pdf.set_x(10)  # Reset X after kpi_box drawing

    # AI headline
    headline = ai_summary.get("headline") or ai_summary.get("biggest_conversion_killer", "")
    if headline:
        pdf.set_fill_color(240, 244, 255)
        pdf.set_draw_color(180, 195, 235)
        pdf.set_font("Helvetica", "I", 8.5)
        pdf.set_text_color(50, 50, 100)
        pdf.set_x(10)
        pdf.multi_cell(0, 5, _safe(f'AI Finding: {headline}'), border=1, fill=True)
        pdf.ln(3)

    # Quick wins
    quick_wins = ai_summary.get("quick_wins", [])
    if quick_wins:
        pdf.set_x(10)
        pdf.set_font("Helvetica", "B", 9)
        pdf.set_text_color(50, 50, 80)
        pdf.cell(0, 5, "Quick Wins", ln=1)
        for i, qw in enumerate(quick_wins[:4]):
            pdf.set_x(10)
            pdf.set_font("Helvetica", "", 8)
            pdf.set_text_color(60, 60, 60)
            pdf.multi_cell(0, 4.5, _safe(f"  {i+1}. {qw}"))
        pdf.ln(2)

    # ════ Page 2: Issue Breakdown + Vendor Chart ═══════════════════════════
    pdf.add_page()
    pdf.section_title("Issue Breakdown Across Catalog", ACCENT_INDIGO)

    # Issue metrics table
    issue_rows = [
        ("Missing Meta Description",    f"{missing_meta:,}",                            f"{round(missing_meta/max(total_audited,1)*100,1)}% of catalog"),
        ("Meta Too Long (>160 chars)",  f"{meta_too_long:,}",                           f"{round(meta_too_long/max(total_audited,1)*100,1)}% of catalog"),
        ("Thin Description (<50 words)",f"{thin_desc:,}",                               f"{round(thin_desc/max(total_audited,1)*100,1)}% of catalog"),
        ("Copy-Pasted Meta",            f"{metrics.get('lazy_copy_paste_count',0):,}",  "meta duplicated from description"),
        ("Duplicate Products",          f"{metrics.get('duplicate_products_count',0):,}", "identical style numbers"),
        ("Draft Products (Overall)",    f"{metrics.get('total_draft_count',0):,}",        "in draft status"),
    ]

    col_widths = [90, 35, 65]
    headers    = ["Issue Type", "Count", "Note"]
    pdf.set_font("Helvetica", "B", 8)
    pdf.set_fill_color(30, 58, 95)
    pdf.set_text_color(255, 255, 255)
    for h, cw in zip(headers, col_widths):
        pdf.cell(cw, 6, h, border=0, fill=True, align="C")
    pdf.ln()

    pdf.set_font("Helvetica", "", 7.5)
    for idx, (issue, count, note) in enumerate(issue_rows):
        pdf.set_fill_color(248, 250, 252) if idx % 2 == 0 else pdf.set_fill_color(255, 255, 255)
        pdf.set_text_color(50, 50, 50)
        pdf.cell(col_widths[0], 5.5, issue, border=0, fill=True)
        pdf.set_font("Helvetica", "B", 7.5)
        pdf.set_text_color(180, 30, 50)
        pdf.cell(col_widths[1], 5.5, count, border=0, fill=True, align="C")
        pdf.set_font("Helvetica", "", 7.5)
        pdf.set_text_color(100, 100, 100)
        pdf.cell(col_widths[2], 5.5, note, border=0, fill=True)
        pdf.ln()

    pdf.ln(4)

    # Issue breakdown chart
    chart_bytes = _issue_breakdown_chart(metrics)
    if chart_bytes:
        pdf.section_title("Issue Counts - Visual Overview", ACCENT_AMBER)
        with io.BytesIO(chart_bytes) as buf:
            pdf.image(buf, x=10, w=130, h=48)
        pdf.ln(3)

    # Vendor chart
    if top_vendors:
        pdf.section_title("Vendors with Most Flagged Products", ACCENT_ROSE)
        vchart = _vendor_issue_chart(top_vendors)
        if vchart:
            with io.BytesIO(vchart) as buf:
                pdf.image(buf, x=10, w=130, h=max(30, len(top_vendors[:10]) * 5.5))
        pdf.ln(3)

    # ════ Page 3: Vendor Summary Table ═════════════════════════════════════
    if top_vendors:
        pdf.add_page()
        pdf.section_title("Vendor-Level Copy & Meta Issue Summary", BRAND_BLUE)

        vcol_w = [65, 28, 28, 28, 41]
        vheaders = ["Vendor", "Flagged", "Missing Meta", "Thin Desc", "% of Vendor"]

        # Pre-compute per-vendor metrics
        vendor_meta_missing: Counter = Counter()
        vendor_thin_desc: Counter    = Counter()
        vendor_total: Counter        = Counter()
        for f in copy_flagged:
            v = f.get("vendor", "Unknown")
            vendor_total[v] += 1
            ci_text = " ".join(f.get("copyIssues", [])).lower()
            if "missing for search engine" in ci_text or not f.get("meta_description"):
                vendor_meta_missing[v] += 1
            if "too thin" in ci_text or not f.get("description"):
                vendor_thin_desc[v] += 1

        # Also get total products per vendor for % calculation
        vendor_products_total: dict = {}
        with get_db() as conn:
            rows = conn.execute(
                """SELECT vendor, COUNT(*) as cnt FROM vendor_audit_data
                   WHERE tdo_product_id IS NOT NULL AND created_at >= '2023-01-01'
                   AND vendor IS NOT NULL GROUP BY vendor"""
            ).fetchall()
            for r in rows:
                vendor_products_total[r["vendor"]] = r["cnt"]

        pdf.set_font("Helvetica", "B", 7.5)
        pdf.set_fill_color(30, 58, 95)
        pdf.set_text_color(255, 255, 255)
        for h, cw in zip(vheaders, vcol_w):
            pdf.cell(cw, 6, h, border=0, fill=True, align="C")
        pdf.ln()

        pdf.set_font("Helvetica", "", 7)
        for idx, (vendor_name, flagged_count) in enumerate(top_vendors):
            pdf.set_fill_color(248, 250, 252) if idx % 2 == 0 else pdf.set_fill_color(255, 255, 255)
            pdf.set_text_color(50, 50, 50)
            total_v = vendor_products_total.get(vendor_name, flagged_count)
            pct_v = round(flagged_count / max(total_v, 1) * 100, 1)
            row_vals = [
                _safe(vendor_name[:30]),
                str(flagged_count),
                str(vendor_meta_missing.get(vendor_name, 0)),
                str(vendor_thin_desc.get(vendor_name, 0)),
                f"{pct_v}%",
            ]
            for val, cw in zip(row_vals, vcol_w):
                pdf.cell(cw, 5, val, border=0, fill=True, align="C" if val != row_vals[0] else "L")
            pdf.ln()
        pdf.ln(4)

    # ════ Page 4+: Flagged Items Table ════════════════════════════════════
    pdf.add_page()
    pdf.section_title(f"Top Priority Flagged Products (showing {min(len(copy_flagged), 200)} of {copy_flagged_c:,})", ACCENT_ROSE)

    pdf.set_font("Helvetica", "", 7.5)
    pdf.set_text_color(100, 100, 100)
    pdf.cell(0, 4, "Sorted by opportunity score (pageviews × score gap). Full data available via CSV export.", ln=1)
    pdf.ln(2)

    # Table headers
    tcol_w = [22, 32, 60, 60, 16]
    theaders = ["Style", "Vendor", "Description Preview", "Meta Description Preview", "Score"]

    def draw_table_header():
        pdf.set_font("Helvetica", "B", 7)
        pdf.set_fill_color(30, 58, 95)
        pdf.set_text_color(255, 255, 255)
        for h, cw in zip(theaders, tcol_w):
            pdf.cell(cw, 5.5, h, border=0, fill=True, align="C")
        pdf.ln()

    draw_table_header()

    pdf.set_font("Helvetica", "", 5.5)
    row_limit = min(len(copy_flagged), 200)
    for idx in range(row_limit):
        f = copy_flagged[idx]

        # Check for page break — redraw header on new page
        if pdf.get_y() > 270:
            pdf.add_page()
            draw_table_header()

        fill = idx % 2 == 0
        pdf.set_fill_color(248, 250, 252) if fill else pdf.set_fill_color(255, 255, 255)
        pdf.set_text_color(60, 60, 60)

        style   = _safe((f.get("style") or "")[:12])
        vendor  = _safe((f.get("vendor") or "")[:18])
        score   = str(f.get("score") or "N/A")

        desc_raw  = strip_html.sub(" ", f.get("description") or "").strip()
        dw        = f.get("description_words") or 0
        desc_prev = _safe(f"({dw}w) {desc_raw[:35]}...") if desc_raw else "MISSING"

        meta_raw  = (f.get("meta_description") or "").strip()
        ml        = len(meta_raw)
        meta_prev = _safe(f"({ml}c) {meta_raw[:35]}...") if meta_raw else "MISSING"

        row_h = 5
        y_before = pdf.get_y()

        pdf.set_fill_color(248, 250, 252) if fill else pdf.set_fill_color(255, 255, 255)
        pdf.cell(tcol_w[0], row_h, style,     border=0, fill=fill, align="L")
        pdf.cell(tcol_w[1], row_h, vendor,    border=0, fill=fill, align="L")
        pdf.cell(tcol_w[2], row_h, desc_prev, border=0, fill=fill, align="L")
        pdf.cell(tcol_w[3], row_h, meta_prev, border=0, fill=fill, align="L")
        # Score with colour indicator
        try:
            s_int = int(score)
            if s_int < 40:
                pdf.set_text_color(220, 30, 60)
            elif s_int < 60:
                pdf.set_text_color(200, 120, 0)
            else:
                pdf.set_text_color(30, 150, 80)
        except Exception:
            pdf.set_text_color(80, 80, 80)
        pdf.cell(tcol_w[4], row_h, score, border=0, fill=fill, align="C")
        pdf.set_text_color(60, 60, 60)
        pdf.ln()

    pdf.ln(5)

    # ════ Final page: AI Recommendations ═══════════════════════════════════
    top_actions = ai_summary.get("top_actions") or []
    if top_actions or ai_summary.get("description_strategy"):
        pdf.add_page()
        pdf.section_title("AI Recommendations & Action Plan", ACCENT_VIOLET)

        if top_actions:
            pdf.sub_section("Priority Actions")
            for i, action in enumerate(top_actions[:5]):
                act_text = action.get("action", str(action)) if isinstance(action, dict) else str(action)
                affected = action.get("products_affected", "") if isinstance(action, dict) else ""
                effort   = action.get("effort", "") if isinstance(action, dict) else ""
                impact   = action.get("impact", "") if isinstance(action, dict) else ""

                pdf.set_font("Helvetica", "B", 8)
                pdf.set_text_color(50, 50, 90)
                prefix = f"{i+1}."
                if affected:
                    prefix += f" [{affected:,} products]" if isinstance(affected, int) else f" [{affected} products]"
                pdf.cell(0, 5, _safe(prefix), ln=1)
                pdf.set_font("Helvetica", "", 8)
                pdf.set_text_color(60, 60, 60)
                pdf.multi_cell(0, 4.5, _safe(f"   {act_text}"))
                if effort or impact:
                    pdf.set_font("Helvetica", "I", 7)
                    pdf.set_text_color(120, 120, 120)
                    meta_str = f"   Effort: {effort}  |  Impact: {impact}"
                    pdf.cell(0, 4, _safe(meta_str), ln=1)
                pdf.ln(1)

        desc_strategy = ai_summary.get("description_strategy")
        if desc_strategy:
            pdf.sub_section("Description Strategy")
            pdf.set_font("Helvetica", "", 8)
            pdf.set_text_color(60, 60, 60)
            pdf.multi_cell(0, 4.5, _safe(desc_strategy))

        cat_priority = ai_summary.get("category_priority")
        if cat_priority:
            pdf.ln(2)
            pdf.sub_section("Category Priority")
            pdf.set_font("Helvetica", "", 8)
            pdf.set_text_color(60, 60, 60)
            pdf.multi_cell(0, 4.5, _safe(cat_priority))

    return bytes(pdf.output())


# Attach helper methods to class (avoids repeated self lookup)
def _sub_section(self, title: str):
    self.set_font("Helvetica", "B", 8.5)
    self.set_text_color(70, 70, 100)
    self.cell(0, 5.5, title, ln=1)
    self.ln(0.5)

ListingQualityPDF.sub_section = _sub_section
