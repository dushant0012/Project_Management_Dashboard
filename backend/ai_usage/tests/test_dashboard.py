import json
from datetime import date
from decimal import Decimal
from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from ai_usage.adapters.sheets import adapter_for, number
from ai_usage.config import Settings
from ai_usage.integrations.google_sheets import GoogleSheetsReader, SheetReadError
from ai_usage.main import create_app as original_create_app
from auth import require_admin

def create_app(*args, **kwargs):
    app = original_create_app(*args, **kwargs)
    app.dependency_overrides[require_admin] = lambda: {"id": 1, "role": "admin"}
    return app

from ai_usage.models import SourceConfig
from ai_usage.services.dashboard import DashboardService, cost_totals, daily_rows

SOURCE = SourceConfig(id="viktor", name="Viktor", spreadsheet_id="test-sheet", sheet_gid=1346703078)
ROWS = [
    ["Date", "Task", "Person", "Team", "Quantity", "Unit", "Cost", "Currency", "Cost status", "Account"],
    ["2026-11-10T10:00:00+05:30", "Operations digest", "Alex", "Operations", 15, "credits", "1.25", "USD", "reported", "Ops"],
    ["2026-11-11", "Shared routine", "", "", 12, "credits", "2.00", "USD", "estimated", "Ops"],
    ["2026-11-11", "Covered task", "Alex", "Operations", 7, "messages", "", "USD", "subscription_covered", "Ops"],
    ["2026-11-11", "Other currency", "Maya", "Design", 10, "tokens", "10.00", "EUR", "reported", "Creative"],
    ["2026-11-11", "Confirmed free", "Maya", "Design", 1, "images", "0", "USD", "reported", "Creative"],
]


class Reader:
    fail = False
    def read(self, source):
        if self.fail:
            raise SheetReadError("network_error", "Test network failure")
        return "Existing tab", ROWS if source.id == "viktor" else [ROWS[0]]


@pytest.fixture
def settings(tmp_path):
    config = tmp_path / "sheets.json"
    config.write_text(json.dumps({"sources": [SOURCE.model_dump()]}), encoding="utf-8")
    return Settings(credentials=tmp_path / "missing.json", sheets_config=config, data_dir=tmp_path / "data")


def test_missing_credentials_is_a_useful_empty_state(settings):
    app = create_app(settings)
    response = TestClient(app).get("/dashboard")
    assert response.status_code == 200
    data = response.json()
    assert data["records"] == [] and data["costs"] == []
    assert data["connections"][0]["status"] == "credentials_missing"
    assert "private_key" not in response.text


def test_costs_units_and_unattributed_are_not_guessed():
    records, info = adapter_for(SOURCE).normalize(ROWS, "Existing tab")
    assert not info["errors"] and not info["rejected_rows"]
    assert records[1].person is None
    assert records[2].cost is None
    assert records[4].cost == Decimal("0")
    totals = {c["currency"]: c for c in cost_totals(records)}
    assert totals["USD"]["total"] == "3.25"
    assert totals["USD"]["estimated"] == "2.00"
    assert totals["USD"]["unattributed"] == "2.00"
    assert totals["EUR"]["total"] == "10.00"


def test_conflicting_columns_require_explicit_mapping():
    rows = [["Date", "Cost", "Credits", "Tokens"], ["2026-11-11", 2, 10, 20]]
    records, info = adapter_for(SOURCE).normalize(rows, "tab")
    assert not records and any("Multiple columns match quantity" in e for e in info["errors"])
    mapped = SOURCE.model_copy(update={"column_map": {"quantity": "Credits"}})
    records, info = adapter_for(mapped).normalize(rows, "tab")
    assert not info["errors"] and records[0].unit == "credits"
    assert records[0].currency == "UNKNOWN"


