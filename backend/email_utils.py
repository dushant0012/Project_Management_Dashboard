"""
Email utility — sends work order assignment emails via SMTP.
"""
import smtplib
from datetime import datetime
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from config import settings

SMTP_HOST = settings.SMTP_HOST
SMTP_PORT = settings.SMTP_PORT
SMTP_USER = settings.SMTP_USER
SMTP_PASS = settings.SMTP_PASSWORD

FROM_NAME = settings.SMTP_FROM_NAME
FROM_EMAIL = settings.SMTP_FROM_EMAIL

STATUS_STEPS = ["open", "in_progress", "on_hold", "completed"]
STATUS_LABELS = {"open": "Assigned", "in_progress": "In Progress", "on_hold": "On Hold", "completed": "Completed"}

PRIORITY_STYLES = {
    "low":    {"bg": "#ecfdf5", "text": "#059669", "dot": "#10b981", "label": "Low"},
    "medium": {"bg": "#fffbeb", "text": "#d97706", "dot": "#f59e0b", "label": "Medium"},
    "high":   {"bg": "#fef2f2", "text": "#dc2626", "dot": "#ef4444",  "label": "High"},
    "urgent": {"bg": "#fef2f2", "text": "#b91c1c", "dot": "#dc2626",  "label": "Urgent"},
}

STATUS_STYLES = {
    "open":         {"bg": "#e0f2fe", "text": "#0369a1", "label": "Assigned"},
    "in_progress":  {"bg": "#fef3c7", "text": "#b45309", "label": "In Progress"},
    "on_hold":      {"bg": "#f3e8ff", "text": "#7c3aed", "label": "On Hold"},
    "completed":    {"bg": "#d1fae5", "text": "#059669", "label": "Completed"},
}


def _format_date(iso_str: str | None, fmt: str = "%B %d, %Y") -> str:
    if not iso_str:
        return ""
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        return dt.strftime(fmt)
    except Exception:
        return iso_str


def send_html_email(to_email: str | list[str], subject: str, html: str, text: str = "",
                    cc_emails: list[str] | None = None) -> None:
    """Send a small transactional email through the app's existing SMTP account."""
    to_emails = [to_email] if isinstance(to_email, str) else to_email
    to_emails = [address.strip() for address in to_emails if address.strip()]
    cc_emails = [address.strip() for address in (cc_emails or []) if address.strip()]
    if not to_emails:
        raise ValueError("Recipient email is required")
    if not all((SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, FROM_EMAIL)):
        raise RuntimeError("SMTP is not configured; set SMTP_USER, SMTP_PASSWORD, and SMTP_FROM_EMAIL")
    msg = MIMEMultipart("alternative")
    msg["From"] = f"{FROM_NAME} <{FROM_EMAIL}>"
    msg["To"] = ", ".join(to_emails)
    if cc_emails:
        msg["Cc"] = ", ".join(cc_emails)
    msg["Subject"] = subject
    if text:
        msg.attach(MIMEText(text, "plain", "utf-8"))
    msg.attach(MIMEText(html, "html", "utf-8"))
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.sendmail(FROM_EMAIL, [*to_emails, *cc_emails], msg.as_string())


def _build_timeline(current_status: str) -> str:
    steps = [
        ("open", "Assigned", "#2563eb"),
        ("in_progress", "In Progress", "#2563eb"),
        ("on_hold", "On Hold", "#7c3aed"),
        ("completed", "Completed", "#059669"),
    ]
    found = False
    idx = 0
    for i, (key, _, _) in enumerate(steps):
        if key == current_status:
            found = True
            idx = i
            break
    if not found:
        idx = -1

    rows = ""
    for i, (key, label, color) in enumerate(steps):
        if i <= idx:
            icon = (
                f'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="{color}" stroke-width="2.5" '
                f'stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
            )
            dot_color = color
            line_color = color
            text_weight = "600"
        else:
            icon = (
                f'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" '
                f'stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>'
            )
            dot_color = "#cbd5e1"
            line_color = "#e2e8f0"
            text_weight = "400"
        show_line = i < len(steps) - 1
        line = (
            f'<div style="width:1px;height:24px;background:{line_color};margin:2px auto"></div>'
            if show_line else ""
        )
        rows += f"""
            <tr>
              <td style="width:32px;text-align:center;vertical-align:middle;padding:2px 0">
                <div style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;background:{dot_color}12">{icon}</div>
              </td>
              <td style="padding:2px 0;vertical-align:middle">
                <span style="font-size:13px;font-weight:{text_weight};color:{dot_color};line-height:28px">{label}</span>
              </td>
            </tr>"""
        if show_line:
            rows += f"""
            <tr>
              <td style="text-align:center;padding:0">{line}</td>
              <td style="padding:0"></td>
            </tr>"""
    return rows


