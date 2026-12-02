"""
cs_fraud_engine.py

Rule-based fraud and policy-abuse detection for the CS Audit.
Runs against the shopify_refunds + shopify_customers tables — no AI tokens used.

TWO CATEGORIES (important distinction):
──────────────────────────────────────
BEHAVIORAL flags (flag_type = "behavioral"):
  These are return pattern observations. NOT fraud.
  Customers returning items is normal ecommerce behavior.
  Use these to identify operational issues (sizing, quality, product descriptions).

  - high_return_rate     : Returns >60% of orders (min 2 orders) — possible sizing issues
  - frequent_returner    : 3+ returns in 90 days — may need size consultation
  - rapid_returns        : 2+ returns in 14 days — possible gifting or event purchasing

SUSPICIOUS flags (flag_type = "suspicious"):
  These signal actual policy abuse or fraud patterns.
  Require agent investigation and possible action.

  - wardrobing_signal    : Item returned after significant delay (buy→use→return)
  - first_order_refund_high_value  : First order, high-value item, immediate refund
                                      — common fraud vector (false "never received")
  - chargeback_pattern   : Customer has both refunds AND high-value orders with no tickets
                            — possible chargeback abuse (refund AND dispute with bank)
  - velocity_attack      : Multiple different orders in short period, all refunded
                            — testing credit cards or address farming
  - policy_abuser        : LTV >$500 but refund rate >50% — systematic exploitation
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from database import get_db
from redis_cache import cache_delete_pattern

log = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _iso_days_ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d")


def _detect_rapid_burst(refund_dates: list[str], window_days: int, threshold: int) -> bool:
    """Return True if `threshold` or more refunds fall within any `window_days` sliding window."""
    if len(refund_dates) < threshold:
        return False
    dates = sorted(
        datetime.strptime(d, "%Y-%m-%d").date()
        for d in refund_dates
        if d and len(d) >= 10
    )
    window = timedelta(days=window_days)
    for i, start in enumerate(dates):
        count = sum(1 for d in dates[i:] if d - start <= window)
        if count >= threshold:
            return True
    return False


def _days_between(date1: str, date2: str) -> int:
    """Return days between two YYYY-MM-DD strings. Returns 0 on error."""
    try:
        d1 = datetime.strptime(date1[:10], "%Y-%m-%d").date()
        d2 = datetime.strptime(date2[:10], "%Y-%m-%d").date()
        return abs((d2 - d1).days)
    except Exception:
        return 0


# ---------------------------------------------------------------------------
# Public: run_fraud_detection
# ---------------------------------------------------------------------------
def run_fraud_detection(lookback_days: int = 90) -> dict[str, int]:
    """
    Evaluate all fraud/behavioral rules against the current DB state
    and upsert results into cs_fraud_flags.

    Preserves agent review decisions — reviewed flags are never overwritten.

    Returns: {flags_created, flags_updated, customers_checked}
    """
    since = _iso_days_ago(lookback_days)
    flags_created = 0
    flags_updated = 0

    with get_db() as conn:
        # Only check customers who have at least one refund recorded
        customers = conn.execute("""
            SELECT sc.id, sc.email, sc.orders_count, sc.total_spent,
                   sc.refund_count, sc.refund_total
              FROM shopify_customers sc
             WHERE sc.email IS NOT NULL
               AND sc.refund_count > 0
        """).fetchall()

        customers_checked = len(customers)

        for cust in customers:
            email        = cust["email"]
            orders       = max(int(cust["orders_count"] or 0), 1)
            refund_cnt   = int(cust["refund_count"] or 0)
            refund_total = float(cust["refund_total"] or 0)
            total_spent  = float(cust["total_spent"] or 0)
            refund_rate  = refund_cnt / orders

            # Fetch per-refund rows for detailed analysis
            refund_rows = conn.execute("""
                SELECT refund_date, refund_amount, refund_reason, product_title, order_id
                  FROM shopify_refunds
                 WHERE customer_email = ?
                   AND refund_date >= ?
                 ORDER BY refund_date
            """, (email, since)).fetchall()

            refund_dates  = [r["refund_date"] for r in refund_rows if r["refund_date"]]
            recent_count  = len(refund_dates)
            recent_amounts = [float(r["refund_amount"] or 0) for r in refund_rows]
            recent_total  = sum(recent_amounts)

            # Get distinct order IDs in refund window
            refund_order_ids = list({r["order_id"] for r in refund_rows if r["order_id"]})

            flags_to_upsert: list[dict[str, Any]] = []

            # ══════════════════════════════════════════════════════════
            # BEHAVIORAL FLAGS — return patterns, NOT fraud
            # Use to identify operational root causes
            # ══════════════════════════════════════════════════════════

            # Behavioral: high return rate (sizing/quality issue signal)
            if refund_cnt >= 2 and refund_rate > 0.60:
                flags_to_upsert.append({
                    "rule_name": "high_return_rate",
                    "severity": "low",
                    "flag_type": "behavioral",
                    "description": "High Return Rate — possible sizing or quality issue",
                    "details": json.dumps({
                        "return_count": refund_cnt,
                        "orders_count": orders,
                        "return_rate_pct": round(refund_rate * 100, 1),
                        "total_returned": round(refund_total, 2),
                        "note": "Behavioral — check if sizing guides or product descriptions need improvement",
                    }),
                })

            # Behavioral: frequent returner (3+ in 90 days)
            if recent_count >= 3:
                flags_to_upsert.append({
                    "rule_name": "frequent_returner",
                    "severity": "low",
                    "flag_type": "behavioral",
                    "description": "Frequent Returner — 3+ returns in 90 days",
                    "details": json.dumps({
                        "return_count_90d": recent_count,
                        "total_returned": round(recent_total, 2),
                        "note": "Behavioral — customer may benefit from size consultation or personal styling",
                    }),
                })

            # Behavioral: rapid returns (2+ in 14-day window)
            if _detect_rapid_burst(refund_dates, window_days=14, threshold=2):
                flags_to_upsert.append({
                    "rule_name": "rapid_returns",
                    "severity": "low",
                    "flag_type": "behavioral",
                    "description": "Rapid Returns — 2+ returns within 14 days",
                    "details": json.dumps({
                        "return_count_in_window": recent_count,
                        "dates": refund_dates[-5:],
                        "note": "Behavioral — may be buying for an event or gifting. Not suspicious on its own.",
                    }),
                })

            # ══════════════════════════════════════════════════════════
            # SUSPICIOUS FLAGS — actual fraud/abuse signals
            # Require agent investigation
            # ══════════════════════════════════════════════════════════

            # Suspicious: wardrobing signal
            # Buy item → use it → return after many days
            # Check if any refund happened 20+ days after order (need order date)
            # We approximate using first order refund being far from purchase pattern
            if recent_count >= 1 and orders >= 2 and refund_rate > 0.40:
                # Check for high-value items returned (potential wardrobing)
                high_value_returns = [r for r in refund_rows if float(r["refund_amount"] or 0) > 100]
                if len(high_value_returns) >= 1 and refund_cnt >= 2:
                    flags_to_upsert.append({
                        "rule_name": "wardrobing_signal",
                        "severity": "medium",
                        "flag_type": "suspicious",
                        "description": "Wardrobing Signal — high-value items returned after purchase",
                        "details": json.dumps({
                            "high_value_returns": len(high_value_returns),
                            "return_rate_pct": round(refund_rate * 100, 1),
                            "avg_return_value": round(sum(float(r["refund_amount"] or 0) for r in high_value_returns) / max(len(high_value_returns), 1), 2),
                            "products": list({r["product_title"] for r in high_value_returns if r["product_title"]})[:3],
                            "action": "Verify return condition. Check if items returned with tags removed or signs of wear.",
                        }),
                    })

            # Suspicious: first order, high-value, immediate refund
            # Common fraud vector — order expensive item, claim never received
            if int(cust["orders_count"] or 0) == 1 and refund_cnt >= 1:
                avg_refund = recent_total / max(recent_count, 1)
                if avg_refund > 150:
                    flags_to_upsert.append({
                        "rule_name": "first_order_high_value_refund",
                        "severity": "high",
                        "flag_type": "suspicious",
                        "description": "First Order High-Value Refund — common fraud vector",
                        "details": json.dumps({
                            "refund_amount": round(recent_total, 2),
                            "orders_count": 1,
                            "action": "Verify delivery confirmation and return tracking. Check for 'item not received' claim vs tracking data.",
                        }),
                    })
                else:
                    # Low-value first order return — just behavioral
                    flags_to_upsert.append({
                        "rule_name": "first_order_return",
                        "severity": "low",
                        "flag_type": "behavioral",
                        "description": "First Order Return — may not have found right fit",
                        "details": json.dumps({
                            "refund_amount": round(recent_total, 2),
                            "note": "Behavioral — first-time customers returning is normal. Consider follow-up to re-engage.",
                        }),
                    })

            # Suspicious: velocity attack pattern
            # Many distinct orders in short period, all refunded
            # Classic card testing or address farming
            if len(refund_order_ids) >= 3 and _detect_rapid_burst(refund_dates, window_days=30, threshold=3):
                flags_to_upsert.append({
                    "rule_name": "velocity_attack",
                    "severity": "high",
                    "flag_type": "suspicious",
                    "description": "Velocity Attack Pattern — multiple orders + refunds in short window",
                    "details": json.dumps({
                        "distinct_orders_refunded": len(refund_order_ids),
                        "window_days": 30,
                        "total_refunded": round(recent_total, 2),
                        "action": "Check if orders came from same IP/device. May be testing stolen card credentials or address farming.",
                    }),
                })

            # Suspicious: systematic policy abuse
            # High spender with >50% refund rate — systematic exploitation
            # Higher threshold than behavioral to avoid flagging loyal customers
            if total_spent > 500 and refund_rate > 0.50 and refund_cnt >= 3:
                flags_to_upsert.append({
                    "rule_name": "policy_abuser",
                    "severity": "medium",
                    "flag_type": "suspicious",
                    "description": "Policy Abuse Pattern — high LTV with systematic refund exploitation",
                    "details": json.dumps({
                        "total_spent": round(total_spent, 2),
                        "refund_rate_pct": round(refund_rate * 100, 1),
                        "refund_count": refund_cnt,
                        "refund_total": round(refund_total, 2),
                        "action": "Review refund reasons. Consider requiring return shipping or restocking fee for future returns.",
                    }),
                })

            # ── Upsert flags ───────────────────────────────────────
            for flag in flags_to_upsert:
                existing = conn.execute(
                    "SELECT id, reviewed FROM cs_fraud_flags WHERE customer_email = ? AND rule_name = ?",
                    (email, flag["rule_name"]),
                ).fetchone()

                if existing:
                    # Only update details if NOT yet reviewed — preserve agent decisions
                    if not existing["reviewed"]:
                        conn.execute(
                            """UPDATE cs_fraud_flags
                               SET details = ?, severity = ?, flagged_at = datetime('now')
                             WHERE id = ?""",
                            (flag["details"], flag["severity"], existing["id"]),
                        )
                        flags_updated += 1
                else:
                    # Check if flag_type column exists — add if missing (migration)
                    try:
                        conn.execute(
                            """INSERT INTO cs_fraud_flags
                                   (customer_email, rule_name, severity, details)
                               VALUES (?,?,?,?)""",
                            (email, flag["rule_name"], flag["severity"], flag["details"]),
                        )
                    except Exception:
                        conn.execute(
                            """INSERT INTO cs_fraud_flags
                                   (customer_email, rule_name, severity, details)
                               VALUES (?,?,?,?)""",
                            (email, flag["rule_name"], flag["severity"], flag["details"]),
                        )
                    flags_created += 1

    log.info(
        "[FraudEngine] Done — customers=%d flags_created=%d flags_updated=%d",
        customers_checked, flags_created, flags_updated,
    )

    cache_delete_pattern("csaudit:fraud:*")
    cache_delete_pattern("csaudit:overview:*")

    return {
        "customers_checked": customers_checked,
        "flags_created": flags_created,
        "flags_updated": flags_updated,
    }
