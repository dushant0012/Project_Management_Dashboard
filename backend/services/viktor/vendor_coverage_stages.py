"""Viktor-owned Vendor Coverage stages and artifact handling."""

from __future__ import annotations

import json
from typing import Any

from services.viktor.listing_queue.client import download_artifact, run_script


def _code(config: dict[str, Any], body: str) -> str:
    encoded = json.dumps(json.dumps(config, ensure_ascii=False))
    return f"import json\nCONFIG = json.loads({encoded})\n{body}"


def _artifacts(run: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {
        str(item.get("display_name") or ""): item
        for item in (run.get("result") or {}).get("artifacts") or []
        if isinstance(item, dict)
    }


def _json_artifact(run: dict[str, Any], name: str, *, max_bytes: int) -> dict[str, Any]:
    artifact = _artifacts(run).get(name)
    if not artifact:
        raise ValueError(f"Viktor did not return {name}")
    try:
        payload = json.loads(download_artifact(artifact, max_bytes=max_bytes))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Viktor returned invalid {name}") from exc
    if not isinstance(payload, dict):
        raise ValueError(f"Viktor returned an invalid {name} object")
    return payload


FRESHDESK_STAGE = r'''
import asyncio
import html
import os
import re
import shutil
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, "/work/sdk/tools")
from pd_freshdesk import (
    pd_freshdesk_download_attachment as download_attachment,
    pd_freshdesk_proxy_get as proxy_get,
)

SUPPORTED = {".csv", ".xls", ".xlsx", ".pdf"}
POSITIVE = re.compile(r"\b(inventory|stock|catalog(?:ue)?|product\s*feed|sku|quantity|qty|line\s*sheet|price\s*list)\b", re.I)
AVAILABILITY = re.compile(r"\b(?:(?:product|item|style|sku|inventory|stock)\s+availability|availability\s+(?:update|list|feed)|available\s+(?:inventory|stock|products|items|styles|skus))\b", re.I)
NEGATIVE = re.compile(r"\b(invoice|packing\s*slip|packing\s*list|bill\s*of\s*lading|statement|receipt)\b", re.I)
RETURN_LABEL = re.compile(r"\b(return(?:s|ed)?|rma|refund|exchange)\b", re.I)
RETURN_TOPIC = re.compile(
    r"\b(customer\s+return|merchandise\s+return|return(?:ed|ing)?\s+(?:request|authorization|label|tracking|shipment|package|order|item|items|product|products|merchandise)|rma|refund|exchange)\b",
    re.I,
)
AUTO_REPLY = re.compile(
    r"\b(?:auto(?:matic)?[\s-]*(?:reply|response)|out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office)\b",
    re.I,
)

def relevance(ticket, evidence, filename=""):
    subject = str(ticket.get("subject") or "")
    inventory_match = POSITIVE.search(evidence) or AVAILABILITY.search(evidence)
    filename_match = POSITIVE.search(filename) or AVAILABILITY.search(filename)
    inventory = bool(inventory_match and not (NEGATIVE.search(evidence) and not filename_match))
    returns = bool(RETURN_LABEL.search(subject + " " + filename) or RETURN_TOPIC.search(evidence))
    return inventory, returns

def unpack(value):
    if isinstance(value, str):
        try:
            return unpack(json.loads(value))
        except Exception:
            return value
    if not isinstance(value, dict):
        return value
    for key in ("content", "body", "data", "response"):
        nested = value.get(key)
        if nested not in (None, ""):
            unpacked = unpack(nested)
            if isinstance(unpacked, (dict, list)):
                return unpacked
    return value

def call(function, **kwargs):
    response = None
    for attempt in range(3):
        response = asyncio.run(function(**kwargs))
        error = str(response.get("error") or "") if isinstance(response, dict) else ""
        if "429" not in error and "rate limit" not in error.casefold():
            time.sleep(1.6)
            return response
        time.sleep(10 * (attempt + 1))
    return response

def tool_error(value):
    if not isinstance(value, dict) or not value.get("error"):
        return ""
    text = str(value["error"]).replace("\r", " ").replace("\n", " ").strip()
    if "429" in text or "rate limit" in text.casefold():
        return "Freshdesk rate limit (HTTP 429) remained active after three paced retries."
    return text[:300]

def values(value):
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    return []

def emails(value):
    found = set()
    for item in values(value):
        match = re.search(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", str(item), re.I)
        if match:
            found.add(match.group(0).casefold())
    return found

def inbox_matches(recipients, allowed):
    recipients = {value.casefold() for value in recipients}
    allowed = {value.casefold() for value in allowed}
    if recipients.intersection(allowed):
        return True
    aliases = set()
    for address in allowed:
        local, separator, domain = address.partition("@")
        if separator:
            aliases.add(re.sub(r"[^a-z0-9]+", "", domain + local))
    return any(
        domain.endswith(".freshdesk.com") and re.sub(r"[^a-z0-9]+", "", local) in aliases
        for address in recipients
        for local, separator, domain in [address.partition("@")]
        if separator
    )

def timestamp(value):
    text = str(value or "").strip()
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except Exception:
        for pattern in ("%b %d, %Y, %I:%M %p", "%B %d, %Y, %I:%M %p", "%m/%d/%Y %I:%M %p", "%m/%d/%Y", "%Y-%m-%d"):
            try:
                return datetime.strptime(text, pattern).replace(tzinfo=timezone.utc).timestamp()
            except ValueError:
                continue
        return 0

def attachments(owner):
    result = []
    for item in owner.get("attachments") or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("filename") or "attachment")
        result.append({
            **item,
            "name": name,
            "sender": str(owner.get("from_email") or owner.get("email") or "").casefold(),
            "recipients": sorted(emails(owner.get("to_emails")) | emails(owner.get("cc_emails"))),
            "received_at": owner.get("created_at") or owner.get("updated_at"),
        })
    return result

def body_text(owner, primary="body_text", fallback="body"):
    text = str(owner.get(primary) or "")
    if not text:
        raw = re.sub(r"<(?:br\s*/?|/p|/div)>", "\n", str(owner.get(fallback) or ""), flags=re.I)
        text = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    return "\n".join(re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines() if line.strip())[:20000]

def returned_files(value):
    found = []
    if isinstance(value, str):
        try:
            return returned_files(json.loads(value))
        except Exception:
            try:
                path = Path(value)
                return [path] if path.is_file() else []
            except OSError:
                return []
    if isinstance(value, dict):
        for item in value.values(): found.extend(returned_files(item))
    elif isinstance(value, list):
        for item in value: found.extend(returned_files(item))
    return found

workspace = Path("/work/vendor-coverage") / str(CONFIG["workspace_key"])
workspace.mkdir(parents=True, exist_ok=True)
output = Path(os.environ["VIKTOR_OUTPUT_DIR"])
diagnostics = {"tickets_seen": 0, "attachments_seen": 0, "supported_attachments": 0,
               "sender_matched_attachments": 0, "inbox_matched_attachments": 0,
               "shared_sender_rejections": 0, "auto_reply_rejections": 0,
               "historical_inbox_fallbacks": 0}
tickets = {}
lookup_failure = ""
candidates = []
conversation_candidates = []
allowed_senders = {value.casefold() for value in CONFIG["emails"]}
shared_senders = {value.casefold() for value in CONFIG.get("shared_emails") or []}
allowed_inboxes = {value.casefold() for value in CONFIG["inboxes"]}
vendor_names = [
    re.sub(r"[^a-z0-9]+", " ", str(value).casefold()).strip()
    for value in CONFIG.get("vendor_names") or [CONFIG["vendor"]]
]
vendor_names = [value for value in vendor_names if len(value.replace(" ", "")) >= 4]
lookback_days = max(1, int(CONFIG.get("lookback_days", 90)))
ticket_limit = max(1, min(100, int(CONFIG.get("ticket_limit", 50))))
updated_since = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
base_query = {
    "per_page": ticket_limit, "order_by": "created_at", "order_type": "desc",
    "updated_since": updated_since,
}
diagnostics.update(tickets_checked=0, search_limited=False, updated_since=updated_since, ticket_limit=ticket_limit)
query_options = [base_query]
raw_email_configs = call(proxy_get, url="/api/v2/email_configs", query_params={"per_page": 100})
lookup_failure = tool_error(raw_email_configs)
email_configs = unpack(raw_email_configs)
email_configs = email_configs.get("data") or email_configs.get("results") or [] if isinstance(email_configs, dict) else email_configs
config_inboxes = {
    int(item["id"]): emails([item.get("email"), item.get("to_email"), item.get("reply_email"), item.get("name")])
    for item in email_configs if isinstance(item, dict) and item.get("id")
} if isinstance(email_configs, list) else {}
known_freshdesk_inboxes = set().union(*config_inboxes.values()) if config_inboxes else set()
seen_tickets = set()
for query_params in query_options:
    if lookup_failure or candidates or conversation_candidates: break
    pass_tickets = {ticket_id: ticket for ticket_id, ticket in tickets.items() if ticket_id not in seen_tickets}
    for email in CONFIG["emails"]:
        raw_response = call(proxy_get, url="/api/v2/tickets", query_params={**query_params, "email": email})
        lookup_failure = tool_error(raw_response)
        if lookup_failure: break
        response = unpack(raw_response)
        found = response.get("results") or response.get("tickets") or response.get("data") or [] if isinstance(response, dict) else response
        if isinstance(found, list) and len(found) >= ticket_limit:
            diagnostics["search_limited"] = True
        for ticket in found if isinstance(found, list) else []:
            if isinstance(ticket, dict) and ticket.get("id"):
                ticket_id = int(ticket["id"])
                tickets[ticket_id] = ticket
                if ticket_id not in seen_tickets:
                    pass_tickets[ticket_id] = ticket
    diagnostics["tickets_seen"] = len(tickets)
    if lookup_failure: break
    ordered_tickets = sorted(
        pass_tickets.items(),
        key=lambda item: timestamp(item[1].get("created_at") or item[1].get("updated_at")),
        reverse=True,
    )
    if len(ordered_tickets) > ticket_limit:
        diagnostics["search_limited"] = True
    selected = ordered_tickets[:ticket_limit]
    for ticket_id, summary in selected:
        # Keep all files from the newest usable ticket; never combine different updates.
        if candidates or conversation_candidates: break
        seen_tickets.add(ticket_id)
        diagnostics["tickets_checked"] += 1
        raw_detail = call(proxy_get, url=f"/api/v2/tickets/{ticket_id}", query_params={"include": "requester"})
        lookup_failure = tool_error(raw_detail)
        if lookup_failure: break
        detail = unpack(raw_detail)
        ticket = detail if isinstance(detail, dict) else summary
        requester = ticket.get("requester") or {}
        ticket_sender = str(requester.get("email") or ticket.get("requester_email") or ticket.get("email") or "").casefold()
        email_config_id = int(ticket.get("email_config_id") or 0)
        ticket_recipients = sorted(
            emails(ticket.get("to_emails")) | emails(ticket.get("cc_emails")) |
            emails(ticket.get("support_email")) | config_inboxes.get(email_config_id, set())
        )
        historical_inbox = bool(
            email_config_id and email_config_id not in config_inboxes
            and not known_freshdesk_inboxes.intersection(ticket_recipients)
        )
        if historical_inbox:
            diagnostics["historical_inbox_fallbacks"] += 1
        initial_text = body_text(ticket, "description_text", "description")
        if AUTO_REPLY.search(str(ticket.get("subject") or "") + " " + initial_text):
            diagnostics["auto_reply_rejections"] += 1
            continue
        ticket_attachments = attachments({**ticket, "from_email": ticket_sender, "to_emails": ticket_recipients})
        diagnostics["attachments_seen"] += len(ticket_attachments)
        supported = [item for item in ticket_attachments if Path(item["name"]).suffix.casefold() in SUPPORTED]
        diagnostics["supported_attachments"] += len(supported)
        sender_matched = [item for item in supported if item["sender"] in allowed_senders or (not item["sender"] and ticket_sender in allowed_senders)]
        diagnostics["sender_matched_attachments"] += len(sender_matched)
        inbox_matched = [
            item for item in sender_matched
            if inbox_matches(item["recipients"] or ticket_recipients, allowed_inboxes) or historical_inbox
        ]
        diagnostics["inbox_matched_attachments"] += len(inbox_matched)
        ticket_evidence = " ".join(str(ticket.get(key) or "") for key in ("subject", "description_text", "description"))
        for item in inbox_matched:
            evidence = ticket_evidence + " " + item["name"]
            inventory_evidence, return_evidence = relevance(ticket, evidence, item["name"])
            sender = item["sender"] or ticket_sender
            normalized_evidence = re.sub(r"[^a-z0-9]+", " ", evidence.casefold()).strip()
            if sender in shared_senders and not any(name in normalized_evidence for name in vendor_names):
                diagnostics["shared_sender_rejections"] += 1
                continue
            item["sender"] = sender
            item["inventory_related"] = inventory_evidence
            item["return_related"] = return_evidence
            candidates.append((timestamp(item.get("received_at")), timestamp(ticket.get("created_at") or ticket.get("updated_at")), ticket, item))

        public_messages = []
        ticket_inbox_matched = bool(inbox_matches(ticket_recipients, allowed_inboxes) or historical_inbox)
        if initial_text and ticket_sender in allowed_senders and ticket_inbox_matched:
            public_messages.append({
                "id": f"ticket:{ticket_id}", "direction": "incoming", "trusted_sender": True,
                "sender": ticket_sender, "created_at": ticket.get("created_at"), "body_text": initial_text,
            })
        trusted_messages = [message for message in public_messages if message["trusted_sender"]]
        if trusted_messages:
            evidence = str(ticket.get("subject") or "") + " " + " ".join(message["body_text"] for message in trusted_messages)
            inventory_related, return_related = relevance(ticket, evidence)
            normalized_evidence = re.sub(r"[^a-z0-9]+", " ", evidence.casefold()).strip()
            uses_shared_sender = any(message["sender"] in shared_senders for message in trusted_messages)
            if (inventory_related or return_related) and (not uses_shared_sender or any(name in normalized_evidence for name in vendor_names)):
                conversation_candidates.append((
                    timestamp(ticket.get("created_at") or ticket.get("updated_at")),
                    ticket, public_messages, trusted_messages, inventory_related, return_related,
                ))
            elif (inventory_related or return_related) and uses_shared_sender:
                diagnostics["shared_sender_rejections"] += 1

conversation_source = None
if not candidates and conversation_candidates:
    _, ticket, public_messages, trusted_messages, inventory_related, return_related = max(conversation_candidates, key=lambda item: item[0])
    ticket_id = int(ticket["id"])
    conversation_payload = {
        "schema_version": 1, "source_kind": "freshdesk_conversation", "vendor": CONFIG["vendor"],
        "ticket_id": ticket_id, "subject": str(ticket.get("subject") or ""),
        "messages": public_messages[:100],
    }
    source = workspace / "source.json"
    source.write_text(json.dumps(conversation_payload, ensure_ascii=False), encoding="utf-8")
    exported = output / "conversation.json"
    shutil.copyfile(source, exported)
    trusted_text = " ".join(message["body_text"] for message in trusted_messages)
    conversation_source = {
        "status": "success", "source_kind": "conversation", "ticket_id": ticket_id,
        "attachment_id": f"conversation-{ticket_id}", "subject": str(ticket.get("subject") or ""),
        "filename": f"ticket-{ticket_id}-conversation.json", "sender_email": str(trusted_messages[-1].get("sender") or ""),
        "received_at": ticket.get("created_at") or ticket.get("updated_at"),
        "content_type": "application/json", "byte_size": source.stat().st_size,
        "workspace_path": str(source), "artifact_name": exported.name,
        "conversation_message_count": len(public_messages), "conversation_preview": trusted_text[:300],
        "inventory_related": inventory_related, "return_related": return_related,
    }

manifest = {"status": "error", "vendor": CONFIG["vendor"], **diagnostics}
if lookup_failure:
    manifest.update(failure_code="freshdesk_api_error", failure_reason=f"Viktor Freshdesk request failed: {lookup_failure}")
elif not tickets:
    manifest.update(failure_code="no_tickets", failure_reason=f"No tickets matched the approved vendor emails with activity in the last {lookback_days} days. Check Vendor Directory emails or increase the lookup window.")
elif conversation_source:
    manifest.update(conversation_source)
elif not candidates and diagnostics["auto_reply_rejections"] == diagnostics["tickets_checked"]:
    manifest.update(failure_code="auto_reply_ticket", failure_reason="All checked Freshdesk tickets are automatic or out-of-office replies, so Viktor ignored them.")
elif not diagnostics["attachments_seen"]:
    manifest.update(failure_code="no_relevant_source", failure_reason="The checked Freshdesk tickets have no verified inventory-update or merchandise-return message or attachment that can be used.")
elif not diagnostics["supported_attachments"]:
    manifest.update(failure_code="unsupported_attachments", failure_reason="The checked Freshdesk tickets have attachments, but none is CSV, XLS, XLSX, or PDF.")
elif not diagnostics["sender_matched_attachments"]:
    manifest.update(failure_code="sender_mismatch", failure_reason="The checked Freshdesk ticket attachments were not sent from an exact verified vendor email.")
elif not diagnostics["inbox_matched_attachments"]:
    manifest.update(failure_code="inbox_mismatch", failure_reason="The checked Freshdesk ticket attachments were not received by the configured Vendor Coverage inbox.")
elif not candidates and diagnostics["shared_sender_rejections"]:
    manifest.update(failure_code="vendor_mismatch", failure_reason="Freshdesk found a relevant attachment from a shared sender, but its subject or filename does not identify this vendor.")
elif not candidates:
    manifest.update(failure_code="not_relevant_ticket", failure_reason="The checked Freshdesk tickets do not contain inventory-update or merchandise-return evidence.")
else:
    sources = []
    download_failures = []
    for _, _, ticket, attachment in sorted(candidates, key=lambda item: (item[0], item[1]), reverse=True):
        attachment_id = int(attachment["id"])
        before = {path.resolve() for path in workspace.rglob("*") if path.is_file()}
        raw_response = call(download_attachment, ticketId=int(ticket["id"]), attachmentId=attachment_id, syncDir=str(workspace))
        response = unpack(raw_response)
        after = [path for path in workspace.rglob("*") if path.is_file() and path.resolve() not in before]
        hinted = returned_files(raw_response)
        downloaded = next((path for path in hinted if path.is_file()), None) or max(after, key=lambda path: path.stat().st_mtime, default=None)
        attachment_url = str((response.get("attachment") or {}).get("attachment_url") or "") if isinstance(response, dict) else ""
        if not downloaded and attachment_url:
            parsed_url = urlparse(attachment_url)
            host = str(parsed_url.hostname or "").casefold()
            allowed = parsed_url.scheme == "https" and any(host.endswith(suffix) for suffix in (".amazonaws.com", ".freshdesk.com", ".freshworks.com", ".cloudfront.net"))
            if allowed:
                target = workspace / f"download-{attachment_id}{Path(attachment['name']).suffix.casefold()}"
                total = 0
                with urllib.request.urlopen(attachment_url, timeout=60) as remote, target.open("wb") as local:
                    while chunk := remote.read(64 * 1024):
                        total += len(chunk)
                        if total > 25 * 1024 * 1024: raise ValueError("Freshdesk attachment exceeds the 25 MB limit")
                        local.write(chunk)
                downloaded = target
        if not downloaded:
            download_error = tool_error(raw_response)
            download_failures.append(
                f"{attachment['name']}: {download_error}" if download_error else f"{attachment['name']}: no file was downloaded"
            )
            continue
        suffix = Path(attachment["name"]).suffix.casefold()
        source = workspace / f"source-{attachment_id}{suffix}"
        if downloaded.resolve() != source.resolve():
            shutil.copyfile(downloaded, source)
        exported = output / f"attachment-{attachment_id}{suffix}"
        shutil.copyfile(source, exported)
        sources.append({
            "status": "success", "ticket_id": int(ticket["id"]), "attachment_id": attachment_id,
            "source_kind": "attachment",
            "subject": str(ticket.get("subject") or ""), "filename": str(attachment["name"]),
            "sender_email": str(attachment.get("sender") or ""),
            "received_at": attachment.get("received_at") or ticket.get("created_at") or ticket.get("updated_at"),
            "content_type": attachment.get("content_type"), "byte_size": source.stat().st_size,
            "workspace_path": str(source), "artifact_name": exported.name,
            "inventory_related": bool(attachment.get("inventory_related")),
            "return_related": bool(attachment.get("return_related")),
        })
    if sources:
        manifest.update(sources[0])
        manifest.update(status="success", sources=sources, download_failures=download_failures)
    else:
        manifest.update(
            failure_code="download_failed",
            failure_reason="Viktor Freshdesk could not download any supported attachment.",
            download_failures=download_failures,
        )

if manifest.get("failure_reason") and not lookup_failure and tickets:
    manifest["failure_reason"] += f" Checked {diagnostics['tickets_checked']} ticket(s), newest first, with activity in the last {lookback_days} days."
    if diagnostics["search_limited"]:
        manifest["failure_reason"] += " The configured ticket limit was reached; older matches may exist."
(output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
print(json.dumps({"status": manifest["status"], "failure_code": manifest.get("failure_code")}))
'''


PARSE_STAGE = r'''
import csv
import hashlib
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ALIASES = {
 "sku": ["sku", "variant sku", "item sku", "product sku", "product code", "item code"],
 "style": ["style", "style number", "style no", "style #", "product style", "product name", "item number", "item no"],
 "color": ["color", "colour", "color name", "colour name"], "size": ["size", "variant size"],
 "quantity": ["quantity", "qty", "current qty", "inventory", "stock", "available", "on hand", "units", "pieces"],
 "price": ["price", "retail price", "msrp", "sale price"], "cost": ["cost", "wholesale cost", "unit cost"],
 "description": ["description", "product description", "body", "body html"],
 "image": ["image", "image url", "image link", "photo", "photo url"],
 "action": ["action", "change", "change type", "update type", "request", "type"],
}

def clean(value):
    return re.sub(r"[\s._/\\-]+", " ", str(value or "").strip().casefold())

def table_rows(path):
    suffix = path.suffix.casefold()
    if suffix == ".csv":
        raw = path.read_bytes()
        text = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig", errors="replace")
        try: dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
        except csv.Error: dialect = csv.excel
        return list(csv.reader(text.splitlines(), dialect=dialect)), "CSV"
    if suffix == ".xlsx":
        from openpyxl import load_workbook
        book = load_workbook(path, read_only=True, data_only=True)
        try:
            sheets = [(sheet.title, [list(row) for row in sheet.iter_rows(values_only=True)]) for sheet in book.worksheets[:8]]
        finally: book.close()
        return max(sheets, key=lambda pair: len(pair[1]), default=("Sheet1", []))[1], max(sheets, key=lambda pair: len(pair[1]), default=("Sheet1", []))[0]
    if suffix == ".xls":
        import xlrd
        book = xlrd.open_workbook(path, on_demand=True)
        try:
            sheets = [(sheet.name, [[sheet.cell_value(row, col) for col in range(sheet.ncols)] for row in range(sheet.nrows)]) for sheet in book.sheets()[:8]]
        finally: book.release_resources()
        return max(sheets, key=lambda pair: len(pair[1]), default=("Sheet1", []))[1], max(sheets, key=lambda pair: len(pair[1]), default=("Sheet1", []))[0]
    if suffix == ".pdf":
        import pdfplumber
        rows = []
        with pdfplumber.open(path) as pdf:
            for page in pdf.pages[:100]:
                tables = page.extract_tables() or []
                for table in tables:
                    rows.extend(table or [])
                if not tables:
                    for line in (page.extract_text() or "").splitlines():
                        cells = [cell.strip() for cell in re.split(r"\s{2,}|\t|\|", line) if cell.strip()]
                        if len(cells) > 1: rows.append(cells)
        return rows, "PDF"
    raise ValueError("Accepted formats are CSV, XLS, XLSX, and PDF")

def mapping_for(rows):
    best = (-1, 0, {})
    for index, row in enumerate(rows[:40]):
        mapped = {}
        normalized = [clean(value) for value in row]
        for field, aliases in ALIASES.items():
            for column, value in enumerate(normalized):
                if any(value == alias or (len(alias) >= 4 and alias in value) for alias in aliases):
                    mapped[field] = column
                    break
        score = len(mapped) + (3 if "sku" in mapped or "style" in mapped else 0) + (2 if "quantity" in mapped else 0)
        if score > best[0]: best = (score, index, mapped)
    if best[0] < 4 or not ({"sku", "style"} & set(best[2])):
        raise ValueError("Viktor could not identify a product header containing SKU or style")
    return best[1], best[2]

path = Path(CONFIG["workspace_path"])
conversation = None
if path.suffix.casefold() == ".json":
    conversation = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(conversation, dict)
        or conversation.get("schema_version") != 1
        or conversation.get("source_kind") != "freshdesk_conversation"
        or not isinstance(conversation.get("messages"), list)
    ):
        raise ValueError("The Freshdesk conversation JSON schema is invalid")
    rows, sheet = [], "Freshdesk conversation"
    trusted_text = []
    for message in conversation["messages"][:100]:
        if not isinstance(message, dict) or not message.get("trusted_sender") or message.get("direction") != "incoming":
            continue
        text = str(message.get("body_text") or "")[:20000]
        trusted_text.append(text)
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        for delimiter in ("\t", "|", ",", ";"):
            candidate = [next(csv.reader([line], delimiter=delimiter)) for line in lines if delimiter in line]
            if len(candidate) < 2:
                continue
            try:
                candidate_header, candidate_columns = mapping_for(candidate)
            except ValueError:
                continue
            if "quantity" in candidate_columns and candidate_header + 1 < len(candidate):
                rows = candidate[candidate_header:]
                break
        if rows:
            break
    if not rows:
        rows = [["SKU", "Style", "Color", "Size", "Quantity", "Action"]]
        for text in trusted_text:
            for line in text.splitlines():
                sku = re.search(r"\bsku\s*(?::|=|#|-|\s)\s*([A-Z0-9][A-Z0-9._/-]*)", line, re.I)
                style = re.search(r"\bstyle(?:\s+(?:no|number))?\s*(?::|=|#|-|\s)\s*([A-Z0-9][A-Z0-9._/-]*)", line, re.I)
                quantity = re.search(r"\b(?:qty|quantity|stock|available|on\s+hand)\s*(?::|=|#|-|\s)\s*(-?\d+(?:\.0+)?)\b", line, re.I)
                if quantity and (sku or style):
                    color = re.search(r"\bcolou?r\s*(?::|=|#|-|\s)\s*([^,;|]{1,40})", line, re.I)
                    size = re.search(r"\bsize\s*(?::|=|#|-|\s)\s*([^,;|]{1,20})", line, re.I)
                    rows.append([
                        sku.group(1) if sku else "", style.group(1) if style else "",
                        color.group(1).strip() if color else "", size.group(1).strip() if size else "",
                        quantity.group(1), "inventory update",
                    ])
    if len(rows) == 1:
        inventory_related = bool(CONFIG.get("inventory_related"))
        reason = (
            "Inventory-related conversation has no explicit SKU/style and numeric quantity."
            if inventory_related else "No actionable inventory data was found in the verified public conversation."
        )
        payload = {
            "schema_version": 1, "status": "review", "generated_at": datetime.now(timezone.utc).isoformat(),
            "source": CONFIG["source"],
            "mapping": {"method": "viktor", "sheet_name": sheet, "confidence": 1.0, "warnings": [reason]},
            "shopify_settings": {"store": CONFIG.get("store") or "tdo", "inventory_mode": "unknown",
                                 "inventory_location_id": CONFIG.get("inventory_location_id") or None,
                                 "vendor_names": CONFIG["vendor_names"]},
            "summary": {"source_rows": 0, "records": 0, "changes": 0, "ready_records": 0,
                        "blocked_records": 1, "issue_counts": {"no_actionable_inventory": 1},
                        "work_types": [], "review_reason": reason,
                        "conversation_message_count": len(conversation["messages"]),
                        "source_kind": "conversation"},
            "records": [],
        }
        workspace_json = path.parent / "normalized.json"
        workspace_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        out = Path(os.environ["VIKTOR_OUTPUT_DIR"]) / "normalized.json"
        out.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(payload["summary"]))
        sys.exit(0)
elif "table_rows" in CONFIG:
    rows, sheet = CONFIG["table_rows"], str(CONFIG.get("sheet_name") or "Sheet1")
else:
    rows, sheet = table_rows(path)
header_index, columns = mapping_for(rows)
headers = [str(value or "").strip() for value in rows[header_index]]
size_columns = []
mapped_indexes = set(columns.values())
for index, header in enumerate(headers):
    label = str(header or "").strip()
    if index not in mapped_indexes and re.fullmatch(r"(?:XXS|XS|S|M|L|XL|XXL|XXXL|[0-9]{1,3}(?:\.[0-9])?|[0-9]{1,2}[A-Z])", label, re.I):
        if re.fullmatch(r"[0-9]{1,3}\.0", label): label = label[:-2]
        size_columns.append((index, label))

def value(row, field):
    index = columns.get(field)
    raw = row[index] if index is not None and index < len(row) else ""
    return "" if raw is None else str(raw).strip()

records = []
work_types = set()
issues = {}
for source_index, raw in enumerate(rows[header_index + 1:], start=header_index + 2):
    bases = []
    if size_columns:
        for column, size in size_columns:
            quantity = "" if column >= len(raw) or raw[column] is None else str(raw[column]).strip()
            if quantity: bases.append((size, quantity))
    else:
        bases.append((value(raw, "size"), value(raw, "quantity")))
    for size, quantity in bases:
        sku, style = value(raw, "sku"), value(raw, "style")
        color, action = value(raw, "color"), value(raw, "action")
        if not any((sku, style, color, size, quantity, value(raw, "price"), value(raw, "description"))): continue
        action_lower = action.casefold()
        if re.search(r"\bnew\s+(style|product)\b", action_lower): work_type = "new_style"
        elif re.search(r"\bnew\s+colou?r\b", action_lower): work_type = "new_color"
        elif "quantity" in columns or size_columns or any(word in action_lower for word in ("inventory", "stock")): work_type = "inventory_update"
        elif any(value(raw, name) for name in ("price", "description", "image")): work_type = "listing_edit"
        else: work_type = "unknown"
        work_types.add(work_type)
        issue_code = issue_text = None
        if not sku and not style: issue_code, issue_text = "missing_sku_or_style", "Row has no SKU or style number"
        elif work_type == "inventory_update" and not quantity: issue_code, issue_text = "blank_quantity", "Blank inventory is not treated as zero"
        elif work_type == "unknown": issue_code, issue_text = "unknown_columns", "The file columns do not identify a supported work type"
        fields = []
        if work_type == "inventory_update": fields = [("inventory_quantity", quantity)]
        elif work_type == "listing_edit": fields = [(name, value(raw, name)) for name in ("price", "description", "image") if value(raw, name)]
        elif work_type in {"new_style", "new_color"}: fields = [("product" if work_type == "new_style" else "variant", json.dumps({"sku": sku, "style": style, "color": color, "size": size}))]
        else: fields = [("unknown", json.dumps({headers[i] if i < len(headers) else str(i + 1): str(cell or "") for i, cell in enumerate(raw)}))]
        field_rows = [{"field_name": name, "expected_value": expected, "issue_code": issue_code, "issue_text": issue_text} for name, expected in fields]
        if issue_code: issues[issue_code] = issues.get(issue_code, 0) + len(field_rows)
        records.append({"source_row": str(source_index), "sku": sku, "style": style, "color": color, "size": size,
                        "quantity": quantity, "action": action, "work_type": work_type,
                        "reason": action or f"Imported {work_type}", "fields": field_rows,
                        "ready_for_shopify": not issue_code})

if not records: raise ValueError("Viktor produced no normalized product records")
inventory_mode = CONFIG.get("inventory_mode") or "unknown"
warnings = []
if inventory_mode == "unknown":
    inventory_mode = "snapshot"
    warnings.append("Inventory mode was not configured; latest vendor inventory is treated as a snapshot.")
payload = {"schema_version": 1, "status": "parsed", "generated_at": datetime.now(timezone.utc).isoformat(),
 "source": CONFIG["source"],
 "mapping": {"method": "viktor", "sheet_name": sheet, "header_row": header_index + 1,
             "data_start_row": header_index + 2, "columns": {key: index + 1 for key, index in columns.items()},
             "size_columns": [{"column": index + 1, "size": size} for index, size in size_columns],
             "confidence": 1.0, "warnings": warnings, "normalized_headings": list(columns)},
 "shopify_settings": {"store": CONFIG.get("store") or "tdo", "inventory_mode": inventory_mode,
                      "inventory_location_id": CONFIG.get("inventory_location_id") or None,
                      "vendor_names": CONFIG["vendor_names"]},
 "summary": {"source_rows": max(0, len(rows) - header_index - 1), "records": len(records),
             "changes": sum(len(record["fields"]) for record in records),
             "ready_records": sum(record["ready_for_shopify"] for record in records),
             "blocked_records": sum(not record["ready_for_shopify"] for record in records),
             "issue_counts": issues, "work_types": sorted(work_types),
             "source_kind": "conversation" if conversation else "attachment",
             "conversation_message_count": len(conversation["messages"]) if conversation else 0},
 "records": records}
workspace_json = path.parent / f"normalized-{int(CONFIG['source']['file_id'])}.json"
workspace_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
out = Path(os.environ["VIKTOR_OUTPUT_DIR"]) / "normalized.json"
out.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
print(json.dumps(payload["summary"]))
'''


SHOPIFY_STAGE = r'''
import asyncio
import bisect
import os
import re
import sys
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

sys.path.insert(0, "/work/sdk/tools")
from pd_shopify import pd_shopify_proxy_post as shopify_post

# This account is connected to the TDO store. It can verify product and stock
# fields, but does not grant read_publications; keep that observation unknown.

def unpack(value):
    if isinstance(value, str):
        try: return unpack(json.loads(value))
        except Exception: return value
    if not isinstance(value, dict): return value
    for key in ("content", "body", "data", "response"):
        nested = value.get(key)
        if nested not in (None, ""):
            unpacked = unpack(nested)
            if isinstance(unpacked, dict) and ("data" in unpacked or "errors" in unpacked): return unpacked
    return value

def tool_error(value):
    if not isinstance(value, dict) or not value.get("error"):
        return ""
    text = str(value["error"]).replace("\r", " ").replace("\n", " ").strip()
    if "429" in text or "rate limit" in text.casefold():
        return "Shopify rate limit (HTTP 429) remained active."
    return text[:300]

path = Path(CONFIG["workspace_json"])
payload = json.loads(path.read_text(encoding="utf-8"))
all_records = payload.get("records") or []
record_start = max(0, int(CONFIG.get("record_start") or 0))
record_end = min(len(all_records), int(CONFIG.get("record_end") or len(all_records)))
payload["records"] = all_records[record_start:record_end]
payload["chunk"] = {"record_start": record_start, "record_end": record_end, "records_total": len(all_records)}
vendor_codes = {
    re.sub(r"[^a-z0-9]", "", str(vendor).casefold())[:2]
    for vendor in payload["shopify_settings"]["vendor_names"]
} - {""}

def candidate_styles(style):
    value = str(style or "").strip().casefold()
    return sorted({value, *(code + value for code in vendor_codes if not value.startswith(code))} - {""})

def option_value(value):
    text = str(value or "").strip().casefold()
    return text[:-2] if re.fullmatch(r"[0-9]{1,3}\.0", text) else text

inventory_only = all(
    str(field.get("field_name") or "") == "inventory_quantity"
    for record in payload["records"] for field in record.get("fields") or []
)
location_id = payload["shopify_settings"].get("inventory_location_id")
page_size = 250 if inventory_only and not location_id else 50 if location_id else 100
inventory_item_fields = """inventoryItem { id inventoryLevels(first: 20) {
  nodes { location { id } quantities(names: [\"available\"]) { name quantity } }
} }""" if location_id else "inventoryItem { id }"
product_fields = "product { id }" if inventory_only else """product { id title vendor status descriptionHtml
  media(first: 1) { nodes { id } }
}"""
price_field = "" if inventory_only else "price"
query = f"""query VendorCoverageVariants($q: String!, $after: String) {{
  productVariants(first: {page_size}, after: $after, query: $q) {{
    pageInfo {{ hasNextPage endCursor }}
    nodes {{ id sku {price_field} inventoryQuantity selectedOptions {{ name value }} {inventory_item_fields} {product_fields} }}
  }}
}}"""
variants = []
seen_variants = set()
identifiers = set()
for record in payload["records"]:
    sku = str(record.get("sku") or "").strip()
    if sku:
        identifiers.add("sku:'" + sku.replace("\\", "\\\\").replace("'", "\\'") + "'")
    else:
        for style in candidate_styles(record.get("style")):
            identifiers.add("sku:" + style.replace("\\", "\\\\").replace("'", "\\'") + "*")
identifiers = sorted(identifiers)
for vendor in payload["shopify_settings"]["vendor_names"]:
    vendor_query = "product_vendor:'" + str(vendor).replace("\\", "\\\\").replace("'", "\\'") + "'"
    searches = [
        f"{vendor_query} AND (" + " OR ".join(identifiers[offset:offset + 20]) + ")"
        for offset in range(0, len(identifiers), 20)
    ]
    for search in searches:
        after = None
        seen_cursors = set()
        while True:
            raw_response = asyncio.run(shopify_post(url="/admin/api/2026-07/graphql.json", json_body={"query": query, "variables": {"q": search, "after": after}}, timeout_ms=60000))
            request_error = tool_error(raw_response)
            if request_error: raise RuntimeError("Shopify request failed: " + request_error)
            response = unpack(raw_response)
            if not isinstance(response, dict): raise RuntimeError("Shopify returned an invalid GraphQL response")
            if response.get("errors"): raise RuntimeError("Shopify GraphQL error: " + str(response["errors"][0].get("message") or response["errors"][0]))
            product_variants = (response.get("data") or {}).get("productVariants") or {}
            for variant in product_variants.get("nodes") or []:
                if variant.get("id") in seen_variants: continue
                seen_variants.add(variant.get("id"))
                variants.append(variant)
            page = product_variants.get("pageInfo") or {}
            if not page.get("hasNextPage"): break
            after = page.get("endCursor")
            if not after or after in seen_cursors: raise RuntimeError("Shopify pagination returned a repeated cursor")
            seen_cursors.add(after)

by_sku = {}
for node in variants:
    sku = str(node.get("sku") or "").strip().casefold()
    if sku: by_sku.setdefault(sku, []).append(node)
sorted_skus = sorted(by_sku)

def quantity(node, location_id):
    if not location_id: return node.get("inventoryQuantity")
    wanted = str(location_id).rstrip("/").split("/")[-1]
    for level in ((node.get("inventoryItem") or {}).get("inventoryLevels") or {}).get("nodes") or []:
        if str((level.get("location") or {}).get("id") or "").rstrip("/").split("/")[-1] == wanted:
            for item in level.get("quantities") or []:
                if item.get("name") == "available": return item.get("quantity")
    return None

def observed(node, location_id, matches):
    product = node.get("product") or {}; inventory = node.get("inventoryItem") or {}
    result = {"found": True, "sku": node.get("sku"), "inventory_quantity": quantity(node, location_id),
      "product_id": str(product.get("id") or "").rstrip("/").split("/")[-1], "variant_id": str(node.get("id") or "").rstrip("/").split("/")[-1],
      "inventory_item_id": str(inventory.get("id") or "").rstrip("/").split("/")[-1],
      "matching_product_ids": sorted({str((item.get("product") or {}).get("id") or "") for item in matches} - {""})}
    if inventory_only: return result
    return {**result, "price": node.get("price"), "title": product.get("title"), "vendor": product.get("vendor"),
      "status": product.get("status"), "published": None,
      "has_description": bool(str(product.get("descriptionHtml") or "").strip()), "description": product.get("descriptionHtml"),
      "has_images": bool((product.get("media") or {}).get("nodes")),
      "options": {str(item.get("name") or "").casefold(): item.get("value") for item in node.get("selectedOptions") or []}}

counts = {"verified": 0, "mismatch": 0, "missing": 0, "ambiguous": 0, "stale": 0, "blocked": 0}
checked = 0
for record in payload["records"]:
    sku = str(record.get("sku") or "").strip().casefold()
    style = str(record.get("style") or "").strip().casefold()
    if sku:
        matches = by_sku.get(sku, [])
    else:
        matches = []
        for prefix in candidate_styles(style):
            start = bisect.bisect_left(sorted_skus, prefix)
            end = bisect.bisect_right(sorted_skus, prefix + "\uffff")
            matches.extend(node for key in sorted_skus[start:end] for node in by_sku[key])
        wanted = {option_value(record.get(name)) for name in ("color", "size") if record.get(name)}
        if wanted:
            matches = [node for node in matches if wanted <= {option_value(item.get("value")) for item in node.get("selectedOptions") or []}]
    node = matches[0] if matches else None
    for field in record.get("fields") or []:
        if field.get("issue_code") or record.get("work_type") == "unknown":
            result, obs, error, current = "blocked", {}, field.get("issue_text") or "Input row needs review", None
        elif not node:
            result, obs, error, current = "missing", {"found": False}, "SKU or style was not found in live Shopify", None
        else:
            obs = observed(node, payload["shopify_settings"].get("inventory_location_id"), matches)
            if len(obs["matching_product_ids"]) > 1:
                result, error, current = "ambiguous", "Multiple Shopify products match this SKU or style", None
            else:
                name, expected = str(field.get("field_name") or ""), str(field.get("expected_value") or "").strip()
                passed = False
                if name == "inventory_quantity":
                    try: passed = int(Decimal(expected)) == int(obs["inventory_quantity"])
                    except (InvalidOperation, TypeError, ValueError): passed = False
                    current = None if obs["inventory_quantity"] is None else str(obs["inventory_quantity"])
                elif name == "price":
                    try: passed = Decimal(str(obs["price"])) == Decimal(expected)
                    except (InvalidOperation, TypeError): passed = False
                    current = None if obs["price"] is None else str(obs["price"])
                elif name == "description": passed, current = obs["has_description"] and (not expected or re.sub(r"[^a-z0-9]+", "", expected.casefold()) in re.sub(r"[^a-z0-9]+", "", str(obs["description"] or "").casefold())), str(obs["description"] or "")
                elif name == "image": passed, current = obs["has_images"], "present" if obs["has_images"] else "missing"
                elif name == "variant":
                    wanted = {option_value(record.get(value)) for value in ("color", "size") if record.get(value)}
                    passed, current = wanted <= {option_value(value) for value in obs["options"].values()}, json.dumps(obs["options"])
                else: passed, current = bool(obs.get("title")), str(obs.get("title") or "")
                result, error = ("verified", None) if passed else ("mismatch", f"Live Shopify does not match expected {name}")
        field["verification"] = {"result": result, "observed": obs, "error": error, "current_value": current}
        counts[result] += 1; checked += 1

payload.update(status="verified", verified_at=datetime.now(timezone.utc).isoformat())
payload["verification"] = {"checked": checked, **counts, "errors": []}
(Path(os.environ["VIKTOR_OUTPUT_DIR"]) / "verified.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
print(json.dumps(payload["verification"]))
'''


def freshdesk_attachment(
    config: dict[str, Any], *, idempotency_key: str,
) -> tuple[dict[str, Any], list[tuple[dict[str, Any], bytes]]]:
    run = run_script(_code(config, FRESHDESK_STAGE), idempotency_key=idempotency_key, timeout_seconds=300)
    manifest = _json_artifact(run, "manifest.json", max_bytes=256 * 1024)
    if manifest.get("status") != "success":
        return manifest, []
    sources = manifest.get("sources") or [manifest]
    payloads = []
    for source in sources:
        artifact = _artifacts(run).get(str(source.get("artifact_name") or ""))
        if not artifact:
            raise ValueError("Viktor did not return a selected Freshdesk attachment")
        payloads.append((source, download_artifact(artifact, max_bytes=25 * 1024 * 1024)))
    return manifest, payloads


def normalize_attachment(config: dict[str, Any], *, idempotency_key: str) -> dict[str, Any]:
    run = run_script(_code(config, PARSE_STAGE), idempotency_key=idempotency_key, timeout_seconds=600)
    return _json_artifact(run, "normalized.json", max_bytes=50 * 1024 * 1024)


def verify_shopify(config: dict[str, Any], *, idempotency_key: str) -> dict[str, Any]:
    run = run_script(_code(config, SHOPIFY_STAGE), idempotency_key=idempotency_key, timeout_seconds=600)
    return _json_artifact(run, "verified.json", max_bytes=50 * 1024 * 1024)