def send_work_order_assignment_email(
    to_email: str,
    to_name: str,
    wo_title: str,
    wo_display_id: str,
    wo_description: str | None,
    wo_priority: str,
    wo_status: str,
    wo_deadline: str | None,
    wo_created_at: str | None,
    assigned_by_name: str,
    assigned_by_email: str | None = None,
    employee_department: str | None = None,
    dashboard_url: str = "",
):
    if not to_email:
        return

    ps = PRIORITY_STYLES.get(wo_priority.lower(), PRIORITY_STYLES["medium"])
    ss = STATUS_STYLES.get(wo_status.lower(), STATUS_STYLES["open"])
    deadline_fmt = _format_date(wo_deadline)
    created_fmt = _format_date(wo_created_at, "%B %d, %Y at %I:%M %p")
    generated_fmt = datetime.utcnow().strftime("%B %d, %Y at %I:%M %p UTC")
    subject = f"[{wo_display_id}] New Work Order Assigned — {wo_title}"
    dept_display = employee_department or "—"
    admin_contact_email = assigned_by_email or "admin@tdo.com"
    timeline_html = _build_timeline(wo_status)

    html = f"""\
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<style type="text/css">
@media only screen and (max-width:600px){{body-table{{width:100%!important;padding:12px!important}}inner-table{{width:100%!important}}}}
</style>
</head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Inter',Arial,sans-serif;background:#f1f5f9;-webkit-font-smoothing:antialiased">

<table role="presentation" class="body-table" width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="padding:32px 16px">

  <table role="presentation" class="inner-table" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.06)">

    <!-- ════════ 1. HEADER ════════ -->
    <tr>
      <td style="background:linear-gradient(135deg,#0f172a 0%,#1e3a5f 60%,#2563eb 100%);padding:28px 36px 22px;position:relative">
        <div style="position:absolute;top:0;left:0;right:0;height:3px;background:linear-gradient(90deg,#3b82f6,#8b5cf6,#3b82f6)"></div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="vertical-align:middle">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:40px;height:40px;background:rgba(255,255,255,0.12);border-radius:10px;text-align:center;vertical-align:middle">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;margin-top:10px">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
                      <line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>
                    </svg>
                  </td>
                  <td style="padding-left:14px">
                    <div style="color:rgba(255,255,255,0.5);font-size:10px;font-weight:600;letter-spacing:2px;text-transform:uppercase">TDO Operations</div>
                    <div style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:-0.3px">Work Order Assignment</div>
                  </td>
                </tr>
              </table>
            </td>
            <td style="vertical-align:middle;text-align:right">
              <div style="display:inline-block;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);padding:6px 14px;border-radius:6px;text-align:center">
                <div style="color:rgba(255,255,255,0.4);font-size:8px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase">Reference</div>
                <div style="color:#ffffff;font-size:15px;font-weight:700;letter-spacing:0.5px">{wo_display_id}</div>
              </div>
            </td>
          </tr>
        </table>
        <div style="color:rgba(255,255,255,0.35);font-size:11px;margin-top:10px;border-top:1px solid rgba(255,255,255,0.06);padding-top:10px">
          Generated: {generated_fmt}
        </div>
      </td>
    </tr>

    <!-- ════════ 2. GREETING ════════ -->
    <tr>
      <td style="padding:28px 36px 0">
        <p style="color:#1e293b;font-size:16px;line-height:1.6;margin:0 0 4px">Hello <strong style="color:#0f172a">{to_name}</strong>,</p>
        <p style="color:#475569;font-size:15px;line-height:1.6;margin:0 0 24px">
          A new work order has been assigned to you by <strong style="color:#0f172a">{assigned_by_name}</strong>.
          Please review the details below.
        </p>
      </td>
    </tr>

    <!-- ════════ 3. WORK ORDER SUMMARY CARD ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Work Order Summary</td>
                <td style="text-align:right">
                  <span style="display:inline-block;background:{ps['bg']};color:{ps['text']};font-size:10px;font-weight:700;padding:3px 10px;border-radius:100px;text-transform:uppercase;letter-spacing:0.5px;margin-right:6px">
                    <span style="display:inline-block;width:6px;height:6px;background:{ps['dot']};border-radius:50%;margin-right:4px;vertical-align:middle"></span>
                    {ps['label']}
                  </span>
                  <span style="display:inline-block;background:{ss['bg']};color:{ss['text']};font-size:10px;font-weight:700;padding:3px 10px;border-radius:100px;text-transform:uppercase;letter-spacing:0.5px">{ss['label']}</span>
                </td>
              </tr>
            </table>
          </td></tr>
          <tr><td style="padding:4px 20px">
            <table width="100%" cellpadding="0" cellspacing="0">
              {f'<tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0;vertical-align:top">Project / Task</td><td style="color:#0f172a;font-size:14px;font-weight:600;padding:2px 0">{wo_title}</td></tr></table></td></tr>'}
              {f'<tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Assigned By</td><td style="color:#0f172a;font-size:14px;font-weight:600;padding:2px 0">{assigned_by_name}</td></tr></table></td></tr>'}
              {f'<tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Department</td><td style="color:#0f172a;font-size:14px;font-weight:500;padding:2px 0">{dept_display}</td></tr></table></td></tr>'}
              {f'<tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Due Date</td><td style="color:#0f172a;font-size:14px;font-weight:600;padding:2px 0">{"<span style=\"color:#dc2626;font-weight:700\">" + deadline_fmt + "</span>" if deadline_fmt else "<span style=\"color:#94a3b8\">Not set</span>"}</td></tr></table></td></tr>'}
              {f'<tr><td style="padding:10px 0"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Assigned On</td><td style="color:#0f172a;font-size:14px;font-weight:500;padding:2px 0">{created_fmt}</td></tr></table></td></tr>'}
            </table>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ 4. TASK DETAILS ════════ -->
    {f'''
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Task Details</span>
          </td></tr>
          <tr><td style="padding:16px 20px">
            <div style="color:#334155;font-size:14px;line-height:1.7;white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Arial,sans-serif">{wo_description}</div>
          </td></tr>
        </table>
      </td>
    </tr>
    ''' if wo_description else ''}

    <!-- ════════ 5. ASSIGNMENT INFO CARD ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Assignment Information</span>
          </td></tr>
          <tr><td style="padding:4px 20px">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Assigned To</td><td style="color:#0f172a;font-size:14px;font-weight:600;padding:2px 0">{to_name}</td></tr></table></td></tr>
              <tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Department</td><td style="color:#0f172a;font-size:14px;font-weight:500;padding:2px 0">{dept_display}</td></tr></table></td></tr>
              <tr><td style="padding:10px 0;border-bottom:1px solid #f1f5f9"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Assignment Date</td><td style="color:#0f172a;font-size:14px;font-weight:500;padding:2px 0">{created_fmt}</td></tr></table></td></tr>
              <tr><td style="padding:10px 0"><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:2px 0">Expected By</td><td style="color:#0f172a;font-size:14px;font-weight:600;padding:2px 0">{deadline_fmt if deadline_fmt else '<span style="color:#94a3b8">Not set</span>'}</td></tr></table></td></tr>
            </table>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ 6. TIMELINE ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Progress Timeline</span>
          </td></tr>
          <tr><td style="padding:16px 20px">
            <table cellpadding="0" cellspacing="0">
              {timeline_html}
            </table>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ 7. ACTION BUTTONS ════════ -->
    {f'''
    <tr>
      <td style="padding:0 36px 24px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td align="center">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background:#2563eb;border-radius:8px;padding:0;box-shadow:0 2px 8px rgba(37,99,235,0.3)">
                    <a href="{dashboard_url}" style="display:inline-block;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;padding:12px 32px;letter-spacing:0.3px">View Work Order &rarr;</a>
                  </td>
                  <td width="12"></td>
                  <td style="border-radius:8px;border:1px solid #e2e8f0;padding:0">
                    <a href="{dashboard_url}" style="display:inline-block;color:#475569;font-size:14px;font-weight:600;text-decoration:none;padding:12px 24px;letter-spacing:0.3px">Accept Assignment</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    ''' if dashboard_url else ''}

    <!-- ════════ 8. CONTACT INFO ════════ -->
    <tr>
      <td style="padding:0 36px 24px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Contact</span>
          </td></tr>
          <tr><td style="padding:14px 20px">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:3px 0;vertical-align:top">Manager</td>
                <td style="color:#0f172a;font-size:13px;font-weight:500;padding:3px 0">{assigned_by_name}</td>
              </tr>
              <tr>
                <td width="130" style="color:#94a3b8;font-size:12px;font-weight:500;padding:3px 0;vertical-align:top">Email</td>
                <td style="padding:3px 0">
                  <a href="mailto:{admin_contact_email}" style="color:#2563eb;font-size:13px;font-weight:500;text-decoration:none">{admin_contact_email}</a>
                </td>
              </tr>
            </table>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ 9. FOOTER ════════ -->
    <tr>
      <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:20px 36px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#94a3b8;font-size:12px;line-height:1.7">
              <strong style="color:#475569;font-weight:600">TDO Operations</strong><br>
              <span style="color:#cbd5e1">This is an automated notification from the TDO Work Order System.</span><br>
              <span style="color:#cbd5e1">Please do not reply directly to this email. For support, contact your manager.</span>
            </td>
            <td style="text-align:right;vertical-align:top">
              <div style="display:inline-block;background:#e2e8f0;padding:3px 10px;border-radius:4px">
                <span style="color:#64748b;font-size:10px;font-weight:600;letter-spacing:0.5px">{wo_display_id}</span>
              </div>
            </td>
          </tr>
          <tr><td colspan="2" style="padding-top:12px">
            <div style="border-top:1px solid #e2e8f0;padding-top:12px">
              <span style="color:#cbd5e1;font-size:11px">&copy; {datetime.utcnow().year} TDO Operations. All rights reserved.</span>
            </div>
          </td></tr>
        </table>
      </td>
    </tr>

  </table>

  <p style="color:#94a3b8;font-size:11px;margin:14px 0 0;text-align:center">
    TDO Operations &bull; Work Order System
  </p>

</td></tr>
</table>
</body>
</html>"""

    msg = MIMEMultipart("alternative")
    msg["From"] = f"{FROM_NAME} <{FROM_EMAIL}>"
    msg["To"] = to_email
    msg["Subject"] = subject
    msg.attach(MIMEText(html, "html"))

    try:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15)
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.sendmail(FROM_EMAIL, [to_email], msg.as_string())
        server.quit()
        print(f"[Email] Sent assignment email to {to_email} for {wo_display_id}")
    except Exception as e:
        print(f"[Email] Failed to send to {to_email}: {e}")


