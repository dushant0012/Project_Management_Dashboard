"""
cs_audit_ai.py

Generates weekly business insights based on CS Audit aggregated data.
"""
import json
import logging
import os
from datetime import datetime, timedelta, timezone

from config import settings
from database import get_db

log = logging.getLogger(__name__)

try:
    import openai
    OPENAI_AVAILABLE = True
except ImportError:
    OPENAI_AVAILABLE = False


def _iso_days_ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _gather_audit_context(days: int) -> dict:
    """Aggregate dashboard metrics to feed into the AI prompt."""
    since = _iso_days_ago(days)
    context = {"window_days": days}

    with get_db() as conn:
        # 1. Refund Summary by reason
        refunds = conn.execute("""
            SELECT refund_reason, COUNT(*) as count, SUM(refund_amount) as total_amount
            FROM shopify_refunds
            WHERE refund_date >= date(?)
            GROUP BY refund_reason
            ORDER BY total_amount DESC
        """, (since,)).fetchall()
        context["refunds_by_reason"] = [dict(r) for r in refunds]

        # 2. Fraud flags — SEPARATED by type
        # Behavioral flags = return patterns (NOT fraud, operational signals)
        behavioral_rules = (
            "high_return_rate", "frequent_returner", "rapid_returns",
            "first_order_return",
            # legacy rule names for backward compatibility
            "repeat_refunder", "high_refund_rate", "rapid_refund_burst",
            "first_order_refunder", "high_value_abuser",
        )
        suspicious_rules = (
            "wardrobing_signal", "first_order_high_value_refund",
            "velocity_attack", "policy_abuser", "chargeback_pattern",
        )

        behavioral_flags = conn.execute("""
            SELECT rule_name, severity, COUNT(*) as count
            FROM cs_fraud_flags
            WHERE flagged_at >= ? AND reviewed = 0
              AND rule_name IN ({})
            GROUP BY rule_name, severity
        """.format(",".join("?" * len(behavioral_rules))),
            (since, *behavioral_rules)
        ).fetchall()
        context["behavioral_return_flags"] = [dict(r) for r in behavioral_flags]
        context["behavioral_flag_count"] = sum(r["count"] for r in behavioral_flags)

        suspicious_flags = conn.execute("""
            SELECT rule_name, severity, COUNT(*) as count
            FROM cs_fraud_flags
            WHERE flagged_at >= ? AND reviewed = 0
              AND rule_name IN ({})
            GROUP BY rule_name, severity
        """.format(",".join("?" * len(suspicious_rules))),
            (since, *suspicious_rules)
        ).fetchall()
        context["suspicious_fraud_flags"] = [dict(r) for r in suspicious_flags]
        context["suspicious_flag_count"] = sum(r["count"] for r in suspicious_flags)

        # 3. Repeat Returners — top customers
        returners = conn.execute("""
            SELECT customer_email, COUNT(*) as count, SUM(refund_amount) as total
            FROM shopify_refunds
            WHERE refund_date >= date(?) AND customer_email IS NOT NULL
            GROUP BY customer_email
            HAVING count >= 2
            ORDER BY count DESC
            LIMIT 10
        """, (since,)).fetchall()
        context["top_repeat_returners"] = [dict(r) for r in returners]

        # 4. Outcomes (Revenue Saved vs Lost)
        outcomes = conn.execute("""
            SELECT outcome, COUNT(*) as count, SUM(order_value) as total_value
            FROM cs_case_outcomes
            WHERE recorded_at >= ?
            GROUP BY outcome
        """, (since,)).fetchall()
        context["ticket_outcomes"] = [dict(r) for r in outcomes]

    return context


