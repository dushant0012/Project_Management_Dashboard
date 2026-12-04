"""Customer Service: who's waiting, what they write about, and what makes them return.

Data on this computer:
- Freshdesk tickets (`freshdesk_tickets`, synced by the dashboard): open
  tickets, topics, mailboxes, first-reply times. Freshdesk's own category is
  empty, so topics come from the subject (`_topic`).
- REDO return reasons (`redo_return_reasons`): reasons and the styles behind them.
- The Customer Service Communication board (snapshot in v2/data/cs_board.json
  and cs_workspace.json): access the bot needs, open questions, skills.

Quo texts/calls, Reviews.io, Faire/FashionGo messages and chat are not in the
dashboard yet (see docs/rebuild/DEVELOPER_QUESTIONS.md).
"""

from __future__ import annotations

import json
import re
import statistics
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any

from database import get_db
from v2 import live
from v2.contract import Field, Source, row

PAGE = "customer-service"
_DATA = Path(__file__).resolve().parent.parent / "data"

MAILBOX = {
    "info@thedressoutlet.com": "TDO", "hello@thedressoutlet.co.uk": "UK",
    "sales@wholesaledressoutlet.com": "WDO", "sales@koscouture.com": "KOS", "hello@koscouture.com": "KOS",
    "sales@immediateapparel.com": "IA", "sales@dylandavids.com": "Dylan & Davids",
}
STORES = ["TDO", "UK", "WDO", "KOS", "IA", "Dylan & Davids", "All"]

# Order matters: the first match wins.
TOPICS: list[tuple[str, str, str]] = [
    ("chat", "Live chat escalations", r"live chat escalation"),
    ("noise", "Noise (notifications, pitches, receipts)", r"receipt|newsletter|introduc|opportunit|partnership|webinar|unsubscribe|added your video|posted:|birthday|black friday finds|explore our|invitation|still updating|seo |backlink|guest post|chat data|reminders for|freight forward|supply -|streetwear|catalog manually|you received \$|payout|statement|invoice from|verify your|security alert|sign-in|password|automatic reply|out of office|notification of (exemption|rank)|funds successfully|authentication required|action required|\\[action required\\]|black friday|ready goods|stats|styling (ideas|content)|your recording|advertising|proposal|new arrivals|this week's new|we found you|most-purchased|ha llegado|support inbox|about thedressoutlet|claim|multibrand|golden goose|fendi|new balance"),
    ("marketplace", "Marketplace orders & messages", r"faire|fashiongo|max retail|new wholesale order|order #\w+ with .+ updated|approve order|orderly|joor|order notification|shipment needed|reminder to ship"),
    ("returns", "Returns, refunds & exchanges", r"return|refund|exchange|rma|store credit"),
    ("payment", "Payment problems", r"transaction error|payment|card (was )?declined|chargeback|dispute|expires within"),
    ("shipping", "Where is my order / shipping", r"where is|follow-up: your order|tracking|track|shipping|shipped|delivery|deliver|usps|ups |fedex|dhl|label|delay|arriv|package"),
    ("change", "Cancel or change an order", r"cancel|change (my|the|order)|address|wrong size ordered|modify"),
    ("product", "Size, fit & product questions", r"size|fit|measure|colou?r|fabric|length|stock|available|availability|restock|alteration|custom"),
    ("damaged", "Damaged or wrong item", r"damag|defect|broken|stain|wrong item|incorrect|missing item|torn|ripped"),
    ("wholesale", "Wholesale accounts & inventory", r"wholesale|inventory|line ?sheet|minimum order|bulk|price list|reseller|boutique|whatsapp"),
    ("review", "Reviews", r"review|rating"),
    ("message", "Customer messages (not sorted)", r"new customer message|ticket re-opened|^re:|message from|contact form|inquiry|question"),
]
TOPIC_LABEL = dict((k, l) for k, l, _ in TOPICS) | {"other": "Other"}
_TOPIC_RE = [(k, re.compile(p, re.I)) for k, _, p in TOPICS]

