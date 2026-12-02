"""
AI Token Cost Monitor — logs every AI call to terminal and app.db.

Usage (in any service):
    from ai_monitor import log_ai_call
    log_ai_call(
        feature="cs_insights",
        model="claude-haiku-4-5",
        input_tokens=1200,
        output_tokens=800,
        context="30-day window, 450 tickets aggregated",
    )

Terminal output example:
    [AI] cs_insights | claude-haiku-4-5 | in=1,200 out=800 | $0.000960+$0.003200=$0.004160 | 30-day window, 450 tickets aggregated

DB table: ai_usage_log — queryable for cost reports.
"""
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from config import settings

# ── Pricing table (per 1M tokens, USD) ───────────────────────
# Update these when model pricing changes.
_PRICING: dict[str, tuple[float, float]] = {
    # model_name: (input_per_1M, output_per_1M)
    "claude-haiku-4-5":          (0.80,   4.00),
    "claude-haiku-3-5":          (0.80,   4.00),
    "claude-3-haiku-20240307":   (0.25,   1.25),
    "claude-opus-4-7":           (15.00,  75.00),
    "claude-opus-4-5":           (15.00,  75.00),
    "claude-3-opus-20240229":    (15.00,  75.00),
    "claude-sonnet-4-5":         (3.00,   15.00),
    "claude-3-5-sonnet-20241022":(3.00,   15.00),
    "gpt-4o":                    (2.50,   10.00),
    "gpt-4o-mini":               (0.15,   0.60),
    "gpt-4-turbo":               (10.00,  30.00),
}

_DEFAULT_PRICING = (
    settings.AI_COST_INPUT_PER_1M,
    settings.AI_COST_OUTPUT_PER_1M,
)


def _get_pricing(model: str) -> tuple[float, float]:
    """Return (input_per_1M, output_per_1M) for a model. Falls back to config defaults."""
    for key, prices in _PRICING.items():
        if key in model.lower():
            return prices
    return _DEFAULT_PRICING


def _ensure_table():
    """Create ai_usage_log table if it doesn't exist."""
    db_path = settings.DB_PATH
    if not Path(db_path).exists():
        return
    conn = sqlite3.connect(db_path)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS ai_usage_log (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            ts            TEXT DEFAULT (datetime('now')),
            feature       TEXT NOT NULL,
            model         TEXT NOT NULL,
            input_tokens  INTEGER DEFAULT 0,
            output_tokens INTEGER DEFAULT 0,
            cost_usd      REAL DEFAULT 0,
            context       TEXT,
            duration_ms   INTEGER
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_aul_ts      ON ai_usage_log(ts)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_aul_feature ON ai_usage_log(feature)")
    conn.commit()
    conn.close()


_table_ensured = False


def log_ai_call(
    feature: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    context: str = "",
    duration_ms: int | None = None,
):
    """
    Log an AI call to terminal + app.db.

    feature: short identifier, e.g. 'cs_insights', 'content_review', 'blog_insights'
    model:   model name returned by the API
    context: human-readable note (e.g. '30d window, 450 tickets')
    """
    global _table_ensured
    if not _table_ensured:
        _ensure_table()
        _table_ensured = True

    in_per_1m, out_per_1m = _get_pricing(model)
    cost_in  = (input_tokens  / 1_000_000) * in_per_1m
    cost_out = (output_tokens / 1_000_000) * out_per_1m
    cost_total = cost_in + cost_out

    # ── Terminal log ──────────────────────────────────────────
    ts = datetime.now(timezone.utc).strftime("%H:%M:%S")
    dur_str = f" | {duration_ms}ms" if duration_ms is not None else ""
    ctx_str = f" | {context}" if context else ""
    print(
        f"[AI] {ts} | {feature:<22} | {model:<28} | "
        f"in={input_tokens:>7,} out={output_tokens:>6,} | "
        f"${cost_in:.6f}+${cost_out:.6f}=${cost_total:.6f}{dur_str}{ctx_str}"
    )

    # ── DB log ────────────────────────────────────────────────
    try:
        db_path = settings.DB_PATH
        if Path(db_path).exists():
            conn = sqlite3.connect(db_path)
            conn.execute(
                """
                INSERT INTO ai_usage_log
                    (feature, model, input_tokens, output_tokens, cost_usd, context, duration_ms)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (feature, model, input_tokens, output_tokens, round(cost_total, 8), context, duration_ms),
            )
            conn.commit()
            conn.close()
    except Exception as e:
        print(f"[AI] ⚠ Failed to write usage log: {e}")


def get_usage_summary(days: int = 30) -> dict:
    """
    Return cost summary for the last N days.
    Called by /api/admin/ai-usage endpoint.
    """
    try:
        conn = sqlite3.connect(settings.DB_PATH)
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT feature,
                   COUNT(*)            AS calls,
                   SUM(input_tokens)   AS total_input,
                   SUM(output_tokens)  AS total_output,
                   SUM(cost_usd)       AS total_cost,
                   MAX(ts)             AS last_call
              FROM ai_usage_log
             WHERE ts >= datetime('now', ?)
             GROUP BY feature
             ORDER BY total_cost DESC
            """,
            (f"-{days} days",),
        ).fetchall()

        total_row = conn.execute(
            """
            SELECT COUNT(*) AS calls, SUM(cost_usd) AS total_cost,
                   SUM(input_tokens) AS total_input, SUM(output_tokens) AS total_output
              FROM ai_usage_log
             WHERE ts >= datetime('now', ?)
            """,
            (f"-{days} days",),
        ).fetchone()
        conn.close()

        return {
            "window_days": days,
            "total_calls": total_row["calls"] or 0,
            "total_cost_usd": round(total_row["total_cost"] or 0, 6),
            "total_input_tokens": total_row["total_input"] or 0,
            "total_output_tokens": total_row["total_output"] or 0,
            "by_feature": [dict(r) for r in rows],
        }
    except Exception as e:
        return {"error": str(e)}
