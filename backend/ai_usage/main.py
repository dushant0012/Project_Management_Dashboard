import hashlib
import asyncio
import csv
import io
import os
from typing import Literal
from functools import wraps
from contextlib import asynccontextmanager, suppress
from datetime import date
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from auth import require_admin
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from ai_usage.integrations.viktor_tasks import ViktorTasksService
from ai_usage.services.ownership import OwnershipStore, OwnershipInput
from ai_usage.config import Settings
from ai_usage.models import BudgetInput
from ai_usage.services.dashboard import DashboardService, cost_totals, daily_rows, dashboard_payload, filtered, filtered_routines
from ai_usage.integrations.viktor_people import ViktorPeopleService, PERIODS as PEOPLE_PERIODS


def export_cell(value):
    text = "" if value is None else str(value)
    # Provider-controlled text must not execute as an Excel formula.
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text


def csv_response(rows, filename):
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerows([[export_cell(v) for v in row] for row in rows])
    return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{filename}"'})


def create_app(settings=None, reader=None, api_reader=None, people_service=None, tasks_service=None):
    settings = settings or Settings.from_env()
    service = DashboardService(settings, reader, api_reader)
    people_service = people_service or ViktorPeopleService(settings)
    tasks_service = tasks_service or ViktorTasksService(settings)
    owners = OwnershipStore(settings.data_dir)

    @asynccontextmanager
    async def lifespan(app):
        async def poll():
            while True:
                try:
                    await asyncio.to_thread(service.refresh)
                except Exception:
                    # A later request/refresh exposes configuration errors without killing the server.
                    pass
                await asyncio.sleep(service.next_refresh_delay())
        task = asyncio.create_task(poll())
        yield
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task

    app = FastAPI(title="Orbit AI Usage Dashboard", version="0.1.0", lifespan=lifespan, dependencies=[Depends(require_admin)])
    app.state.service = service
    app.state.people_service = people_service
    app.add_middleware(CORSMiddleware, allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(","), allow_methods=["GET", "POST", "PUT"], allow_headers=["Content-Type"])

    def selected(start: date | None = None, end: date | None = None, provider: str | None = None, account: str | None = None, person: str | None = None, team: str | None = None, q: str | None = Query(default=None, max_length=300)):
        if start and end and start > end:
            raise HTTPException(422, "Start date must be on or before end date.")
        if start and end and (end - start).days >= 366:
            raise HTTPException(422, "Choose at most 366 days for the Viktor API usage window.")
        all_rows = service.all_records(start, end)
        return all_rows, filtered(all_rows, start, end, provider, account, person, team, q)

    @app.get("/health")
    def health():
        return {"status": "ok", "credentials_present": settings.credentials.is_file()}

    def coherent_snapshot(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            with service.lock:
                return fn(*args, **kwargs)
        return wrapped

    @app.get("/dashboard")
    @coherent_snapshot
    def dashboard(request: Request, start: date | None = None, end: date | None = None, provider: str | None = None, account: str | None = None, person: str | None = None, team: str | None = None, q: str | None = Query(default=None, max_length=300), page: int = Query(default=1, ge=1), page_size: int = Query(default=25, ge=1, le=100), sort_by: Literal["task", "provider_name", "person", "occurred_at", "quantity", "cost", "cost_status"] = "occurred_at", sort_direction: Literal["asc", "desc"] = "desc"):
        all_rows, rows = selected(start, end, provider, account, person, team, q)
        # Sort the complete filtered result before pagination; keep unknown values last.
        def sort_value(record):
            value = getattr(record, sort_by)
            if sort_by == "person":
                return (value or "Unattributed").casefold()
            return value.casefold() if isinstance(value, str) else value
        known = [r for r in rows if sort_value(r) is not None]
        missing = [r for r in rows if sort_value(r) is None]
        rows = sorted(known, key=sort_value, reverse=sort_direction == "desc") + missing
        routines = filtered_routines(service.all_routines(), **{k: request.query_params.get(k) for k in ["provider", "account", "person", "team", "q"]})
        payload=dashboard_payload(service, rows, all_rows, page, page_size, routines)
        person_period=settings.viktor_api_period if settings.viktor_api_period in PEOPLE_PERIODS else 'last_30_days'
        snapshot=people_service.get(person_period,poll=False)
        payload['person_usage']={key:snapshot.get(key) for key in ['status','period','named_people','named_identities','mapped_identities','identity_count','updated_at','stale']}
        return payload

    def check_people_period(period):
        if period not in PEOPLE_PERIODS:
            raise HTTPException(422,'Choose today, this_month, last_month, last_7_days, or last_30_days.')

    @app.get('/people')
    def people(period: str='last_30_days'):
        check_people_period(period)
        return people_service.get(period)

    @app.post('/people/refresh')
    def refresh_people(period: str='last_30_days'):
        check_people_period(period)
        return people_service.refresh(period)

    @app.post('/people/load')
    def load_people(period: str='last_30_days'):
        check_people_period(period)
        return people_service.load(period)

    @app.get('/activity')
    def activity(period: str='last_30_days', page: int=Query(default=1, ge=1, le=10000), provider: str | None=None, q: str=Query(default='', max_length=300)):
        if period not in PEOPLE_PERIODS | {'last_60_days', 'last_90_days', 'last_12_months', 'custom'}:
            raise HTTPException(422, 'Invalid activity period.')
        snapshot = (tasks_service.get(f'{period}:{page}') if period in PEOPLE_PERIODS and provider != 'grok'
                    else {'status': 'unavailable', 'message': 'Viktor task reports support up to 30 days.', 'tasks': [], 'has_next': False})
        rows = owners.apply(snapshot.get('tasks', [])) if provider in (None, '', 'viktor') else []
        routines = []
        if provider in (None, '', 'grok'):
            routines = owners.apply([{'id': 'grok:routine:' + hashlib.sha256((r.source_reference.split('&range=')[0] + '\n' + r.name + '\n' + (r.bot or '')).encode()).hexdigest(), 'provider': r.provider, 'provider_name': r.provider_name,
                'task': r.name, 'kind': 'routine_inventory', 'person': None, 'owner_source': 'not_reported',
                'bot': r.bot, 'schedule': r.schedule, 'usage_share': r.usage_share, 'runs_per_week': r.runs_per_week,
                'monthly_projected_usd': str(r.monthly_projected_usd) if r.monthly_projected_usd is not None else None,
                'allocation_is_upper_bound': r.allocation_is_upper_bound, 'source_reference': r.source_reference}
                for r in service.all_routines() if r.provider == 'grok'])
        def matches(row):
            return not q or q.casefold() in ' '.join(str(row.get(k) or '') for k in ['task','person','bot','schedule']).casefold()
        return {**{k:v for k,v in snapshot.items() if k != 'tasks'}, 'tasks': [r for r in rows if matches(r)],
                'routines': [r for r in routines if matches(r)], 'page': page,
                'coverage_note': 'Task credits are a separate breakdown, not added to daily totals. Grok shares describe its source-reported last 7 days; schedules and monthly allocations are not measured runs.'}

    @app.post('/activity/{operation}')
    def load_activity(operation: Literal['load','refresh'], period: str='last_30_days', page: int=Query(default=1, ge=1, le=10000)):
        check_people_period(period)
        return getattr(tasks_service, operation)(f'{period}:{page}')

    @app.put('/activity/owner')
    def assign_activity_owner(assignment: OwnershipInput):
        return owners.save(assignment)

    @app.get("/connections")
    def connections():
        return service.connections()

    @app.post("/refresh")
    def refresh():
        service.refresh(force=True)
        return service.connections()

    @app.get("/reports/{kind}.csv")
    def report(kind: str, request: Request, selection=Depends(selected)):
        _, records = selection
        if kind == "tasks":
            rows = [["Date", "Timestamp", "Provider", "Account", "Task", "Routine", "Person", "Team", "Quantity", "Unit", "Cost", "Currency", "Cost status", "Charge type", "Granularity", "Source"]]
            rows += [[r.usage_date, r.occurred_at.isoformat(), r.provider_name, r.account, r.task, r.routine, r.person or "Unattributed", r.team or "Unassigned", r.quantity, r.unit, r.cost, r.currency, r.cost_status, r.charge_type, r.granularity, r.source_reference] for r in records]
        elif kind == 'people':
            period=request.query_params.get('period','last_30_days')
            check_people_period(period)
            snapshot=people_service.get(period,poll=False)
            if 'users' not in snapshot:
                raise HTTPException(422,'Load the person-usage report before exporting.')
            query=request.query_params.get('q','').casefold()
            identity_kind=request.query_params.get('identity_kind')
            people_rows=[u for u in snapshot['users'] if (not identity_kind or u['identity_kind']==identity_kind) and (not query or query in ' '.join(str(u.get(k) or '') for k in ['name','email','chat_user_id','slack_user_id','source_name']).casefold())]
            rows=[['Period','Person / identity','Email','Source user ID','Original API name','Name source','Identity kind','Threads','Credits','Estimated USD','Share of report total','Updated at']]
            rows += [[period,u['name'],u['email'],u['slack_user_id'],u['source_name'],u['name_source'],u['identity_kind'],u['threads'],u['credits'],u['estimated_usd'],u['share'],snapshot['updated_at']] for u in people_rows]
        elif kind == "routines":
            routines = filtered_routines(service.all_routines(), **{k: request.query_params.get(k) for k in ["provider", "account", "person", "team", "q"]})
            rows = [["Routine", "Provider", "Bot", "Schedule", "Scheduled runs per week", "Approximate runs per day", "Source usage share (last 7 days)", "Estimated weekly USD allocation", "Projected monthly USD allocation", "Allocation is upper bound", "Paused", "Kind", "Source"]]
            rows += [[r.name, r.provider_name, r.bot, r.schedule, r.runs_per_week, r.runs_per_day, r.usage_share, r.weekly_allocated_usd, r.monthly_projected_usd, r.allocation_is_upper_bound, r.paused, r.kind, r.source_reference] for r in routines]
        elif kind == "daily":
            rows = [["Date", "Provider", "Records", "Task runs", "Native usage", "Currency", "Total", "Metered", "Subscriptions", "Estimated", "Unattributed"]]
            for provider in sorted({r.provider_name for r in records}):
                for day in daily_rows([r for r in records if r.provider_name == provider]):
                    for cost in day["costs"] or [{"currency": "UNKNOWN"}]:
                        rows.append([day["date"], provider, day["records"], day["task_runs"], "; ".join(u["quantity"] + " " + u["unit"] for u in day["usage"]), cost["currency"], *[cost.get(k) for k in ["total", "metered", "subscription", "estimated", "unattributed"]]])
        else:
            raise HTTPException(404, "Report not found.")
        return csv_response(rows, f"orbit-{kind}.csv")

    @app.post("/imports")
    async def import_report(request: Request, provider: str):
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 5 * 1024 * 1024:
                raise HTTPException(413, "CSV must be smaller than 5 MB.")
        try:
            return await asyncio.to_thread(service.import_csv, provider, bytes(body))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None

    @app.put("/budgets")
    def save_budget(budget: BudgetInput):
        return service.save_budget(budget)

    return app