# Who decides: money and order changes wait for Frank (board rule).
FRANK = {"returns", "payment", "change", "damaged"}
TOPIC_FIX: dict[str, list[str]] = {
    "shipping": ["Look the order up in ShipStation and Shopify.", "Reply with the tracking link and a realistic date, signed Michelle.", "If it is late, tell the customer why and what we're doing; add a timeline note."],
    "returns": ["Check the order date and the return policy.", "Offer an alternative or exchange first (fixed rule).", "Prepare the refund or return label and send it to Frank for approval."],
    "payment": ["Check the order's payment status in Shopify.", "Tell the customer exactly what failed and how to pay again.", "Anything involving a charge or refund goes to Frank."],
    "change": ["Check whether the order has shipped (no changes after shipping).", "Prepare the change and send it to Frank for approval.", "Confirm with the customer once Frank says yes."],
    "product": ["Answer from the size chart and the product page; never guess a measurement.", "Suggest the right size from the measurements the customer gave.", "If out of stock, offer 2–3 alternatives in stock in their size."],
    "damaged": ["Ask for photos of the item and the label.", "Offer a replacement or alternative first.", "Prepare the refund or return label for Frank's approval."],
    "wholesale": ["Hand it to the Wholesale team (Carol).", "Send the line sheet and terms from the knowledge base."],
    "marketplace": ["Answer in the marketplace portal (Faire / FashionGo).", "Approve or decline the order there; tell Carol about anything unusual."],
    "message": ["Open the ticket and read the customer's message.", "Reply from the knowledge base, signed Michelle.", "Set the right topic so it's counted correctly."],
    "review": ["Thank the customer; for a low rating, offer to help and move it to a ticket."],
    "chat": ["Open the chat transcript and reply by email, signed Michelle.", "Answer from the knowledge base; money and order changes go to Frank."],
    "noise": ["Close it, and add the sender to the Freshdesk noise rule."],
    "other": ["Read it, answer or route it, and set its topic."],
}


def _topic(subject: str) -> str:
    s = subject or ""
    for k, rx in _TOPIC_RE:
        if rx.search(s):
            return k
    return "other"


def _store(email: str) -> str:
    return MAILBOX.get((email or "").lower(), "Other")