def generate_weekly_insights(days: int = 7, force: bool = False) -> str:
    """
    Fetch data, call OpenAI, and return a JSON formatted business insight report.
    Checks `cs_audit_ai_reports` cache first unless `force` is True.
    """
    if not OPENAI_AVAILABLE or not settings.OPENAI_API_KEY:
        return json.dumps({"error": "AI Disabled: OpenAI API key is missing or openai package is not installed."})

    context_data = None
    with get_db() as conn:
        if not force:
            # Check cache
            cache_hours = getattr(settings, "CS_AUDIT_AI_CACHE_HOURS", 24)
            cached = conn.execute(
                f"""
                SELECT payload FROM cs_audit_ai_reports
                WHERE window_days = ? AND generated_at >= datetime('now', '-{cache_hours} hours')
                ORDER BY generated_at DESC LIMIT 1
                """,
                (days,)
            ).fetchone()
            if cached:
                log.info(f"[CSAuditAI] Returning cached report for last {days} days")
                return cached["payload"]

        log.info(f"[CSAuditAI] Generating new AI insights for last {days} days")
        context_data = _gather_audit_context(days)
        
    system_prompt = """You are an elite e-commerce Customer Service & Operations Analyst for a formal dress retailer.
Your goal is to analyze the CS Audit data and produce a structured JSON report that is ACCURATE and ACTIONABLE.

CRITICAL RULES — follow exactly:

1. RETURNS ARE NOT FRAUD. Customers returning dresses is completely normal in fashion retail.
   High return rates are an OPERATIONAL signal (sizing issues, inaccurate descriptions, poor fit),
   NOT a fraud signal. NEVER recommend banning or blocking customers who are just returning items.

2. The data has TWO SEPARATE categories:
   - `behavioral_return_flags`: Normal return behavior patterns → root cause = product/operational issues
   - `suspicious_fraud_flags`: Actual abuse signals (wardrobing, velocity attacks, high-value first-order fraud)

3. For behavioral_return_flags (if any):
   → Recommendations must be OPERATIONAL: improve size guides, add fit advisors, better product photos,
     offer exchanges proactively, add virtual try-on, use sizing data to fix descriptions.
   → NEVER call these customers fraudulent.

4. For suspicious_fraud_flags (if any):
   → These warrant investigation. Recommend specific agent actions.
   → Only add to fraud_watch if suspicious_flag_count > 0.

5. If suspicious_flag_count = 0: fraud_watch must be empty [].
   If suspicious_flag_count > 0: populate fraud_watch with specific accounts to investigate.

6. Focus recommendations on:
   - Revenue recovery via proactive exchanges instead of refunds
   - Product/sizing improvements based on return patterns
   - Operational efficiency (response times, resolution rates)
   - Only THEN fraud prevention IF actual suspicious flags exist

Return exactly this JSON schema (nothing else):
{
  "top_issues": [{"issue": "string", "severity": "high|medium|low", "ticket_count": number}],
  "audit_findings": [{"category": "string", "ticket_count": number, "explanation": "string"}],
  "recommendations": [
    {
      "title": "string",
      "impact": "high|medium|low",
      "effort": "low|medium|high",
      "description": "string",
      "category": "operational|fraud|revenue|experience",
      "tags": ["string"]
    }
  ],
  "delayed_responses": [{"category": "string", "ticket_count": number, "avg_response_time": "string", "explanation": "string"}],
  "escalations": [{"category": "string", "ticket_count": number, "escalation_rate_pct": number, "example_subject": "string"}],
  "fraud_watch": [{"customer": "string", "reason": "string", "flag_type": "suspicious"}],
  "behavioral_insights": [{"pattern": "string", "recommendation": "string", "priority": "high|medium|low"}],
  "watch_outs": ["string"]
}
"""

    user_prompt = f"Here is the aggregated CS Audit data for the last {days} days:\n\n```json\n{json.dumps(context_data, indent=2, default=str)}\n```\n\nPlease provide your JSON analysis."

    try:
        client = openai.OpenAI(api_key=settings.OPENAI_API_KEY)
        response = client.chat.completions.create(
            model=getattr(settings, "OPENAI_MODEL_INSIGHTS", "gpt-4o"),
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt}
            ],
            response_format={"type": "json_object"},
            temperature=0.3,
            max_tokens=1500,
        )
        report = response.choices[0].message.content or "{}"
        
        # Cache the result
        with get_db() as conn:
            conn.execute(
                "INSERT INTO cs_audit_ai_reports (window_days, payload, generated_at) VALUES (?, ?, datetime('now'))",
                (days, report)
            )
        return report

    except Exception as e:
        log.error(f"[CSAuditAI] Error generating report: {e}")
        return json.dumps({"error": f"Error generating AI insights: {str(e)}"})
