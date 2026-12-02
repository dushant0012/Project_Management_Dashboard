import csv
import hashlib
import io
import json
import os
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timezone, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from ai_usage.adapters.sheets import adapter_for
from ai_usage.integrations.google_sheets import GoogleSheetsReader, SheetReadError
from ai_usage.models import SourceConfig, UsageRecord
from ai_usage.integrations.viktor_api import ViktorAPIReader
from ai_usage.adapters.viktor_api import normalize_usage
from ai_usage.services.allocations import allocate_routines


class DashboardService:
    def __init__(self, settings, reader=None, api_reader=None):
        self.settings = settings
        self.reader = reader or GoogleSheetsReader(settings.credentials)
        self.api_reader = api_reader or ViktorAPIReader(settings)
        self.lock = threading.RLock()
        self.snapshots = {}
        self.routine_snapshots = {}
        self.statuses = {}
        self.last_refresh = 0
        self.source_refresh_times = {}
        self.active_window = (None, None)
        self.source_versions = {}
        self.api_summaries = {}
        self.sources = self._sources()
        self.manual = self._load("manual.json", {})
        self.budgets = self._load("budgets.json", {})

    def _sources(self):
        return [SourceConfig.model_validate(s) for s in json.loads(self.settings.sheets_config.read_text(encoding="utf-8"))["sources"]]

    def _load(self, name, default):
        path = self.settings.data_dir / name
        if not path.exists():
            return default
        return json.loads(path.read_text(encoding="utf-8"))

    def _save(self, name, value):
        self.settings.data_dir.mkdir(parents=True, exist_ok=True)
        path = self.settings.data_dir / name
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, path)

    def refresh(self, force=False, window=None):
        with self.lock:
            requested_window = self.active_window if window is None else window
            self.active_window = requested_window
            self.sources = self._sources()
            for source in self.sources:
                version = (source.transport, source.spreadsheet_id, source.sheet_gid, source.source_kind, requested_window if source.transport == "viktor_api" else None)
                changed = self.source_versions.get(source.id) != version
                interval = source.refresh_seconds or self.settings.refresh_seconds
                elapsed = time.monotonic() - self.source_refresh_times.get(source.id, float('-inf'))
                if not force and not changed and elapsed < interval:
                    continue
                if changed:
                    self.snapshots.pop(source.id, None)
                    self.routine_snapshots.pop(source.id, None)
                    self.statuses.pop(source.id, None)
                    self.api_summaries.pop(source.id, None)
                self.source_versions[source.id] = version
                previous = self.statuses.get(source.id, {})
                status = {
                    "id": source.id, "name": source.name, "url": source.url,
                    "sheet_gid": source.sheet_gid, "status": "pending",
                    "transport": source.transport,
                    "refresh_interval_seconds": interval,
                    "last_attempt_at": datetime.now(timezone.utc).isoformat(),
                    "last_success_at": previous.get("last_success_at"),
                    "headers": previous.get("headers", []), "mapping": previous.get("mapping", {}),
                    "errors": [], "warnings": [], "rejected_rows": 0,
                }
                try:
                    if source.transport == "viktor_api":
                        start, end = requested_window
                        start_time = end_time = None
                        if start or end:
                            tz = ZoneInfo(source.timezone)
                            end = end or datetime.now(tz).date()
                            start = start or end - timedelta(days=29)
                            if start > end or (end - start).days >= 366:
                                raise SheetReadError("window_invalid", "Viktor usage windows must cover between 1 and 366 days.")
                            start_time = datetime.combine(start, datetime.min.time(), tz)
                            end_time = datetime.combine(end + timedelta(days=1), datetime.min.time(), tz)
                        summary, daily = self.api_reader.fetch(source, start_time, end_time)
                        try:
                            rate = self.settings.viktor_rate()
                        except (ValueError, ArithmeticError):
                            raise SheetReadError("configuration_error", "VIKTOR_USD_PER_CREDIT must be a positive decimal.") from None
                        records, normalized_summary = normalize_usage(source, summary, daily, rate)
                        self.api_summaries[source.id] = normalized_summary
                        title = "Viktor usage API · summary + daily"
                        diagnostics = {"headers": [], "mapping": {}, "errors": [], "warnings": [], "rejected_rows": 0}
                    else:
                        title, values = self.reader.read(source)
                        records, diagnostics = adapter_for(source).normalize(values, title)
                    routines = diagnostics.pop("routines", [])
                    routines = allocate_routines(routines, source.monthly_subscription_usd, source.weekly_allocation_usd)
                    status.update(diagnostics)
                    status["tab_title"] = title
                    if diagnostics["errors"]:
                        status["status"] = "mapping_required"
                        status["message"] = "Review the column mapping in backend/config/sheets.json."
                    elif diagnostics["rejected_rows"] and not records:
                        status["status"] = "invalid_rows"
                        status["message"] = "No valid rows could be imported. Review date formats and row warnings."
                    else:
                        self.snapshots[source.id] = records
                        self.routine_snapshots[source.id] = routines
                        status["status"] = "partial" if diagnostics["rejected_rows"] else "connected"
                        if diagnostics["rejected_rows"]:
                            status["message"] = "Some rows were rejected; totals cover accepted rows only."
                        elif source.transport == "viktor_api":
                            status["message"] = "Daily usage checked against the API summary. USD values use the configured credit rate and are estimates, not subscription invoices."
                        elif source.source_kind == "routine_inventory":
                            status["message"] = "Routine schedules and source-reported usage shares loaded. This tab supplies no dated runs or costs."
                        elif source.granularity == "monthly_summary":
                            status["message"] = "Monthly credit summaries loaded. USD values are source estimates, not billed charges."
                        else:
                            status["message"] = "Read-only Google Sheets connection is ready."
                        status["last_success_at"] = datetime.now(timezone.utc).isoformat()
                except SheetReadError as exc:
                    status.update(status=exc.status, message=str(exc))
                except Exception:
                    # Do not expose credential details, tokens, or Google response bodies.
                    status.update(status="read_error", message="The sheet could not be processed. Check its configuration and try again.")
                status["stale"] = source.id in self.snapshots and status["status"] not in {"connected", "partial"}
                status["usage_record_count"] = len(self.snapshots.get(source.id, []))
                status["routine_count"] = len(self.routine_snapshots.get(source.id, []))
                status["record_count"] = status["usage_record_count"] + status["routine_count"]
                status["source_kind"] = source.source_kind
                status["granularity"] = source.granularity
                cached = self.snapshots.get(source.id, [])
                status["data_through_date"] = max((r.usage_date.isoformat() for r in cached), default=None)
                status["manual_record_count"] = len(self.manual.get(source.id, {}).get("records", []))
                if source.transport == "viktor_api":
                    status["usage_summary"] = self.api_summaries.get(source.id)
                    status["window_label"] = " to ".join(str(d or "open") for d in requested_window) if any(requested_window) else self.settings.viktor_api_period
                self.statuses[source.id] = status
                self.source_refresh_times[source.id] = time.monotonic()
                status["next_refresh_at"] = (datetime.now(timezone.utc) + timedelta(seconds=interval)).isoformat()
            self.last_refresh = time.monotonic()

    def next_refresh_delay(self):
        """Wake for the next source deadline; periodically recheck configuration."""
        with self.lock:
            now = time.monotonic()
            remaining = [
                (source.refresh_seconds or self.settings.refresh_seconds)
                - (now - self.source_refresh_times.get(source.id, float('-inf')))
                for source in self.sources
            ]
            return max(1, min([30, *remaining]))

    def all_records(self, start=None, end=None):
        self.refresh(window=(start, end))
        with self.lock:
            records = []
            for source in self.sources:
                if source.id in self.snapshots:
                    records.extend(self.snapshots[source.id])
                elif source.transport != "viktor_api":
                    records.extend(UsageRecord.model_validate(r) for r in self.manual.get(source.id, {}).get("records", []))
            return records

    def all_routines(self):
        self.refresh()
        with self.lock:
            return [r for source in self.sources for r in self.routine_snapshots.get(source.id, [])]

    def connections(self):
        self.refresh()
        with self.lock:
            return [{**s, "manual_record_count": len(self.manual.get(s["id"], {}).get("records", []))} for s in self.statuses.values()]

    def import_csv(self, provider, content):
        with self.lock:
            source = next((s for s in self.sources if s.id == provider), None)
            if not source:
                raise ValueError("Choose Viktor or Grok.")
            if source.transport == "viktor_api":
                raise ValueError("Viktor uses its usage API. CSV fallback is disabled to avoid mixing monthly sheet totals with daily API totals.")
            if provider in self.snapshots:
                raise ValueError("This provider has a sheet snapshot. CSV fallback cannot be combined with live records because they may overlap.")
            try:
                rows = list(csv.reader(io.StringIO(content.decode("utf-8-sig")), strict=True))
            except (UnicodeDecodeError, csv.Error):
                raise ValueError("Use a UTF-8 comma-separated CSV file.") from None
            records, diagnostics = adapter_for(source).normalize(rows, "CSV import")
            if diagnostics["errors"] or diagnostics["rejected_rows"]:
                raise ValueError("CSV was not saved. " + "; ".join(diagnostics["errors"] + diagnostics["warnings"][:5]))
            if not records:
                raise ValueError("CSV contains no usage records.")
            digest = hashlib.sha256(content).hexdigest()
            if self.manual.get(provider, {}).get("hash") == digest:
                return {"records_imported": len(records), "duplicate": True}
            for record in records:
                record.source_reference = f"CSV import {digest[:12]}, row {record.source_row}"
            replacement = {**self.manual, provider: {"hash": digest, "imported_at": datetime.now(timezone.utc).isoformat(), "records": [r.model_dump(mode="json") for r in records]}}
            self._save("manual.json", replacement)
            self.manual = replacement
            return {"records_imported": len(records), "duplicate": False}

    def save_budget(self, budget):
        with self.lock:
            key = f"{budget.month}:{budget.currency}"
            updated = {**self.budgets, key: budget.model_dump(mode="json")}
            self._save("budgets.json", updated)
            self.budgets = updated
        return budget