def test_serial_dates_separate_time_and_timezone():
    rows = [["Date", "Time", "Tokens"], [46337, 0.5, 10]]
    records, info = adapter_for(SOURCE).normalize(rows, "tab")
    assert not info["rejected_rows"]
    assert records[0].occurred_at.hour == 12
    assert str(records[0].occurred_at.utcoffset()) == "5:30:00"


def test_slash_dates_need_an_explicit_format():
    rows = [["Date", "Cost"], ["11/12/2026", 1]]
    records, info = adapter_for(SOURCE).normalize(rows, "tab")
    assert not records and info["rejected_rows"] == 1
    records, info = adapter_for(SOURCE.model_copy(update={"date_format": "%d/%m/%Y"})).normalize(rows, "tab")
    assert records[0].usage_date == date(2026, 12, 11)


def test_duplicate_ids_invalid_rows_and_totals_are_visible():
    rows = [["ID", "Date", "Cost"], ["a", "2026-11-11", 1], ["a", "2026-11-11", 2], ["b", "bad date", 5], ["", "Total", 8]]
    records, info = adapter_for(SOURCE).normalize(rows, "tab")
    assert len(records) == 1 and info["rejected_rows"] == 2
    assert any("summary footer" in w for w in info["warnings"])


def test_mixed_summary_and_task_rows_do_not_double_count():
    rows = [["Date", "Cost", "Granularity"], ["2026-11-11", 1, "task_run"], ["2026-11-11", 1, "daily_summary"]]
    records, info = adapter_for(SOURCE).normalize(rows, "tab")
    assert not records and "Mixed task" in info["errors"][0]


def test_failed_refresh_retains_and_marks_stale_snapshot(settings):
    reader = Reader()
    service = DashboardService(settings, reader)
    service.refresh(force=True)
    assert service.connections()[0]["status"] == "connected"
    reader.fail = True
    service.refresh(force=True)
    assert service.connections()[0]["stale"] is True
    assert len(service.all_records()) == 5


def test_hourly_sheet_cadence_is_independent_of_other_sources_and_filters(settings, monkeypatch):
    clock = [0.0]
    monkeypatch.setattr('ai_usage.services.dashboard.time.monotonic', lambda: clock[0])
    grok = SOURCE.model_copy(update={'id': 'grok', 'name': 'Grok', 'refresh_seconds': 3600})
    settings.sheets_config.write_text(json.dumps({'sources': [SOURCE.model_dump(), grok.model_dump()]}))

    class CountingReader(Reader):
        def __init__(self): self.calls = []
        def read(self, source):
            self.calls.append(source.id)
            return super().read(source)

    reader = CountingReader()
    service = DashboardService(settings, reader)
    service.refresh()
    assert reader.calls == ['viktor', 'grok']
    clock[0] = 300
    service.refresh()
    assert reader.calls == ['viktor', 'grok', 'viktor']
    service.all_records(date(2026, 11, 1), date(2026, 11, 2))
    assert reader.calls.count('grok') == 1
    clock[0] = 3599
    service.refresh()
    assert reader.calls.count('grok') == 1
    assert service.next_refresh_delay() == 1
    clock[0] = 3600
    service.refresh()
    assert reader.calls.count('grok') == 2
    assert service.statuses['grok']['refresh_interval_seconds'] == 3600
    reader.fail = True
    service.refresh(force=True)
    assert reader.calls.count('grok') == 3
    assert service.statuses['grok']['stale']
    service.refresh()
    assert reader.calls.count('grok') == 3
    clock[0] = 7200
    reader.fail = False
    service.refresh()
    assert reader.calls.count('grok') == 4
    assert not service.statuses['grok']['stale']


def test_filters_and_csv_use_the_same_records(settings):
    client = TestClient(create_app(settings, Reader()))
    query = "?start=2026-11-11&end=2026-11-11&person=Alex"
    data = client.get("/dashboard" + query).json()
    assert data["total_records"] == 1 and data["costs"] == []
    csv = client.get("/reports/tasks.csv" + query)
    assert "Covered task" in csv.text and "Operations digest" not in csv.text
    assert client.get("/dashboard?start=2026-12-01&end=2026-11-01").status_code == 422


