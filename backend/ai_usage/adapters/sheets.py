"""Provider-specific mappings without requiring changes to source sheets."""
import re
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from ai_usage.models import SourceConfig, UsageRecord, RoutineRecord

ALIASES = {
    "id": ["id", "record_id", "run_id", "task_id", "request_id"],
    "date": ["date", "timestamp", "datetime", "created_at", "started_at", "run_date", "usage_date", "date_time"],
    "time": ["time", "start_time"],
    "task": ["task", "task_name", "activity", "activity_name", "name"],
    "routine": ["routine", "routine_name", "workflow", "workflow_name", "automation"],
    "account": ["account", "account_name", "workspace", "workspace_name"],
    "person": ["person", "user", "user_name", "user_email", "email", "person_name"],
    "team": ["team", "department"],
    "quantity": ["quantity", "usage", "total_tokens", "tokens", "credits_used", "credits", "images", "messages"],
    "unit": ["unit", "usage_unit"],
    "cost": ["cost", "amount", "total_cost", "cost_usd", "cost_usd_amount", "metered_cost", "spend", "cost_usd_dollars"],
    "currency": ["currency", "currency_code"],
    "cost_status": ["cost_status", "cost_classification"],
    "charge_type": ["charge_type", "billing_type"],
    "granularity": ["granularity", "record_granularity"],
    "threads": ["threads", "thread_count"],
}


def key(value):
    return re.sub(r"[^a-z0-9]+", "_", str(value).strip().lower()).strip("_")


def number(value):
    if value is None or str(value).strip().lower() in {"", "n/a", "na", "—", "-", "unknown"}:
        return None
    cleaned = str(value).strip()
    cleaned = re.sub(r"^(?:USD|INR|EUR|GBP|[$€£₹])\s*", "", cleaned, flags=re.I)
    if "," in cleaned and not re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", cleaned):
        raise ValueError("Ambiguous number separators; use a numeric cell or an ungrouped decimal")
    cleaned = cleaned.replace(",", "")
    try:
        result = Decimal(cleaned)
        if not result.is_finite() or result < 0:
            raise ValueError("Expected a finite, nonnegative amount")
        return result
    except InvalidOperation:
        raise ValueError("Invalid numeric value") from None


def parse_datetime(value, source):
    tz = ZoneInfo(source.timezone)
    if isinstance(value, (int, float)):
        result = datetime(1899, 12, 30) + timedelta(days=value)
    else:
        text = str(value).strip()
        if source.date_format:
            result = datetime.strptime(text, source.date_format)
        else:
            # Reject ambiguous slash dates unless date_format is configured.
            result = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return (result.replace(tzinfo=tz) if result.tzinfo is None else result).astimezone(tz)