def filtered(records, start=None, end=None, provider=None, account=None, person=None, team=None, q=None):
    query = (q or "").casefold()
    return sorted([
        r for r in records
        if (not start or r.usage_date >= start)
        and (not end or r.usage_date <= end)
        and (not provider or r.provider == provider)
        and (not account or r.account == account)
        and (not person or (r.person or "Unattributed") == person)
        and (not team or (r.team or "Unassigned") == team)
        and (not query or query in " ".join(str(v or "") for v in [r.task, r.routine, r.person, r.team, r.account, r.provider_name]).casefold())
    ], key=lambda r: (r.occurred_at, r.cost or Decimal(0), r.id), reverse=True)


def cost_totals(records):
    buckets = {}
    for r in records:
        if r.cost is None:
            continue
        b = buckets.setdefault(r.currency, {"currency": r.currency, "total": Decimal(0), "metered": Decimal(0), "subscription": Decimal(0), "estimated": Decimal(0), "unattributed": Decimal(0)})
        b["total"] += r.cost
        b[r.charge_type] += r.cost
        if r.cost_status == "estimated":
            b["estimated"] += r.cost
        if not r.person:
            b["unattributed"] += r.cost
    return [{k: (str(v) if isinstance(v, Decimal) else v) for k, v in b.items()} for _, b in sorted(buckets.items())]