def test_csv_import_is_atomic_idempotent_and_survives_restart(settings):
    client = TestClient(create_app(settings))
    payload = b"Date,Task,Cost,Currency\n2026-11-11,Report,2.15,USD\n"
    assert client.post("/imports?provider=viktor", content=payload).json()["records_imported"] == 1
    assert client.post("/imports?provider=viktor", content=payload).json()["duplicate"] is True
    invalid = b"Date,Task,Cost\nbad,Report,1\n"
    assert client.post("/imports?provider=viktor", content=invalid).status_code == 422
    assert client.get("/dashboard").json()["total_records"] == 1
    fresh = TestClient(create_app(settings))
    assert fresh.get("/dashboard").json()["total_records"] == 1


def test_successful_sheet_read_replaces_csv_fallback(settings):
    client = TestClient(create_app(settings))
    client.post("/imports?provider=viktor", content=b"Date,Cost\n2026-11-11,999\n")
    live = TestClient(create_app(settings, Reader()))
    assert live.get("/dashboard").json()["total_records"] == 5
    assert live.post("/imports?provider=viktor", content=b"Date,Cost\n2026-11-11,999\n").status_code == 422


def test_exports_escape_formulas(settings):
    client = TestClient(create_app(settings))
    client.post("/imports?provider=viktor", content=b"Date,Task,Cost\n2026-11-11,=HYPERLINK(1),2\n")
    assert "'=HYPERLINK(1)" in client.get("/reports/tasks.csv").text


def test_budgets_use_whole_month_independent_of_filters(settings):
    client = TestClient(create_app(settings, Reader()))
    budget = {"month": "2026-11", "currency": "USD", "amount": "4.00", "warning_percent": 80}
    assert client.put("/budgets", json=budget).status_code == 200
    data = client.get("/dashboard?person=Maya").json()
    assert data["budget_spending"]["2026-11:USD"] == "3.25"
    budget["amount"] = 0
    assert client.put("/budgets", json=budget).status_code == 422


def test_google_reader_selects_exact_gid_and_quotes_tab_title(settings, monkeypatch):
    settings.credentials.write_text("{}")
    calls = []
    class Response:
        status_code = 200
        def __init__(self, data): self.data = data
        def json(self): return self.data
    class Session:
        def __init__(self, credentials): pass
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def get(self, url, **kwargs):
            calls.append((url, kwargs))
            if len(calls) == 1:
                return Response({"sheets": [{"properties": {"sheetId": 1, "title": "Wrong tab"}}, {"properties": {"sheetId": SOURCE.sheet_gid, "title": "Viktor's Log"}}]})
            return Response({"values": ROWS})
    monkeypatch.setattr("ai_usage.integrations.google_sheets.service_account.Credentials.from_service_account_file", lambda *a, **kw: "test")
    monkeypatch.setattr("ai_usage.integrations.google_sheets.AuthorizedSession", Session)
    title, values = GoogleSheetsReader(settings.credentials).read(SOURCE)
    assert title == "Viktor's Log" and values == ROWS
    assert calls[1][0].endswith(quote("'Viktor''s Log'", safe=""))
    assert calls[1][1]["params"]["valueRenderOption"] == "UNFORMATTED_VALUE"


def test_monthly_summaries_are_not_fabricated_daily_costs():
    source = SOURCE.model_copy(update={"granularity": "monthly_summary"})
    records, _ = adapter_for(source).normalize([["Date", "Cost"], ["2026-11-01", 100]], "tab")
    assert cost_totals(records)[0]["total"] == "100"
    assert daily_rows(records) == []