def _parse(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _style(sku: str) -> str:
    parts = (sku or "").split("-")
    if parts and parts[0].upper() in ("D", "S") and len(parts) > 1:
        return f"{parts[0]}-{parts[1]}"
    return parts[0].strip() if parts else ""


def _median(xs: list[float]) -> float | None:
    return round(statistics.median(xs), 1) if xs else None


@lru_cache(maxsize=1)
def _board() -> dict[str, Any]:
    try:
        return json.loads((_DATA / "cs_board.json").read_text())
    except (OSError, ValueError):
        return {"access": [], "questions": [], "kb_count": 0}


def workspace(**_: Any) -> dict[str, Any]:
    try:
        data = json.loads((_DATA / "cs_workspace.json").read_text())
    except (OSError, ValueError):
        return {}
    data.pop("_about", None)
    return data


FIELDS = [
    Field("name", "What"),
    Field("store", "Store", "status"),
    Field("topic", "Topic", "status"),
    Field("state", "State", "status"),
    Field("tickets", "Tickets", "number", "sum", description="Tickets created in the date range."),
    Field("share", "Share", "percent", description="Share of all tickets in the range."),
    Field("first_reply_h", "First reply (h)", "number", description="Median hours to the first reply."),
    Field("resolve_h", "Resolved in (h)", "number", description="Median hours to resolve."),
    Field("open", "Open now", "number", "sum", description="Open or pending right now."),
    Field("waiting_h", "Waiting (h)", "number", description="Hours since the customer wrote, with no reply yet."),
    Field("age_d", "Age (days)", "number"),
    Field("returns", "Returns", "number", "sum", description="Return items in the range (REDO)."),
    Field("style_returns", "Returns (style)", "number", description="Return items for this style in the range."),
    Field("box_tickets", "Mailbox tickets", "number", description="Tickets to this mailbox in the range."),
    Field("box_open", "Mailbox open", "number", description="Open or pending in this mailbox now."),
    Field("too_small", "Too small", "number", "sum"),
    Field("too_big", "Too big", "number", "sum"),
    Field("agent", "Agent"),
    Field("who", "Who decides", "status"),
    Field("created", "Created", "date"),
]


def _range(start: str | None, end: str | None, latest: date) -> tuple[str, str]:
    if start and end:
        return start, end
    e = latest
    return (e - timedelta(days=29)).isoformat(), e.isoformat()


def load(start: str | None = None, end: str | None = None, sample: bool = False, **_: Any) -> dict[str, Any]:
    with get_db() as db:
        latest_t = db.execute("SELECT MAX(created_at) FROM freshdesk_tickets").fetchone()[0]
        latest = (_parse(latest_t) or datetime.now(timezone.utc)).date()
        start, end = _range(start, end, latest)
        end_x = (date.fromisoformat(end) + timedelta(days=1)).isoformat()
        tickets = [dict(r) for r in db.execute(
            "SELECT id, subject, status, priority, support_email, group_name, agent_name, created_at, first_responded_at, resolved_at, "
            "first_response_secs, resolution_secs, escalated FROM freshdesk_tickets WHERE created_at >= ? AND created_at < ?", (start, end_x))]
        open_t = [dict(r) for r in db.execute(
            "SELECT id, subject, status, priority, support_email, group_name, agent_name, created_at, updated_at, first_responded_at, escalated "
            "FROM freshdesk_tickets WHERE status IN (2, 3) ORDER BY created_at")]
        returns = [dict(r) for r in db.execute(
            "SELECT sku, reason, created_at FROM redo_return_reasons WHERE created_at >= ? AND created_at < ?", (start, end_x))]

    # Fresh from Redo: returns changed since the newest stored one (empty until Redo has newer ones).
    newest = max((r["created_at"] or "" for r in returns), default="")[:10]
    if newest:
        seen = {(r["sku"], (r["created_at"] or "")[:19]) for r in returns}
        for r in live.redo_returns(newest)[0]:
            if start <= r["created_at"] < end_x and (r["sku"], r["created_at"][:19]) not in seen:
                returns.append({"sku": r["sku"], "reason": r["reason"], "created_at": r["created_at"]})

    # Fresh from Freshdesk: tickets changed since the newest stored one replace/extend the stored rows.
    fresh, live_info = live.freshdesk_changes()
    if fresh:
        tickets = live.merge_by_id(tickets, [t for t in fresh if start <= (t.get("created_at") or "") < end_x])
        open_t = sorted(live.merge_by_id([t for t in open_t if True], [t for t in fresh if t.get("status") in (2, 3)]), key=lambda t: t["created_at"])
        open_t = [t for t in open_t if not any(f["id"] == t["id"] and f.get("status") not in (2, 3) for f in fresh)]

    now = datetime.now(timezone.utc)
    rows: list[dict[str, Any]] = []
    total = len(tickets) or 1

    # ── Who's waiting: open and pending tickets ──
    for t in open_t:
        created = _parse(t["created_at"])
        topic = _topic(t["subject"])
        age_d = (now - created).days if created else None
        waiting = round((now - created).total_seconds() / 3600, 1) if created and not t["first_responded_at"] else None
        findings = []
        if topic != "noise":
            fix = TOPIC_FIX.get(topic, TOPIC_FIX["other"])
            human = "Frank approves any refund, cancellation, order change, charge or discount." if topic in FRANK else ""
            if waiting is not None:
                findings.append({"key": "no-reply", "label": "Marketplace order or message to handle" if topic == "marketplace" else "Customer waiting for a first reply", "severity": "problem" if waiting >= 24 else "attention",
                                 "message": f"Waiting {waiting:.0f} hours with no reply.", "source": "Freshdesk", "fix": fix, "human": human,
                                 "task_title": f"Reply: {t['subject'][:70]}"})
            elif t["status"] == 3 and age_d is not None and age_d >= 3:
                findings.append({"key": "pending-long", "label": "Pending for days", "severity": "attention",
                                 "message": f"Pending {age_d} days. Follow up or close it.", "source": "Freshdesk",
                                 "fix": ["Check what we're waiting for (customer, vendor, Frank).", "Follow up once; close it if there's no answer in 2 days."],
                                 "human": human, "task_title": f"Follow up: {t['subject'][:70]}"})
        else:
            findings.append({"key": "noise", "label": "Not a customer", "severity": "attention", "message": "Notification or sales pitch sitting in the support inbox.",
                             "source": "Freshdesk", "fix": TOPIC_FIX["noise"], "task_title": f"Close noise: {t['subject'][:60]}"})
        rows.append(row(f"ticket:{t['id']}", {
            "name": t["subject"] or f"Ticket {t['id']}", "store": _store(t["support_email"]), "topic": TOPIC_LABEL[topic],
            "state": "Open" if t["status"] == 2 else "Pending", "waiting_h": waiting, "age_d": age_d,
            "agent": t["agent_name"] or "", "who": "Frank" if topic in FRANK else "Bot / agent",
            "created": (t["created_at"] or "")[:10],
        }, group="waiting", title=t["subject"] or f"Ticket {t['id']}", subtitle=f"#{t['id']} · {t['group_name'] or ''}", findings=findings,
            review={"verdict": findings[0]["label"] if findings else "In hand", "tone": "bad" if findings and findings[0]["severity"] == "problem" else "warn" if findings else "good",
                    "good": [], "wrong": [f["message"] for f in findings[:1]], "next": findings[0]["fix"][0] if findings else ""}))
        rows[-1]["detail"] = {"admin_url": f"https://thedressoutlet.freshdesk.com/a/tickets/{t['id']}"}

    # ── What customers write about: topics ──
    by_topic: dict[str, list[dict]] = {}
    for t in tickets:
        by_topic.setdefault(_topic(t["subject"]), []).append(t)
    open_by_topic: dict[str, int] = {}
    for t in open_t:
        k = _topic(t["subject"])
        open_by_topic[k] = open_by_topic.get(k, 0) + 1
    noise_share = round(len(by_topic.get("noise", [])) / total * 100, 1)
    for k, ts in sorted(by_topic.items(), key=lambda kv: -len(kv[1])):
        fr = _median([t["first_response_secs"] / 3600 for t in ts if t["first_response_secs"]])
        rs = _median([t["resolution_secs"] / 3600 for t in ts if t["resolution_secs"]])
        share = round(len(ts) / total * 100, 1)
        findings = []
        if k == "noise" and share >= 10:
            findings.append({"key": "noise-share", "label": "Support inbox full of noise", "severity": "problem",
                             "message": f"{share}% of tickets ({len(ts)}) are notifications, receipts or sales pitches, not customers.", "source": "Freshdesk",
                             "fix": ["List the senders and subjects behind these tickets.", "Write Freshdesk rules that file them away from agents.", "Check the share again after a week."],
                             "human": "Frank approves the rules.", "task_title": "Clean the inbox: Freshdesk noise rules"})
        if k not in ("noise", "marketplace") and fr is not None and fr > 8 and len(ts) >= 10:
            findings.append({"key": "slow-reply", "label": "Slow first reply", "severity": "problem" if fr > 24 else "attention",
                             "message": f"Median first reply {fr} h on {len(ts)} tickets.", "source": "Freshdesk",
                             "fix": [f"Write a reply template for '{TOPIC_LABEL[k]}' from the knowledge base.", "The bot drafts these replies first thing each morning.", "Measure the first reply again in 2 weeks."],
                             "human": "Approve the template.", "task_title": f"Faster replies: {TOPIC_LABEL[k]}"})
        if k in ("message", "other") and share >= 15:
            findings.append({"key": "unsorted", "label": "Many tickets have no topic", "severity": "attention",
                             "message": f"{share}% are generic 'new customer message' tickets, so we can't see what they're about.", "source": "Freshdesk",
                             "fix": ["Turn on a required 'Topic' field in Freshdesk.", "The bot sets the topic on each new ticket from its text."],
                             "human": "Frank approves the field.", "task_title": "Give every ticket a topic"})
        rows.append(row(f"topic:{k}", {
            "name": TOPIC_LABEL[k], "topic": TOPIC_LABEL[k], "store": "All", "tickets": len(ts), "share": share,
            "first_reply_h": fr, "resolve_h": rs, "open": open_by_topic.get(k, 0), "who": "Frank" if k in FRANK else "Bot / agent",
        }, group="topics", title=TOPIC_LABEL[k], subtitle=f"{share}% of tickets", findings=findings))

    # ── Mailboxes ──
    by_box: dict[str, list[dict]] = {}
    for t in tickets:
        by_box.setdefault(_store(t["support_email"]), []).append(t)
    for st, ts in sorted(by_box.items(), key=lambda kv: -len(kv[1])):
        real = [t for t in ts if _topic(t["subject"]) not in ("noise",)]
        fr = _median([t["first_response_secs"] / 3600 for t in real if t["first_response_secs"]])
        findings = []
        if fr is not None and fr > 12 and len(real) >= 20:
            findings.append({"key": "slow-box", "label": "Slow replies in this mailbox", "severity": "attention",
                             "message": f"Median first reply {fr} h on {len(real)} real tickets.", "source": "Freshdesk",
                             "fix": ["Check who covers this mailbox and when.", "Let the bot draft replies here each morning."], "human": "Frank decides who covers it.",
                             "task_title": f"Cover the {st} mailbox"})
        rows.append(row(f"box:{st}", {
            "name": f"{st} mailbox", "store": st, "box_tickets": len(ts), "share": round(len(ts) / total * 100, 1),
            "first_reply_h": fr, "box_open": sum(1 for t in open_t if _store(t["support_email"]) == st),
        }, group="mailboxes", title=f"{st} mailbox", findings=findings))

    # ── Why they return ──
    by_reason: dict[str, int] = {}
    for r in returns:
        by_reason[r["reason"] or "Not given"] = by_reason.get(r["reason"] or "Not given", 0) + 1
    rtotal = len(returns) or 1
    for reason, n in sorted(by_reason.items(), key=lambda kv: -kv[1]):
        findings = []
        if "small" in reason.lower() or "big" in reason.lower():
            if n / rtotal >= 0.15:
                findings.append({"key": "fit-returns", "label": "Fit is the top return reason", "severity": "problem",
                                 "message": f"{n} returns ({round(n / rtotal * 100)}%) because the item was {'too small' if 'small' in reason.lower() else 'too big'}.", "source": "REDO",
                                 "fix": ["List the styles behind these returns (see 'Styles returned for fit').", "Write a fit note for each (runs small / size up, with measurements).", "Merchandising adds the notes; compare size returns after 6 weeks."],
                                 "human": "Approve each fit note.", "task_title": "Fit notes on the styles returned for size"})
        elif "damaged" in reason.lower() or "incorrect" in reason.lower():
            findings.append({"key": "quality", "label": "Damaged or wrong item sent", "severity": "attention",
                             "message": f"{n} returns. Each one is a warehouse or vendor mistake.", "source": "REDO",
                             "fix": ["List the orders and styles.", "Check with the warehouse (Minerva) whether packing or picking caused it."], "human": "",
                             "task_title": f"Find the cause: {reason}"})
        rows.append(row(f"reason:{reason}", {"name": reason, "returns": n, "share": round(n / rtotal * 100, 1), "store": "TDO"},
                        group="returns", title=reason, findings=findings))

    by_style: dict[str, dict[str, int]] = {}
    for r in returns:
        s = _style(r["sku"])
        if not s:
            continue
        d = by_style.setdefault(s, {"n": 0, "small": 0, "big": 0})
        d["n"] += 1
        d["small"] += "small" in (r["reason"] or "").lower()
        d["big"] += "big" in (r["reason"] or "").lower()
    for s, d in sorted(by_style.items(), key=lambda kv: -(kv[1]["small"] + kv[1]["big"]))[:15]:
        if d["small"] + d["big"] < 3:
            continue
        runs = "small" if d["small"] >= d["big"] * 2 else "big" if d["big"] >= d["small"] * 2 else "mixed"
        findings = [{"key": "fit-note", "label": {"small": "Runs small", "big": "Runs big", "mixed": "Fit is unclear"}[runs], "severity": "problem" if d["small"] + d["big"] >= 10 else "attention",
                     "message": f"{d['small']} returned too small, {d['big']} too big, out of {d['n']} returns.", "source": "REDO",
                     "fix": [f"Check {s}'s size chart against the measurements customers give.",
                             f"Write the fit note: {'runs small, size up' if runs == 'small' else 'runs big, size down' if runs == 'big' else 'check measurements before ordering'}.",
                             "Merchandising adds it to the product page on every store.", "Compare size returns for this style after 6 weeks."],
                     "human": "Approve the note.", "task_title": f"Fit note for style {s}"}]
        rows.append(row(f"style:{s}", {"name": f"Style {s}", "style_returns": d["n"], "too_small": d["small"], "too_big": d["big"], "store": "TDO",
                                       "state": {"small": "Runs small", "big": "Runs big", "mixed": "Mixed"}[runs]},
                        group="fit", title=f"Style {s}", subtitle="Returned for fit", findings=findings))

    # ── What the bot needs ──
    b = _board()
    for a in b["access"]:
        findings = [] if a["status"] == "have" else [{
            "key": "access", "label": f"Bot needs {a['title']}" if a["status"] == "need" else f"Part access to {a['title']}",
            "severity": "problem" if a["status"] == "need" else "attention", "message": a["want"], "source": "CS board",
            "fix": ["Give the Customer Service bot its own login (not a person's).", "The bot runs a read-only test and reports what works.", "Mark it as Have here."],
            "human": f"{a['giver'] or 'Frank'} gives the access.", "task_title": f"Access for the CS bot: {a['title']}"}]
        rows.append(row(f"access:{a['id']}", {"name": a["title"], "state": {"need": "Needs access", "partial": "Part access", "have": "Have"}.get(a["status"], a["status"]), "store": "All", "who": a["giver"]},
                        group="setup", title=a["title"], subtitle="Access", findings=findings))
    for q in b["questions"]:
        rows.append(row(f"question:{q['id']}", {"name": q["title"], "state": "Question", "store": "All", "who": "Frank"}, group="setup", title=q["title"], subtitle="Question for Frank",
                        findings=[{"key": "question", "label": "Waiting for an answer", "severity": "attention", "message": q["why"], "source": "CS board",
                                   "fix": ["Frank answers here or in a Loom.", "The bot adds the answer to the knowledge base."], "human": "Frank answers.", "task_title": f"Answer: {q['title'][:70]}"}]))

    real = [t for t in tickets if _topic(t["subject"]) != "noise"]
    fr_all = _median([t["first_response_secs"] / 3600 for t in real if t["first_response_secs"]])
    waiting_now = [r for r in rows if r["group"] == "waiting" and isinstance(r["fields"].get("waiting_h"), (int, float))]
    days = max(1, (date.fromisoformat(end) - date.fromisoformat(start)).days + 1)
    size_returns = sum(n for k, n in by_reason.items() if "small" in k.lower() or "big" in k.lower())
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "start": start, "end": end, "latest_data_date": latest.isoformat(), "live": live_info, "redo_live": live.redo_returns(newest or "2000-01-01")[1] if newest else None,
            "groups": [
                {"key": "waiting", "label": "Waiting now"},
                {"key": "topics", "label": "What they write about"},
                {"key": "mailboxes", "label": "Mailboxes"},
                {"key": "returns", "label": "Why they return"},
                {"key": "fit", "label": "Styles returned for fit"},
                {"key": "setup", "label": "What the bot needs"},
            ],
            "stores": STORES,
            "scorecard": [
                {"label": "Tickets a day", "now": f"{len(tickets) / days:.0f}", "target": f"{len(real) / days:.0f} are real customers", "note": f"{start} – {end}"},
                {"label": "Median first reply", "now": f"{fr_all} h" if fr_all is not None else "–", "target": "under 2 h", "note": "Real tickets only"},
                {"label": "Waiting for a reply", "now": str(len(waiting_now)), "target": "0 over 24 h", "note": f"{sum(1 for r in waiting_now if r['fields']['waiting_h'] >= 24)} over 24 hours"},
                {"label": "Inbox noise", "now": f"{noise_share}%", "target": "under 10%", "note": "Notifications, pitches, receipts"},
                {"label": "Returns for size", "now": f"{round(size_returns / rtotal * 100)}%" if returns else "–", "target": "-25% by prom", "note": f"{size_returns} of {len(returns)} return items"},
            ],
            "last_synced_at": latest_t,
        },
    }


SOURCE = Source(key=PAGE, section="customer_service", load=load, workspace=workspace)