async def send_performance_report_email(
    to_email: str,
    employee_name: str,
    performance_data: dict,
    ai_review: str,
    period_days: int,
):
    if not to_email:
        return False

    generated_fmt = datetime.utcnow().strftime("%B %d, %Y at %I:%M %p UTC")
    subject = f"Your Performance Report — Last {period_days} Days — TDO Operations"

    score = performance_data["activity_score"]
    score_color = "#059669" if score >= 70 else ("#d97706" if score >= 40 else "#dc2626")
    score_icon = "🏆" if score >= 70 else ("📊" if score >= 40 else "⚠️")

    html = f"""\
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
</head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f1f5f9;-webkit-font-smoothing:antialiased">

<table role="presentation" width="100%%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="padding:32px 16px">

  <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.06)">

    <!-- ════════ HEADER ════════ -->
    <tr>
      <td style="background:linear-gradient(135deg,#0f172a 0%,#1e3a5f 60%,#2563eb 100%);padding:0">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="height:3px;background:linear-gradient(90deg,#3b82f6,#8b5cf6,#3b82f6);font-size:1px;line-height:3px">&nbsp;</td></tr>
          <tr>
            <td style="padding:28px 36px 22px">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:40px;height:40px;background:rgba(255,255,255,0.12);border-radius:10px;text-align:center;vertical-align:middle;font-size:18px;line-height:40px">{score_icon}</td>
                  <td style="padding-left:14px;vertical-align:middle">
                    <div style="color:rgba(255,255,255,0.5);font-size:10px;font-weight:600;letter-spacing:2px;text-transform:uppercase">TDO Operations</div>
                    <div style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:-0.3px">Performance Report</div>
                  </td>
                </tr>
              </table>
              <div style="color:rgba(255,255,255,0.35);font-size:11px;margin-top:14px;border-top:1px solid rgba(255,255,255,0.06);padding-top:10px">
                Generated: {generated_fmt} &bull; Period: Last {period_days} Days
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- ════════ GREETING ════════ -->
    <tr>
      <td style="padding:28px 36px 0">
        <p style="color:#1e293b;font-size:16px;line-height:1.6;margin:0 0 4px">Hello <strong style="color:#0f172a">{employee_name}</strong>,</p>
        <p style="color:#475569;font-size:15px;line-height:1.6;margin:0 0 24px">
          Here is your performance summary for the last <strong>{period_days} days</strong>. 
          Keep up the great work and review the AI recommendations below to identify areas for improvement.
        </p>
      </td>
    </tr>

    <!-- ════════ SCORE CARD ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Activity Score</span>
          </td></tr>
          <tr><td style="padding:20px">
            <div style="text-align:center">
              <div style="font-size:48px;font-weight:800;color:{score_color};line-height:1">{score}</div>
              <div style="font-size:13px;color:#64748b;margin-top:4px">out of 100</div>
              <div style="margin-top:12px;height:8px;background:#e2e8f0;border-radius:4px;max-width:300px;margin-left:auto;margin-right:auto">
                <div style="height:8px;width:{score}%%;background:{score_color};border-radius:4px;transition:width 0.5s"></div>
              </div>
            </div>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ METRICS GRID ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Key Metrics</span>
          </td></tr>
          <tr><td style="padding:16px 20px">
            <table width="100%%" cellpadding="0" cellspacing="0">
              <tr>
                <td width="25%%" style="padding:8px;text-align:center">
                  <div style="font-size:24px;font-weight:700;color:#0f172a">{performance_data['tasks_assigned']}</div>
                  <div style="font-size:11px;color:#94a3b8;font-weight:500;margin-top:2px">Tasks Assigned</div>
                </td>
                <td width="25%%" style="padding:8px;text-align:center">
                  <div style="font-size:24px;font-weight:700;color:#059669">{performance_data['tasks_completed']}</div>
                  <div style="font-size:11px;color:#94a3b8;font-weight:500;margin-top:2px">Completed</div>
                </td>
                <td width="25%%" style="padding:8px;text-align:center">
                  <div style="font-size:24px;font-weight:700;color:#dc2626">{performance_data['tasks_overdue']}</div>
                  <div style="font-size:11px;color:#94a3b8;font-weight:500;margin-top:2px">Overdue</div>
                </td>
                <td width="25%%" style="padding:8px;text-align:center">
                  <div style="font-size:24px;font-weight:700;color:#2563eb">{performance_data['completion_rate']}%%</div>
                  <div style="font-size:11px;color:#94a3b8;font-weight:500;margin-top:2px">Completion Rate</div>
                </td>
              </tr>
              <tr>
                <td colspan="2" style="padding:8px;text-align:center">
                  <div style="font-size:24px;font-weight:700;color:#7c3aed">{performance_data['tasks_in_progress']}</div>
                  <div style="font-size:11px;color:#94a3b8;font-weight:500;margin-top:2px">In Progress</div>
                </td>
                <td colspan="2" style="padding:8px;text-align:center">
                  <div style="font-size:24px;font-weight:700;color:#64748b">{performance_data['avg_completion_days']}</div>
                  <div style="font-size:11px;color:#94a3b8;font-weight:500;margin-top:2px">Avg Days to Complete</div>
                </td>
              </tr>
            </table>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ AI REVIEW ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 20px;border-bottom:1px solid #e2e8f0">
            <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">AI Performance Review</span>
          </td></tr>
          <tr><td style="padding:16px 20px">
            <div style="color:#334155;font-size:14px;line-height:1.7;white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif">{ai_review}</div>
          </td></tr>
        </table>
      </td>
    </tr>

    <!-- ════════ FOOTER ════════ -->
    <tr>
      <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:20px 36px">
        <table role="presentation" width="100%%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#94a3b8;font-size:12px;line-height:1.7">
              <strong style="color:#475569;font-weight:600">TDO Operations</strong><br>
              <span style="color:#cbd5e1">This is your automated performance report from the TDO Work Order System.</span><br>
              <span style="color:#cbd5e1">For questions about your review, please contact your manager or HR.</span>
            </td>
          </tr>
          <tr><td style="padding-top:12px">
            <div style="border-top:1px solid #e2e8f0;padding-top:12px">
              <span style="color:#cbd5e1;font-size:11px">&copy; {datetime.utcnow().year} TDO Operations. All rights reserved.</span>
            </div>
          </td></tr>
        </table>
      </td>
    </tr>

  </table>

  <p style="color:#94a3b8;font-size:11px;margin:14px 0 0;text-align:center">
    TDO Operations &bull; Performance Report System
  </p>

</td></tr>
</table>
</body>
</html>"""

    msg = MIMEMultipart("alternative")
    msg["From"] = f"{FROM_NAME} <{FROM_EMAIL}>"
    msg["To"] = to_email
    msg["Subject"] = subject
    msg.attach(MIMEText(html, "html"))

    try:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15)
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.sendmail(FROM_EMAIL, [to_email], msg.as_string())
        server.quit()
        print(f"[Email] Sent performance report to {to_email}")
        return True
    except Exception as e:
        print(f"[Email] Failed to send report to {to_email}: {e}")
        return False