def filtered_routines(routines, provider=None, account=None, person=None, team=None, q=None):
    query = (q or "").casefold()
    return [r for r in routines if (not provider or r.provider == provider)
            and (not account or r.bot == account)
            and (not person or person == "Unattributed")
            and (not team or team == "Unassigned")
            and (not query or query in " ".join([r.name, r.bot or "", r.schedule or "", r.provider_name]).casefold())]


def grouped(records, field):
    groups = defaultdict(list)
    for r in records:
        value = getattr(r, field)
        groups[value or ("Unattributed" if field == "person" else "Unassigned")].append(r)
    return [{"name": name, "records": len(rows), "task_runs": sum(r.granularity == "task_run" for r in rows), "costs": cost_totals(rows), "usage": native_totals(rows), "providers": sorted({r.provider_name for r in rows}), "teams": sorted({r.team or "Unassigned" for r in rows})} for name, rows in sorted(groups.items())]


def native_totals(records):
    quantities = defaultdict(Decimal)
    for r in records:
        if r.quantity is not None:
            quantities[r.unit or "unspecified units"] += r.quantity
    return [{"unit": k, "quantity": str(v)} for k, v in sorted(quantities.items())]


def daily_rows(records):
    days = defaultdict(list)
    for r in records:
        if r.granularity == "monthly_summary":
            continue
        days[r.usage_date.isoformat()].append(r)
    return [{"date": day, "records": len(rows), "task_runs": sum(r.granularity == "task_run" for r in rows), "providers": sorted({r.provider_name for r in rows}), "costs": cost_totals(rows), "usage": native_totals(rows)} for day, rows in sorted(days.items())]