class SheetAdapter:
    provider_aliases = {}

    def __init__(self, source: SourceConfig):
        self.source = source

    def normalize(self, values, tab_title):
        source = self.source
        if source.source_kind == "routine_inventory":
            return self.normalize_routines(values)
        if len(values) < source.header_row:
            return [], {"headers": [], "mapping": {}, "errors": ["Configured header row was not found."], "rejected_rows": 0, "warnings": []}
        headers = [str(v).strip() for v in values[source.header_row - 1]]
        normalized = [key(h) for h in headers]
        mapping, errors = {}, []
        for field, aliases in ALIASES.items():
            if field in source.column_map:
                matches = [i for i, h in enumerate(headers) if h == source.column_map[field]]
            else:
                choices = set(aliases + self.provider_aliases.get(field, []))
                matches = [i for i, h in enumerate(normalized) if h in choices]
            if len(matches) == 1:
                mapping[field] = matches[0]
            elif len(matches) > 1:
                errors.append(f"Multiple columns match {field}; set column_map.{field} to the exact header.")
            elif field in source.column_map:
                errors.append(f"Configured column for {field} was not found.")
        if "date" not in mapping:
            errors.append("Map a date or timestamp column before importing.")
        if "cost" not in mapping and "quantity" not in mapping:
            errors.append("Map a cost or quantity column before importing.")
        diagnostics = {"headers": headers, "mapping": {k: headers[v] for k, v in mapping.items()}, "errors": errors, "rejected_rows": 0, "warnings": []}
        if errors:
            return [], diagnostics
        records, seen = [], set()
        for index, row in enumerate(values[source.header_row:], start=source.header_row + 1):
            if not any(str(v).strip() for v in row):
                continue
            def get(field):
                pos = mapping.get(field)
                return row[pos] if pos is not None and pos < len(row) else None
            def text(field):
                value = get(field)
                return str(value).strip() if value is not None else ""
            # Summary footers must not be added to task rows again.
            if text("date").lower() in {"total", "totals", "grand total", "subtotal"} or text("task").lower() in {"total", "grand total", "subtotal"}:
                diagnostics["warnings"].append(f"Row {index}: summary footer skipped.")
                continue
            try:
                occurred = parse_datetime(get("date"), source)
                if get("time") is not None and text("time"):
                    raw_time = get("time")
                    if isinstance(raw_time, (int, float)):
                        if not 0 <= raw_time < 1:
                            raise ValueError("Invalid time fraction")
                        occurred = occurred.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=raw_time)
                    else:
                        parsed_time = datetime.strptime(text("time"), "%H:%M:%S" if text("time").count(":") == 2 else "%H:%M").time()
                        occurred = occurred.replace(hour=parsed_time.hour, minute=parsed_time.minute, second=parsed_time.second)
                cost, quantity = number(get("cost")), number(get("quantity"))
                if cost is None and quantity is None:
                    raise ValueError("No cost or usage quantity")
                granularity = text("granularity") or source.granularity
                if granularity not in {"task_run", "daily_summary", "monthly_summary"}:
                    raise ValueError("Invalid record granularity")
                status = key(text("cost_status")) or source.default_cost_status or ("reported" if cost is not None else "unavailable")
                if status not in {"reported", "estimated", "subscription_covered", "unavailable"}:
                    raise ValueError("Invalid cost status")
                if status in {"unavailable", "subscription_covered"} and cost is not None:
                    raise ValueError("Unavailable or subscription-covered costs must be blank")
                if status in {"reported", "estimated"} and cost is None:
                    raise ValueError("Reported or estimated costs need an amount")
                charge_type = key(text("charge_type")) or "metered"
                if charge_type not in {"metered", "subscription"}:
                    raise ValueError("Invalid charge type")
                currency = (text("currency") or source.default_currency or "UNKNOWN").upper()
                if not text("currency") and not source.default_currency and "usd" in normalized[mapping.get("cost", 0)].split("_"):
                    currency = "USD"
                if currency != "UNKNOWN" and not re.fullmatch(r"[A-Z]{3}", currency):
                    raise ValueError("Currency must be a three-letter code")
                native_unit = text("unit") or source.default_unit
                if not native_unit and "quantity" in mapping:
                    quantity_header = normalized[mapping["quantity"]]
                    native_unit = next((u for u in ["tokens", "images", "messages", "credits"] if u in quantity_header.split("_")), None)
                source_id = text("id")
                record_id = f"{source.id}:{source_id}" if source_id else f"{source.id}:row:{index}"
                if record_id in seen:
                    raise ValueError("Duplicate source record ID")
                seen.add(record_id)
                person = text("person")
                if person.lower() in {"", "unknown", "unattributed", "shared", "n/a"}:
                    person = None
                records.append(UsageRecord(
                    id=record_id, provider=source.id, provider_name=source.name,
                    account=text("account") or f"{source.name} sheet", task=text("task") or ("Usage record" if granularity == "task_run" else granularity.replace("_", " ").title()),
                    routine=text("routine") or None, person=person, team=text("team") or None,
                    occurred_at=occurred, usage_date=occurred.date(), quantity=quantity, unit=native_unit,
                    cost=cost, currency=currency, cost_status=status, charge_type=charge_type, granularity=granularity,
                    source_reference=f"{source.url}&range={index}:{index}", source_row=index,
                    threads=number(get("threads")),
                ))
            except (ValueError, TypeError, OverflowError) as exc:
                diagnostics["rejected_rows"] += 1
                if len(diagnostics["warnings"]) < 20:
                    diagnostics["warnings"].append(f"Row {index}: {exc}")
        # Mixed summaries and task rows can overlap. Do not present a guessed total.
        if len({r.granularity for r in records}) > 1:
            diagnostics["errors"].append("Mixed task and summary granularities detected. Select a single-granularity tab or remove overlapping summary rows.")
            return [], diagnostics
        return records, diagnostics

    def normalize_routines(self, values):
        source = self.source
        headers = [str(h).strip() for h in values[source.header_row - 1]] if len(values) >= source.header_row else []
        columns = {"name": "Routine", "bot": "Bot", "schedule": "Schedule", "runs_per_week": "Runs a week", "runs_per_day": "About runs a day", "usage_share": "Share of all Grok Bot usage (last 7 days)"}
        mapping = {field: headers.index(header) for field, header in columns.items() if header in headers}
        info = {"headers": headers, "mapping": {k: headers[v] for k, v in mapping.items()}, "errors": [], "warnings": [], "rejected_rows": 0, "routines": []}
        if len(mapping) != len(columns):
            info["errors"] = ["Routine report headers changed; expected Routine, Bot, Schedule, run frequencies, and usage share."]
            return [], info
        for index, row in enumerate(values[source.header_row:], source.header_row + 1):
            def text(field):
                pos = mapping[field]
                return str(row[pos]).strip() if pos < len(row) and row[pos] is not None else ""
            if not text("name"):
                continue
            inventory = RoutineRecord(
                id=f"{source.id}:routine:{index}", provider=source.id, provider_name=source.name,
                name=text("name"), bot=text("bot") or None, schedule=text("schedule") or None,
                runs_per_week=text("runs_per_week") or None, runs_per_day=text("runs_per_day") or None,
                usage_share=text("usage_share") or None, paused="paused" in (text("schedule") + text("runs_per_week")).lower(),
                kind="routine" if text("bot") or text("schedule") else "non_routine",
                source_reference=f"{source.url}&range={index}:{index}", source_row=index,
            )
            info["routines"].append(inventory)
        return [], info


class ViktorAdapter(SheetAdapter):
    provider_aliases = {"task": ["viktor_task", "action"], "routine": ["routine_title"]}


class GrokAdapter(SheetAdapter):
    provider_aliases = {"task": ["grok_task", "query_name"], "routine": ["bot_routine"]}


def adapter_for(source):
    return {"viktor": ViktorAdapter, "grok": GrokAdapter}.get(source.id, SheetAdapter)(source)