def _format_employee_row(emp: dict, rank: int) -> str:
    """Build a table row for a single employee in the owner daily report."""
    d = emp
    name = d.get("user_name", "Unknown")
    dept = d.get("department_name", "—")
    assigned = d.get("tasks_assigned", 0)
    completed = d.get("tasks_completed", 0)
    in_progress = d.get("tasks_in_progress", 0)
    overdue = d.get("tasks_overdue", 0)
    score = d.get("activity_score", 0)
    score_color = "#059669" if score >= 70 else ("#d97706" if score >= 40 else "#dc2626")
    return f"""
    <tr>
      <td style="padding:10px 16px;border-bottom:1px solid #f1f5f9;vertical-align:middle">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td width="28" style="vertical-align:middle">
              <div style="width:24px;height:24px;border-radius:50%;background:{'#fbbf24' if rank == 1 else '#94a3b8' if rank == 2 else '#fb923c' if rank == 3 else '#e2e8f0'};color:{'#1e293b' if rank <= 3 else '#64748b'};font-size:11px;font-weight:700;text-align:center;line-height:24px">{rank}</div>
            </td>
            <td style="padding-left:10px;vertical-align:middle">
              <div style="color:#0f172a;font-size:14px;font-weight:600">{name}</div>
              <div style="color:#94a3b8;font-size:11px">{dept}</div>
            </td>
            <td width="52" style="vertical-align:middle;text-align:center">
              <div style="color:{score_color};font-size:17px;font-weight:700">{score}</div>
              <div style="color:#94a3b8;font-size:8px;text-transform:uppercase;letter-spacing:0.5px">Score</div>
            </td>
            <td width="48" style="vertical-align:middle;text-align:center">
              <div style="color:#2563eb;font-size:13px;font-weight:600">{assigned}</div>
              <div style="color:#94a3b8;font-size:8px;text-transform:uppercase;letter-spacing:0.5px">Assigned</div>
            </td>
            <td width="48" style="vertical-align:middle;text-align:center">
              <div style="color:#059669;font-size:13px;font-weight:600">{completed}</div>
              <div style="color:#94a3b8;font-size:8px;text-transform:uppercase;letter-spacing:0.5px">Completed</div>
            </td>
            <td width="48" style="vertical-align:middle;text-align:center">
              <div style="color:#dc2626;font-size:13px;font-weight:600">{overdue}</div>
              <div style="color:#94a3b8;font-size:8px;text-transform:uppercase;letter-spacing:0.5px">Overdue</div>
            </td>
            <td width="48" style="vertical-align:middle;text-align:center">
              <div style="color:#7c3aed;font-size:13px;font-weight:600">{in_progress}</div>
              <div style="color:#94a3b8;font-size:8px;text-transform:uppercase;letter-spacing:0.5px">In Progress</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>"""


