"""
AI Token & Cost Monitoring — tracks all Anthropic API calls with real-time cost reporting.

Logs every AI call to:
  1. Terminal (real-time) — shows model, tokens, cost, and context
  2. SQLite (ai_usage_log table) — persistent audit trail for analysis

Cost calculation uses per-model pricing from config.py. Update AI_COST_* env
vars when Anthropic changes pricing.

Usage:
    from services.ai_monitor import track_ai_call

    # Wrap your Anthropic API call:
    response = client.messages.create(...)
    track_ai_call(
        service="customer_service_ai",
        operation="analyze_tickets",
        model=response.model,
        input_tokens=response.usage.input_tokens,
        output_tokens=response.usage.output_tokens,
        cache_read_tokens=getattr(response.usage, "cache_read_input_tokens", 0),
        cache_creation_tokens=getattr(response.usage, "cache_creation_input_tokens", 0),
        context={"window_days": 30, "ticket_count": 150}
    )
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from config import settings
from database import get_db


# ── Model pricing (USD per 1M tokens) ────────────────────────
# Updated 2025-01 — check https://www.anthropic.com/pricing for latest.
# Prices are per 1M tokens. Cache reads are 10% of input price.

_MODEL_PRICING = {
    "gpt-4o-mini": {
        "input": 0.15,
        "output": 0.60,
        "cache_read": 0.075,      # 50% discount for cached input
        "cache_creation": 0.15,
    },
    "gpt-4o": {
        "input": 2.50,
        "output": 10.00,
        "cache_read": 1.25,       # 50% discount for cached input
        "cache_creation": 2.50,
    },
    "claude-haiku-4-5": {
        "input": 0.80,
        "output": 4.00,
        "cache_read": 0.08,      # 10% of input
        "cache_creation": 1.00,  # 1.25x input
    },
    "claude-opus-4-7": {
        "input": 15.00,
        "output": 75.00,
        "cache_read": 1.50,
        "cache_creation": 18.75,
    },
    "claude-sonnet-4": {
        "input": 3.00,
        "output": 15.00,
        "cache_read": 0.30,
        "cache_creation": 3.75,
    },
    # Fallback for unknown models — use gpt-4o-mini pricing as conservative estimate
    "_default": {
        "input": 0.15,
        "output": 0.60,
        "cache_read": 0.075,
        "cache_creation": 0.15,
    },
}


def _get_pricing(model: str) -> dict[str, float]:
    """Return pricing dict for a model, or default if unknown."""
    # Normalize model name — Anthropic returns full version strings like
    # "claude-haiku-4-5-20250514" but we store base names in the pricing table.
    for base_name in _MODEL_PRICING:
        if base_name in model:
            return _MODEL_PRICING[base_name]
    return _MODEL_PRICING["_default"]


def calculate_cost(
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int = 0,
    cache_creation_tokens: int = 0,
) -> dict[str, float]:
    """
    Calculate cost breakdown for an AI call.

    Returns:
        {
            "input_cost": float,
            "output_cost": float,
            "cache_read_cost": float,
            "cache_creation_cost": float,
            "total_cost": float,
        }
    """
    pricing = _get_pricing(model)
    input_cost = (input_tokens / 1_000_000) * pricing["input"]
    output_cost = (output_tokens / 1_000_000) * pricing["output"]
    cache_read_cost = (cache_read_tokens / 1_000_000) * pricing["cache_read"]
    cache_creation_cost = (cache_creation_tokens / 1_000_000) * pricing["cache_creation"]
    total = input_cost + output_cost + cache_read_cost + cache_creation_cost

    return {
        "input_cost": round(input_cost, 6),
        "output_cost": round(output_cost, 6),
        "cache_read_cost": round(cache_read_cost, 6),
        "cache_creation_cost": round(cache_creation_cost, 6),
        "total_cost": round(total, 6),
    }


def track_ai_call(
    service: str,
    operation: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int = 0,
    cache_creation_tokens: int = 0,
    context: dict[str, Any] | None = None,
    cost_override_usd: float | None = None,
    cost_source: str | None = None,
) -> None:
    """
    Log an AI API call to terminal and database.

    Args:
        service: Service name (e.g., "customer_service_ai", "ai_insights")
        operation: Operation name (e.g., "analyze_tickets", "generate_blog_insights")
        model: Model used (e.g., "claude-haiku-4-5")
        input_tokens: Input tokens consumed
        output_tokens: Output tokens consumed
        cache_read_tokens: Prompt cache read tokens (optional)
        cache_creation_tokens: Prompt cache creation tokens (optional)
        context: Additional context dict (e.g., {"window_days": 30, "ticket_count": 150})
    """
    costs = calculate_cost(
        model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens
    )
    if cost_override_usd is not None:
        costs = {
            "input_cost": 0.0,
            "output_cost": 0.0,
            "cache_read_cost": 0.0,
            "cache_creation_cost": 0.0,
            "total_cost": round(max(0.0, float(cost_override_usd)), 6),
        }
    total_tokens = input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens
    log_context = {**(context or {})}
    if cost_source:
        log_context["cost_source"] = cost_source

    # Terminal log — real-time visibility
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    print(f"\n{'='*80}")
    print(f"[AI Monitor] {timestamp}")
    print(f"{'='*80}")
    print(f"Service:    {service}.{operation}")
    print(f"Model:      {model}")
    print(f"Tokens:     {input_tokens:,} in | {output_tokens:,} out | {total_tokens:,} total")
    if cache_read_tokens > 0:
        print(f"Cache:      {cache_read_tokens:,} read | {cache_creation_tokens:,} created")
    if cost_source == "unavailable":
        print("Cost:       unavailable (stored as $0.000000; see context)")
    else:
        print(f"Cost:       ${costs['total_cost']:.6f} USD")
    print(f"  ├─ Input:          ${costs['input_cost']:.6f}")
    print(f"  ├─ Output:         ${costs['output_cost']:.6f}")
    if cache_read_tokens > 0 or cache_creation_tokens > 0:
        print(f"  ├─ Cache Read:     ${costs['cache_read_cost']:.6f}")
        print(f"  └─ Cache Creation: ${costs['cache_creation_cost']:.6f}")
    if log_context:
        print(f"Context:    {json.dumps(log_context, default=str)}")
    print(f"{'='*80}\n")

    # Database log — persistent audit trail
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO ai_usage_log (
                service, operation, model,
                input_tokens, output_tokens,
                cache_read_tokens, cache_creation_tokens,
                total_tokens, total_cost_usd, context
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                service,
                operation,
                model,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_creation_tokens,
                total_tokens,
                costs["total_cost"],
                json.dumps(log_context, default=str),
            ),
        )


def get_usage_summary(
    days: int | None = None,
    service: str | None = None,
) -> dict[str, Any]:
    """
    Get AI usage summary for the last N days (or all-time if days=None).

    Args:
        days: Number of days to look back (None = all-time)
        service: Filter by service name (None = all services)

    Returns:
        {
            "total_calls": int,
            "total_tokens": int,
            "total_cost_usd": float,
            "by_service": [{"service": str, "calls": int, "tokens": int, "cost": float}],
            "by_model": [{"model": str, "calls": int, "tokens": int, "cost": float}],
            "by_operation": [{"operation": str, "calls": int, "tokens": int, "cost": float}],
            "recent_calls": [{"timestamp": str, "service": str, "operation": str, ...}],
        }
    """
    where_clauses = []
    params = []

    if days is not None:
        where_clauses.append("timestamp >= datetime('now', ?)")
        params.append(f"-{days} days")

    if service:
        where_clauses.append("service = ?")
        params.append(service)

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    with get_db() as conn:
        # Overall totals
        totals = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total_calls,
                SUM(total_tokens) AS total_tokens,
                SUM(total_cost_usd) AS total_cost_usd
            FROM ai_usage_log
            {where_sql}
            """,
            params,
        ).fetchone()

        # By service
        by_service = conn.execute(
            f"""
            SELECT
                service,
                COUNT(*) AS calls,
                SUM(total_tokens) AS tokens,
                SUM(total_cost_usd) AS cost
            FROM ai_usage_log
            {where_sql}
            GROUP BY service
            ORDER BY cost DESC
            """,
            params,
        ).fetchall()

        # By model
        by_model = conn.execute(
            f"""
            SELECT
                model,
                COUNT(*) AS calls,
                SUM(total_tokens) AS tokens,
                SUM(total_cost_usd) AS cost
            FROM ai_usage_log
            {where_sql}
            GROUP BY model
            ORDER BY cost DESC
            """,
            params,
        ).fetchall()

        # By operation
        by_operation = conn.execute(
            f"""
            SELECT
                service || '.' || operation AS operation,
                COUNT(*) AS calls,
                SUM(total_tokens) AS tokens,
                SUM(total_cost_usd) AS cost
            FROM ai_usage_log
            {where_sql}
            GROUP BY service, operation
            ORDER BY cost DESC
            """,
            params,
        ).fetchall()

        # Recent calls (last 20)
        recent = conn.execute(
            f"""
            SELECT
                timestamp, service, operation, model,
                total_tokens, total_cost_usd, context
            FROM ai_usage_log
            {where_sql}
            ORDER BY id DESC
            LIMIT 20
            """,
            params,
        ).fetchall()

    return {
        "total_calls": totals["total_calls"] or 0,
        "total_tokens": totals["total_tokens"] or 0,
        "total_cost_usd": round(totals["total_cost_usd"] or 0, 6),
        "by_service": [dict(r) for r in by_service],
        "by_model": [dict(r) for r in by_model],
        "by_operation": [dict(r) for r in by_operation],
        "recent_calls": [dict(r) for r in recent],
    }
