"""PDF report generator for listing audits using fpdf2 + matplotlib."""
import io, json, math, os, textwrap
from datetime import datetime

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker

from fpdf import FPDF
from database import get_db
from services.listing_audit import _get_openai, settings

AUDIT_TYPES = ["inventory_sales", "sku_coverage", "price_anomalies", "tagging"]
AUDIT_LABELS = {
    "inventory_sales": "Inventory vs Sales",
    "sku_coverage": "SKU Coverage",
    "price_anomalies": "Price Anomalies",
    "tagging": "Tagging & Categorization",
}
AUDIT_COLORS = {
    "inventory_sales": "#3b82f6",
    "sku_coverage": "#8b5cf6",
    "price_anomalies": "#f59e0b",
    "tagging": "#10b981",
}
SEVERITY_COLORS = {"critical": "#ef4444", "high": "#f97316", "medium": "#f59e0b", "low": "#6b7280"}


# ── Chart Helpers ──────────────────────────────────────────

def _severity_chart(severity: dict, audit_type: str) -> bytes:
    """Return PNG bytes of a severity breakdown bar chart."""
    labels = ["Critical", "High", "Medium", "Low"]
    values = [severity.get("critical", 0), severity.get("high", 0), severity.get("medium", 0), severity.get("low", 0)]
    colors = [SEVERITY_COLORS["critical"], SEVERITY_COLORS["high"], SEVERITY_COLORS["medium"], SEVERITY_COLORS["low"]]

    fig, ax = plt.subplots(figsize=(5, 1.8))
    bars = ax.barh(labels, values, color=colors, height=0.6)
    for b, v in zip(bars, values):
        if v:
            ax.text(b.get_width() + max(values) * 0.02, b.get_y() + b.get_height() / 2,
                    str(v), va="center", fontsize=9, fontweight="bold", color="#333")
    ax.set_xlim(0, max(values) * 1.25 if max(values) else 1)
    ax.tick_params(labelsize=8)
    for spine in ["top", "right", "left"]:
        ax.spines[spine].set_visible(False)
    ax.spines["bottom"].set_color("#ddd")
    ax.xaxis.set_major_locator(mticker.MaxNLocator(integer=True))
    fig.tight_layout(pad=0.5)

    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=150, transparent=False, facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf.read()


def _vendor_chart(vendors: list, audit_type: str) -> bytes:
    """Return PNG bytes of top vendors by impact horizontal bar chart."""
    top = sorted(vendors, key=lambda v: -v.get("impact", 0))[:8]
    if not top:
        return b""

    fig, ax = plt.subplots(figsize=(5, max(1.8, len(top) * 0.45)))
    names = [v["vendor"][:20] for v in top]
    impacts = [v.get("impact", 0) for v in top]
    color = AUDIT_COLORS.get(audit_type, "#6366f1")

    bars = ax.barh(range(len(names)), impacts, color=color, height=0.6)
    for b, v in zip(bars, impacts):
        if v >= 1000:
            label = f"${v:,.0f}"
        else:
            label = f"${v:.0f}"
        ax.text(b.get_width() + max(impacts) * 0.02, b.get_y() + b.get_height() / 2,
                label, va="center", fontsize=8, color="#555")
    ax.set_yticks(range(len(names)))
    ax.set_yticklabels(names, fontsize=7.5)
    ax.set_xlim(0, max(impacts) * 1.3 if max(impacts) else 1)
    ax.tick_params(labelsize=7)
    for spine in ["top", "right", "left"]:
        ax.spines[spine].set_visible(False)
    ax.spines["bottom"].set_color("#ddd")
    ax.xaxis.set_major_formatter(mticker.FuncFormatter(lambda x, _: f"${x:,.0f}" if x >= 1000 else f"${x:.0f}"))
    fig.tight_layout(pad=0.5)

    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=150, transparent=False, facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf.read()