async def send_owner_daily_report_email(
    to_email: str,
    owner_name: str,
    all_employees: list[dict],
    team_summary: dict,
):
    """Send a combined daily report (last 24h) of all employees to the owner."""
    if not to_email:
        return False

    generated_fmt = datetime.utcnow().strftime("%B %d, %Y at %I:%M %p UTC")
    subject = f"Daily Team Performance Report — {datetime.utcnow().strftime('%b %d, %Y')} — TDO Operations"

    sorted_emps = sorted(all_employees, key=lambda e: e.get("activity_score", 0), reverse=True)
    employee_rows = "\n".join(_format_employee_row(e, i + 1) for i, e in enumerate(sorted_emps))

    avg_score = team_summary.get("avg_score", 0)
    avg_color = "#059669" if avg_score >= 70 else ("#d97706" if avg_score >= 40 else "#dc2626")

    html = f"""\
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<style>
@media only screen and (max-width:600px){{body-table{{width:100%!important;padding:12px!important}}inner-table{{width:100%!important}}table[class=resp-table]{{width:100%!important}}td[class=resp-cell]{{display:block!important;width:100%!important;text-align:center!important}}}}
</style>
</head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f1f5f9;-webkit-font-smoothing:antialiased">

<table role="presentation" class="body-table" width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="padding:32px 16px">

  <table role="presentation" class="inner-table" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.06)">

    <!-- ════════ HEADER ════════ -->
    <tr>
      <td style="background:linear-gradient(135deg,#0f172a 0%,#1e3a5f 60%,#2563eb 100%);padding:0">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="height:3px;background:linear-gradient(90deg,#3b82f6,#8b5cf6,#3b82f6);font-size:1px;line-height:3px">&nbsp;</td></tr>
          <tr>
            <td style="padding:28px 36px 22px">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:40px;height:40px;background:rgba(255,255,255,0.12);border-radius:10px;text-align:center;vertical-align:middle;font-size:18px;line-height:40px">📋</td>
                  <td style="padding-left:14px;vertical-align:middle">
                    <div style="color:rgba(255,255,255,0.5);font-size:10px;font-weight:600;letter-spacing:2px;text-transform:uppercase">TDO Operations</div>
                    <div style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:-0.3px">Daily Team Report</div>
                  </td>
                </tr>
              </table>
              <div style="color:rgba(255,255,255,0.35);font-size:11px;margin-top:14px;border-top:1px solid rgba(255,255,255,0.06);padding-top:10px">
                Generated: {generated_fmt} &bull; Period: Last 24 Hours
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- ════════ GREETING ════════ -->
    <tr>
      <td style="padding:28px 36px 0">
        <p style="color:#1e293b;font-size:16px;line-height:1.6;margin:0 0 4px">Hello <strong style="color:#0f172a">{owner_name}</strong>,</p>
        <p style="color:#475569;font-size:15px;line-height:1.6;margin:0 0 24px">
          Here is your daily team performance report for the last <strong>24 hours</strong>.
          This overview covers all employee work order activity across departments.
        </p>
      </td>
    </tr>

    <!-- ════════ TEAM SUMMARY CARDS ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td width="25%" style="padding:4px;text-align:center">
              <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 4px">
                <div style="font-size:22px;font-weight:700;color:#059669">{team_summary.get('total_assigned', 0)}</div>
                <div style="font-size:9px;color:#16a34a;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px">Assigned</div>
              </div>
            </td>
            <td width="25%" style="padding:4px;text-align:center">
              <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 4px">
                <div style="font-size:22px;font-weight:700;color:#059669">{team_summary.get('total_completed', 0)}</div>
                <div style="font-size:9px;color:#16a34a;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px">Completed</div>
              </div>
            </td>
            <td width="25%" style="padding:4px;text-align:center">
              <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:12px 4px">
                <div style="font-size:22px;font-weight:700;color:#dc2626">{team_summary.get('total_overdue', 0)}</div>
                <div style="font-size:9px;color:#dc2626;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px">Overdue</div>
              </div>
            </td>
            <td width="25%" style="padding:4px;text-align:center">
              <div style="background:#eef2ff;border:1px solid #c7d2fe;border-radius:10px;padding:12px 4px">
                <div style="font-size:22px;font-weight:700;color:{avg_color}">{avg_score}</div>
                <div style="font-size:9px;color:#6366f1;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px">Avg Score</div>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- ════════ EMPLOYEE RANKINGS ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;border:1px solid #e2e8f0;overflow:hidden">
          <tr><td style="background:#f8fafc;padding:12px 16px;border-bottom:1px solid #e2e8f0">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Employee Performance</td>
                <td style="text-align:right">
                  <span style="color:#94a3b8;font-size:10px">{len(sorted_emps)} employee{'' if len(sorted_emps) == 1 else 's'} active</span>
                </td>
              </tr>
            </table>
          </td></tr>
          {employee_rows}
        </table>
      </td>
    </tr>

    <!-- ════════ SCORE LEGEND ════════ -->
    <tr>
      <td style="padding:0 36px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="text-align:center;font-size:10px;color:#94a3b8">
              <span style="display:inline-block;background:#059669;width:8px;height:8px;border-radius:2px;margin-right:3px;vertical-align:middle"></span>
              Strong (70+) &nbsp;&nbsp;
              <span style="display:inline-block;background:#d97706;width:8px;height:8px;border-radius:2px;margin-right:3px;vertical-align:middle"></span>
              Needs Focus (40-69) &nbsp;&nbsp;
              <span style="display:inline-block;background:#dc2626;width:8px;height:8px;border-radius:2px;margin-right:3px;vertical-align:middle"></span>
              At Risk (below 40)
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- ════════ FOOTER ════════ -->
    <tr>
      <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:20px 36px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#94a3b8;font-size:12px;line-height:1.7">
              <strong style="color:#475569;font-weight:600">TDO Operations — Daily Performance Report</strong><br>
              <span style="color:#cbd5e1">This is an automated report generated daily at 7:00 PM IST.</span><br>
              <span style="color:#cbd5e1">For questions, contact your system administrator.</span>
            </td>
          </tr>
          <tr><td style="padding-top:12px">
            <div style="border-top:1px solid #e2e8f0;padding-top:12px">
              <span style="color:#cbd5e1;font-size:11px">&copy; {datetime.utcnow().year} TDO Operations. All rights reserved.</span>
            </div>
          </td></tr>
        </table>
      </td>
    </tr>

  </table>

  <p style="color:#94a3b8;font-size:11px;margin:14px 0 0;text-align:center">
    TDO Operations &bull; Daily Performance Report
  </p>

</td></tr>
</table>
</body>
</html>"""

    msg = MIMEMultipart("alternative")
    msg["From"] = f"{FROM_NAME} <{FROM_EMAIL}>"
    msg["To"] = to_email
    msg["Subject"] = subject
    msg.attach(MIMEText(html, "html"))

    try:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15)
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.sendmail(FROM_EMAIL, [to_email], msg.as_string())
        server.quit()
        print(f"[Email] Sent owner daily report to {to_email}")
        return True
    except Exception as e:
        print(f"[Email] Failed to send owner report to {to_email}: {e}")
        return False