def test_viktor_exact_monthly_headers_preserve_estimates_and_threads():
    source = SOURCE.model_copy(update={"granularity": "monthly_summary", "default_cost_status": "estimated", "default_currency": "USD", "default_unit": "credits", "column_map": {"date": "Month", "task": "Channel / source", "quantity": "Credits", "cost": "Est. value (USD)", "threads": "Threads"}})
    rows = [["Month", "Month key", "Channel / source", "Threads", "Credits", "Est. value (USD)", "Avg credits / thread"], [46235, 46235, "Slack: operations", 5, 200, 0.50, 40]]
    records, info = adapter_for(source).normalize(rows, "Channels & Workflows")
    assert not info["errors"] and info["rejected_rows"] == 0
    assert records[0].usage_date == date(2026, 8, 1)
    assert records[0].cost_status == "estimated" and records[0].threads == 5
    assert records[0].granularity == "monthly_summary" and daily_rows(records) == []


def test_grok_routines_stay_undated_and_do_not_become_costs(settings):
    grok = SOURCE.model_copy(update={"id": "grok", "name": "Grok", "source_kind": "routine_inventory"})
    settings.sheets_config.write_text(json.dumps({"sources": [SOURCE.model_dump(), grok.model_dump()]}))
    rows = [["Routine", "Bot", "Schedule", "Runs a week", "About runs a day", "Share of all Grok Bot usage (last 7 days)"], ["Queue review", "Replies Bot", "Hourly", "105", "15", "11%"], ["Inventory sync", "Inventory Bot", "Daily (now paused)", "paused", "0", "<1%"], ["Not from a routine", "", "", "", "", "62%"]]
    class MixedReader(Reader):
        def read(self, source):
            return ("Usage per routine", rows) if source.id == "grok" else super().read(source)
    client = TestClient(create_app(settings, MixedReader()))
    data = client.get('/dashboard?provider=grok&start=2026-11-01').json()
    assert data['total_records'] == 0 and data['costs'] == []
    assert data['total_routines'] == 2 and len(data['routines']) == 3
    assert data['routines'][1]['paused'] is True and data['routines'][1]['usage_share'] == '<1%'
    assert data['routines'][2]['kind'] == 'non_routine'
    assert data['connections'][1]['status'] == 'connected'
    searched = client.get('/dashboard?provider=grok&q=Queue').json()
    assert len(searched['routines']) == 1
    report = client.get('/reports/routines.csv?provider=grok&q=Queue')
    assert report.status_code == 200 and 'Queue review' in report.text and 'Inventory sync' not in report.text


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-1", "bad", "1,23"])
def test_invalid_numeric_values_are_rejected(value):
    with pytest.raises(ValueError): number(value)

def test_usage_sort_orders_full_result_before_pagination(settings):
    class ManyRows:
        def read(self, source):
            return 'Usage', [['Date', 'Task', 'Cost', 'Currency']] + [
                ['2026-11-10', f'Task {i:02}', str(i), 'USD'] for i in range(40)]
    client = TestClient(create_app(settings, ManyRows()))
    first = client.get('/dashboard?sort_by=cost&sort_direction=asc&page_size=25').json()
    second = client.get('/dashboard?sort_by=cost&sort_direction=asc&page_size=25&page=2').json()
    assert [float(r['cost']) for r in first['records']] == list(range(25))
    assert [float(r['cost']) for r in second['records']] == list(range(25, 40))
    descending = client.get('/dashboard?sort_by=cost&sort_direction=desc&page_size=25').json()
    assert [float(r['cost']) for r in descending['records']] == list(range(39, 14, -1))
    assert first['costs'] == descending['costs']
    assert client.get('/dashboard?sort_by=not_a_field').status_code == 422


def test_usage_sort_keeps_missing_costs_last(settings):
    client = TestClient(create_app(settings, Reader()))
    for direction in ['asc', 'desc']:
        rows = client.get(f'/dashboard?sort_by=cost&sort_direction={direction}').json()['records']
        assert rows[-1]['cost'] is None
        values = [float(r['cost']) for r in rows if r['cost'] is not None]
        assert values == sorted(values, reverse=direction == 'desc')