def _generate_executive_summary(days: int) -> list[dict]:
    """Fetch audit data and call AI for executive summary."""
    context_parts = []
    audits_data = []

    with get_db() as conn:
        for at in AUDIT_TYPES:
            row = conn.execute(
                """SELECT flagged_count, impact_metrics, severity_breakdown,
                          vendor_ranking, summary_json, flagged_items
                   FROM listing_audit_results
                   WHERE audit_type = ? AND window_days = ? AND status = 'completed'
                   ORDER BY started_at DESC LIMIT 1""",
                (at, days),
            ).fetchone()
            if not row:
                continue

            imp = json.loads(row["impact_metrics"]) if row["impact_metrics"] else {}
            sev = json.loads(row["severity_breakdown"]) if row["severity_breakdown"] else {}
            vr = json.loads(row["vendor_ranking"]) if row["vendor_ranking"] else []
            sm = json.loads(row["summary_json"]) if row["summary_json"] else {}

            actionable = sev.get("critical", 0) + sev.get("high", 0) + sev.get("medium", 0)
            audits_data.append({
                "type": at,
                "label": AUDIT_LABELS.get(at, at),
                "flagged_count": row["flagged_count"] or 0,
                "actionable_count": actionable,
                "impact_metrics": imp,
                "severity_breakdown": sev,
                "vendor_ranking": vr,
                "summary": sm,
                "flagged_items": json.loads(row["flagged_items"]) if row["flagged_items"] else [],
            })

            top_vendors = ", ".join(f"{v['vendor']} (${v.get('impact',0):,.0f})" for v in vr[:5]) if vr else "None"
            context_parts.append(
                f"--- {AUDIT_LABELS.get(at, at)} ---\n"
                f"Issues: {actionable}\n"
                f"Impact: {json.dumps(imp)}\n"
                f"Headline: {sm.get('headline', '')}\n"
                f"Top Vendors: {top_vendors}\n"
                f"Recommendations:\n" +
                "\n".join(f"  [{r.get('priority','')}] {r.get('action','')} -> {r.get('expected_impact','')}"
                          for r in (sm.get("recommendations") or [])[:3])
            )

    context = "\n\n".join(context_parts) if context_parts else "No audit data available."

    system_prompt = """You are an executive reporting AI. Generate a concise executive summary.
Return JSON with this exact structure:
{
  "executive_summary": "2-3 paragraph summary of overall business health",
  "total_impact": 2500000,
  "recommendations": ["action1", "action2", "action3"]
}"""

    try:
        client = _get_openai()
        resp = client.chat.completions.create(
            model=settings.OPENAI_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": f"AUDIT DATA ({days}-day window):\n{context}\n\nGenerate executive summary."},
            ],
            temperature=0.3,
            response_format={"type": "json_object"},
            max_tokens=1000,
        )
        raw = resp.choices[0].message.content or "{}"
        executive = json.loads(raw)
    except Exception:
        executive = {"executive_summary": "Executive summary could not be generated.", "total_impact": 0, "recommendations": []}

    return audits_data, executive


# ── PDF Builder ────────────────────────────────────────────


class AuditReportPDF(FPDF):
    """Custom PDF class for audit reports."""

    def header(self):
        if self.page_no() > 1:
            self.set_font("Helvetica", "I", 7)
            self.set_text_color(150, 150, 150)
            self.cell(0, 5, "Product Management Audit Report", align="L")
            self.cell(0, 5, f"Page {self.page_no()}/{{nb}}", align="R", ln=1)
            self.line(10, 12, 200, 12)
            self.ln(4)

    def footer(self):
        self.set_y(-12)
        self.set_font("Helvetica", "I", 6)
        self.set_text_color(180, 180, 180)
        self.cell(0, 5, f"Generated {datetime.now().strftime('%B %d, %Y at %I:%M %p')}", align="C")

    def section_title(self, title: str, color: str = "#1e40af"):
        self.ln(2)
        r, g, b = int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)
        self.set_font("Helvetica", "B", 12)
        self.set_text_color(r, g, b)
        self.cell(0, 8, title, ln=1)
        self.set_draw_color(r, g, b)
        self.line(10, self.get_y(), 200, self.get_y())
        self.ln(3)

    def sub_title(self, title: str):
        self.set_font("Helvetica", "B", 9)
        self.set_text_color(80, 80, 80)
        self.cell(0, 6, title, ln=1)
        self.ln(1)

    def body_text(self, text: str):
        self.set_font("Helvetica", "", 8.5)
        self.set_text_color(50, 50, 50)
        self.multi_cell(0, 4.5, text)
        self.ln(1)

    def metric_row(self, label: str, value: str):
        self.set_font("Helvetica", "B", 9)
        self.set_text_color(60, 60, 60)
        self.cell(50, 5, label)
        self.set_font("Helvetica", "", 9)
        self.set_text_color(30, 30, 30)
        self.cell(0, 5, value, ln=1)
        self.ln(0.5)

    def render_recommendations(self, recs: list):
        if not recs:
            return
        self.sub_title("AI Recommendations")
        for i, r in enumerate(recs[:5]):
            action = r.get("action", "")
            impact = r.get("expected_impact", "")
            priority = r.get("priority", "")
            line = f"{i+1}. [{priority.upper()}] {action}"
            if impact:
                line += f" - Expected: {impact}"
            self.set_font("Helvetica", "", 8)
            self.set_text_color(50, 50, 50)
            self.multi_cell(0, 4.5, line)
            self.ln(0.5)