def send_canva_token_expired_alert(error_detail: str) -> bool:
    """
    Send a Canva token expiry alert to the admin team.
    Called when the Canva OAuth refresh fails (e.g. invalid_grant / revoked lineage).
    Fires silently — errors are logged but never re-raised.
    """
    recipients = [
        "careers.dtlamarketing@gmail.com",
        "devopseng.webvory@gmail.com",
    ]
    generated_fmt = datetime.utcnow().strftime("%B %d, %Y at %I:%M %p UTC")
    subject = "⚠️ Canva Token Expired — Action Required"

    html = f"""\
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
</head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#f1f5f9;-webkit-font-smoothing:antialiased">

<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="padding:32px 16px">

  <table role="presentation" width="600" cellpadding="0" cellspacing="0"
         style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.06)">

    <!-- HEADER -->
    <tr>
      <td style="background:linear-gradient(135deg,#1e1b4b 0%,#3730a3 60%,#dc2626 100%);padding:0">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="height:3px;background:linear-gradient(90deg,#f59e0b,#ef4444,#f59e0b);font-size:1px;line-height:3px">&nbsp;</td></tr>
          <tr>
            <td style="padding:28px 36px 22px">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:40px;height:40px;background:rgba(255,255,255,0.12);border-radius:10px;
                             text-align:center;vertical-align:middle;font-size:20px;line-height:40px">⚠️</td>
                  <td style="padding-left:14px;vertical-align:middle">
                    <div style="color:rgba(255,255,255,0.5);font-size:10px;font-weight:600;letter-spacing:2px;text-transform:uppercase">TDO Operations — System Alert</div>
                    <div style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:-0.3px">Canva Token Expired</div>
                  </td>
                </tr>
              </table>
              <div style="color:rgba(255,255,255,0.35);font-size:11px;margin-top:14px;
                          border-top:1px solid rgba(255,255,255,0.06);padding-top:10px">
                Detected: {generated_fmt}
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- BODY -->
    <tr>
      <td style="padding:28px 36px 20px">
        <p style="color:#1e293b;font-size:16px;line-height:1.6;margin:0 0 16px">
          The <strong>Canva OAuth refresh token has been revoked</strong> and automatic token renewal is no longer possible.
          Canva content sync has been paused until the token is regenerated.
        </p>

        <!-- Error detail box -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
               style="border-radius:8px;border:1px solid #fecaca;overflow:hidden;margin-bottom:20px">
          <tr>
            <td style="background:#fef2f2;padding:10px 16px;border-bottom:1px solid #fecaca">
              <span style="color:#991b1b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Error Detail</span>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 16px">
              <code style="color:#dc2626;font-size:13px;font-family:monospace,monospace;word-break:break-all;white-space:pre-wrap">{error_detail}</code>
            </td>
          </tr>
        </table>

        <!-- Action steps -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
               style="border-radius:8px;border:1px solid #e2e8f0;overflow:hidden;margin-bottom:20px">
          <tr>
            <td style="background:#f8fafc;padding:10px 16px;border-bottom:1px solid #e2e8f0">
              <span style="color:#64748b;font-size:11px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase">Required Action</span>
            </td>
          </tr>
          <tr>
            <td style="padding:16px">
              <ol style="color:#334155;font-size:14px;line-height:1.8;margin:0;padding-left:20px">
                <li>Log in to the Canva Developer Portal and re-authorize the app to generate a new token.</li>
                <li>Replace <code style="background:#f1f5f9;padding:1px 6px;border-radius:4px;font-size:12px">backend/canva_token.json</code> with the new token file on the server.</li>
                <li>Ensure only <strong>one</strong> refresh path is active — multiple simultaneous refreshes will cause the <em>refresh token used twice</em> error to recur.</li>
                <li>Restart the backend or trigger a manual Canva sync from the dashboard to confirm the new token works.</li>
              </ol>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- FOOTER -->
    <tr>
      <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:20px 36px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#94a3b8;font-size:12px;line-height:1.7">
              <strong style="color:#475569;font-weight:600">TDO Operations — Automated System Alert</strong><br>
              <span style="color:#cbd5e1">This alert was triggered automatically by the Canva token refresh job.</span><br>
              <span style="color:#cbd5e1">Please do not reply to this email. Contact your DevOps engineer for assistance.</span>
            </td>
          </tr>
          <tr><td style="padding-top:12px">
            <div style="border-top:1px solid #e2e8f0;padding-top:12px">
              <span style="color:#cbd5e1;font-size:11px">&copy; {datetime.utcnow().year} TDO Operations. All rights reserved.</span>
            </div>
          </td></tr>
        </table>
      </td>
    </tr>

  </table>
</td></tr>
</table>
</body>
</html>"""

    msg = MIMEMultipart("alternative")
    msg["From"] = f"{FROM_NAME} <{FROM_EMAIL}>"
    msg["To"] = ", ".join(recipients)
    msg["Subject"] = subject
    msg.attach(MIMEText(html, "html"))

    try:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15)
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.sendmail(FROM_EMAIL, recipients, msg.as_string())
        server.quit()
        print(f"[Email] Canva token expired alert sent to {recipients}")
        return True
    except Exception as e:
        print(f"[Email] Failed to send Canva token alert: {e}")
        return False
