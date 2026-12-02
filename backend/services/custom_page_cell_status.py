import re
from typing import Any, Dict, List, Optional

# Positive / Green tokens
GREEN_EXACT = {
    "active", "activated", "approved", "available", "completed", "complete",
    "success", "succeeded", "successful", "synced", "healthy", "passed", "pass",
    "yes", "true", "in stock", "in_stock", "instock", "live", "published",
    "resolved", "done", "verified", "ready", "green", "delivered", "shipped"
}

# In-middle / Yellow tokens
YELLOW_EXACT = {
    "pending", "partial", "partially synced", "partially_synced", "in progress",
    "in_progress", "inprogress", "processing", "review", "in review", "in_review",
    "under review", "medium", "draft", "warning", "on hold", "on_hold", "hold",
    "waiting", "needs attention", "attention", "queued", "scheduled", "paused",
    "investigating", "yellow", "amber", "orange", "transit", "in transit"
}

# Negative / Red tokens
RED_EXACT = {
    "inactive", "disapproved", "critical", "failed", "failure", "error",
    "mismatch", "mismatched", "missing", "data not synced", "not synced",
    "not_synced", "unsynced", "blocked", "no", "false", "out of stock",
    "out_of_stock", "outofstock", "red", "rejected", "disabled", "cancelled",
    "canceled", "unassigned", "delayed", "unverified", "returned", "undelivered"
}

# Regex patterns for multi-word or compound phrases
RE_RED = re.compile(
    r"\b(fail(ed|ure)?|not\s*sync(ed)?|un\s*sync(ed)?|data\s*not\s*sync(ed)?|"
    r"miss(ing)?|mismatch(ed)?|err(or)?|reject(ed)?|disapprov(ed)?|inactiv(e|ated)|"
    r"cancel(l?ed)?|out\s*of\s*stock|blocked|critical)\b",
    re.IGNORECASE,
)

RE_GREEN = re.compile(
    r"\b(success(ful|fully|ed)?|succeed(ed)?|complet(e|ed)?|activat(e|ed)|"
    r"sync(ed)?|publish(ed)?|live|pass(ed)?|approv(ed)?|in\s*stock|resolv(ed)?|done|verified)\b",
    re.IGNORECASE,
)

RE_YELLOW = re.compile(
    r"\b(pend(ing)?|in\s*progress|process(ing)?|review(ed)?|under\s*review|"
    r"part(ial|ially)?(\s*sync(ed)?)?|draft|hold|wait(ing)?|attention|queue(d)?|schedul(ed)?|pause(d)?)\b",
    re.IGNORECASE,
)


def classify_cell_tone(value: Any, header: Optional[str] = None) -> Optional[str]:
    """
    Evaluates a cell value into 'green', 'yellow', or 'red' based on status meanings.
    Returns None if the value does not represent a status tone.
    """
    if value is None:
        return None

    # Booleans
    if isinstance(value, bool):
        return "green" if value else "red"

    text = str(value).strip()
    if not text or len(text) > 80:
        return None

    # Avoid coloring purely numerical metrics, URLs, emails, dates unless header strongly indicates status
    if re.match(r"^https?://", text, re.I) or re.match(r"^[\w\.-]+@[\w\.-]+\.\w+", text):
        return None

    # Number with currency / percentage shouldn't be status unless it's a trend
    if re.match(r"^[$€£¥₹]?\s*-?\d+([.,]\d+)?\s*%?$", text) and not (header and re.search(r"status|condition|state", header, re.I)):
        return None

    normalized = re.sub(r"[\s\-_]+", " ", text.lower().strip(" .!?:;,'\""))

    # 1. Exact match check (highest accuracy)
    if normalized in RED_EXACT:
        return "red"
    if normalized in GREEN_EXACT:
        return "green"
    if normalized in YELLOW_EXACT:
        return "yellow"

    # 2. Check phrase patterns - check red first (e.g. "not synced" contains "sync", must be red!)
    if RE_RED.search(normalized):
        return "red"
    if RE_YELLOW.search(normalized):
        return "yellow"
    if RE_GREEN.search(normalized):
        return "green"

    return None


def annotate_rows_with_cell_tones(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Annotates each row dictionary in-place with `_cell_tones` containing
    column-to-tone mappings for any matching cells.
    """
    for row in rows:
        tones: Dict[str, str] = {}
        for col, val in row.items():
            if not col.startswith("_"):
                tone = classify_cell_tone(val, col)
                if tone:
                    tones[col] = tone
        if tones:
            row["_cell_tones"] = tones
    return rows