def monthly_rows(records):
    months = defaultdict(list)
    for row in records:
        months[row.usage_date.strftime("%Y-%m")].append(row)
    return [{"date": month + "-01", "month": month, "records": len(rows), "costs": cost_totals(rows), "usage": native_totals(rows)} for month, rows in sorted(months.items())]


def dashboard_payload(service, records, all_rows, page=1, page_size=25, routines=None):
    days = daily_rows(records)
    routines = routines or []
    providers = [{**g, "id": next(r.provider for r in records if r.provider_name == g["name"])} for g in grouped(records, "provider_name")]
    for source_id in sorted({r.provider for r in routines}):
        if not any(p["id"] == source_id for p in providers):
            providers.append({"id": source_id, "name": next(r.provider_name for r in routines if r.provider == source_id), "records": 0, "costs": []})
    for provider in providers:
        provider["routines"] = sum(r.provider == provider["id"] and r.kind == "routine" for r in routines)
        source=next((s for s in service.sources if s.id==provider['id']),None)
        provider['monthly_subscription_usd']=str(source.monthly_subscription_usd) if source and source.monthly_subscription_usd is not None else None
    return {
        "costs": cost_totals(records), "native_usage": native_totals(records),
        "total_records": len(records), "task_runs": sum(r.granularity == "task_run" for r in records),
        "unattributed_records": sum(not r.person for r in records),
        "unknown_cost_records": sum(r.cost is None for r in records),
        "active_people": len({r.person for r in records if r.person}),
        "daily": days, "people": grouped(records, "person"), "accounts": grouped(records, "account"),
        "monthly": monthly_rows(records),
        "providers": providers,
        "routines": [r.model_dump(mode="json") for r in routines],
        "total_routines": sum(r.kind == "routine" for r in routines),
        "threads": str(sum((r.threads or Decimal(0) for r in records), Decimal(0))),
        "viktor_summary": service.api_summaries.get("viktor"),
        "subscriptions": [{"provider":s.id,"provider_name":s.name,"monthly_usd":str(s.monthly_subscription_usd),"weekly_allocation_usd":str(s.weekly_allocation_usd) if s.weekly_allocation_usd is not None else None} for s in service.sources if s.monthly_subscription_usd is not None],
        "records": [r.model_dump(mode="json") for r in records[(page - 1) * page_size:page * page_size]],
        "page": page, "page_size": page_size,
        "connections": service.connections(), "budgets": list(service.budgets.values()),
        "options": {
            "providers": [{"id": s.id, "name": s.name} for s in service.sources],
            "accounts": sorted({r.account for r in all_rows}),
            "people": sorted({r.person or "Unattributed" for r in all_rows}),
            "teams": sorted({r.team or "Unassigned" for r in all_rows}),
            "min_date": min((r.usage_date.isoformat() for r in all_rows), default=None),
            "max_date": max((r.usage_date.isoformat() for r in all_rows), default=None),
        },
        "budget_spending": {b["month"] + ":" + b["currency"]: next((c["total"] for c in cost_totals([r for r in all_rows if r.usage_date.strftime("%Y-%m") == b["month"]]) if c["currency"] == b["currency"]), "0") for b in service.budgets.values()},
        "generated_at": datetime.now(timezone.utc).isoformat(), "timezone": service.settings.timezone,
    }