def generate_report(days: int = 30) -> bytes:
    """Generate a complete audit report PDF and return bytes."""
    audits_data, executive = _generate_executive_summary(days)

    pdf = AuditReportPDF()
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(auto=True, margin=20)

    # ── Cover Page ──
    pdf.add_page()
    pdf.ln(35)
    pdf.set_font("Helvetica", "B", 24)
    pdf.set_text_color(30, 60, 120)
    pdf.cell(0, 12, "Product Management", align="C", ln=1)
    pdf.cell(0, 12, "Audit Report", align="C", ln=1)
    pdf.ln(6)
    pdf.set_font("Helvetica", "", 11)
    pdf.set_text_color(120, 120, 120)
    pdf.cell(0, 7, f"{days}-Day Analysis", align="C", ln=1)
    pdf.cell(0, 7, datetime.now().strftime("%B %d, %Y"), align="C", ln=1)
    pdf.ln(15)

    # Summary boxes on cover
    total_actionable = sum(a["actionable_count"] for a in audits_data)
    total_impact = sum(
        a["impact_metrics"].get("inventory_locked_value", 0) +
        a["impact_metrics"].get("dead_stock_value", 0) +
        a["impact_metrics"].get("high_return_losses", 0) +
        a["impact_metrics"].get("revenue_at_risk", 0) +
        a["impact_metrics"].get("potential_revenue_recovery", 0) +
        (a["impact_metrics"].get("potential_lost_sales_units", 0) or 0) * 50
        for a in audits_data
    )

    pdf.set_fill_color(240, 244, 255)
    pdf.set_draw_color(200, 210, 235)
    y_start = pdf.get_y()

    for i, (label, val) in enumerate([
        ("Actionable Issues", str(total_actionable)),
        ("Total Revenue Impact", f"${total_impact:,.0f}"),
        ("Audits Analysed", str(len(audits_data))),
    ]):
        x = 18 + i * 62
        pdf.set_xy(x, y_start)
        pdf.set_font("Helvetica", "B", 10)
        pdf.set_text_color(30, 60, 120)
        pdf.cell(56, 7, label, align="C", ln=1)
        pdf.set_xy(x, y_start + 7)
        pdf.set_font("Helvetica", "B", 18)
        pdf.set_text_color(30, 60, 120)
        pdf.cell(56, 10, val, align="C", ln=1)

    pdf.ln(20)

    # ── Executive Summary Page ──
    pdf.add_page()
    pdf.section_title("Executive Summary", "#1e40af")
    summary_text = executive.get("executive_summary", "No summary available.")
    pdf.body_text(summary_text)

    recs = executive.get("recommendations", [])
    if recs:
        pdf.ln(2)
        pdf.sub_title("Key Recommendations")
        for i, r in enumerate(recs[:5]):
            pdf.set_font("Helvetica", "", 8.5)
            pdf.set_text_color(50, 50, 50)
            pdf.multi_cell(0, 4.5, f"{i+1}. {r}")
            pdf.ln(0.5)

    # ── Per-Audit Sections ──
    for ad in audits_data:
        pdf.add_page()
        at = ad["type"]
        label = ad["label"]
        color = AUDIT_COLORS.get(at, "#6366f1")

        pdf.section_title(label, color)
        sev = ad["severity_breakdown"]
        imp = ad["impact_metrics"]
        vr = ad["vendor_ranking"]
        sm = ad["summary"]

        # Severity chart
        chart_bytes = _severity_chart(sev, at)
        if chart_bytes:
            with io.BytesIO(chart_bytes) as buf:
                pdf.image(buf, x=10, w=180, h=28)
            pdf.ln(2)

        # Key metrics
        pdf.set_font("Helvetica", "B", 8.5)
        pdf.set_text_color(80, 80, 80)
        pdf.cell(0, 5, "Key Metrics", ln=1)

        action_items = []
        if at == "inventory_sales":
            action_items = [
                ("Dead Stock Value", f"${imp.get('dead_stock_value', 0):,.0f}"),
                ("Inventory Locked", f"${imp.get('inventory_locked_value', 0):,.0f}"),
                ("Overstocked", str(imp.get("overstocked_count", 0))),
                ("Dead Stock", str(imp.get("dead_stock_count", 0))),
                ("Understocked", str(imp.get("understocked_count", 0))),
                ("High Returns", str(imp.get("high_return_count", 0))),
            ]
        elif at == "sku_coverage":
            action_items = [
                ("Potential Lost Sales", f"{imp.get('potential_lost_sales_units', 0)} units"),
                ("Coverage Gaps", str(imp.get("coverage_gap_products", 0))),
                ("Status Mismatches", str(imp.get("status_mismatch_products", 0))),
            ]
        elif at == "price_anomalies":
            action_items = [
                ("Revenue at Risk", f"${imp.get('revenue_at_risk', 0):,.0f}"),
                ("Data Errors", str(imp.get("data_error_products", 0))),
                ("Inconsistencies", str(imp.get("inconsistency_products", 0))),
            ]
        elif at == "tagging":
            action_items = [
                ("Potential Recovery", f"${imp.get('potential_revenue_recovery', 0):,.0f}"),
                ("Selling Untagged", str(imp.get("selling_untagged", 0))),
                ("Under-Tagged", str(imp.get("under_tagged", 0))),
            ]

        for k, v in action_items:
            pdf.metric_row(k, v)

        pdf.ln(2)

        # Headline from AI
        headline = sm.get("headline", "")
        if headline:
            pdf.sub_title("Analysis")
            pdf.body_text(headline)

        # AI Recommendations
        recs_list = sm.get("recommendations") or []
        if recs_list:
            pdf.render_recommendations(recs_list)

        # Vendor impact chart
        if vr:
            pdf.ln(1)
            pdf.sub_title("Top Vendors by Impact")
            vchart = _vendor_chart(vr, at)
            if vchart:
                with io.BytesIO(vchart) as buf:
                    pdf.image(buf, x=10, w=95, h=max(25, len(vr[:8]) * 8))
                pdf.ln(4)

            # Vendor table
            pdf.ln(2)
            pdf.sub_title("Vendor Breakdown")
            col_w = [60, 25, 25, 30, 50]
            headers = ["Vendor", "Issues", "Products", "Impact", "Status"]
            pdf.set_font("Helvetica", "B", 7.5)
            pdf.set_fill_color(240, 244, 255)
            pdf.set_text_color(50, 50, 50)
            for h, cw in zip(headers, col_w):
                pdf.cell(cw, 5, h, border=1, fill=True, align="C")
            pdf.ln()

            pdf.set_font("Helvetica", "", 7)
            pdf.set_text_color(60, 60, 60)
            for v in vr[:10]:
                impact_val = v.get("impact", 0)
                impact_str = f"${impact_val:,.0f}" if impact_val else "$0"
                status = "Critical" if impact_val > 100000 else ("Warning" if impact_val > 10000 else "Monitor")
                row = [v["vendor"][:25], str(v.get("issue_count", 0)), str(v.get("product_count", 0)), impact_str, status]
                for val, cw in zip(row, col_w):
                    pdf.cell(cw, 4.5, val, border=1, align="C")
                pdf.ln()

    # ── Save PDF to bytes ──
    return bytes(pdf.output())
