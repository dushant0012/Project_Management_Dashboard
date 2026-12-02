import json
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
import requests
from fastapi.testclient import TestClient

from ai_usage.adapters.viktor_api import normalize_usage
from ai_usage.config import Settings
from ai_usage.integrations.google_sheets import SheetReadError
from ai_usage.integrations.viktor_api import API_BASE, ViktorAPIReader
from ai_usage.main import create_app as original_create_app
from auth import require_admin

def create_app(*args, **kwargs):
    app = original_create_app(*args, **kwargs)
    app.dependency_overrides[require_admin] = lambda: {"id": 1, "role": "admin"}
    return app

from ai_usage.models import SourceConfig
from ai_usage.services.dashboard import DashboardService

SOURCE = SourceConfig(id='viktor',name='Viktor',spreadsheet_id='old-sheet',sheet_gid=1,transport='viktor_api',granularity='daily_summary')
WINDOW = {'period':'last_30_days','start_time':'2026-11-01T00:00:00+05:30','end_time':'2026-11-03T00:00:00+05:30','timezone':'Asia/Kolkata'}
SUMMARY = {'window':WINDOW,'total_credits':30,'breakdown':{'one_off_credits':20,'scheduled_task_credits':8,'media_credits':2,'spaces_credits':0}}
DAILY = {'window':WINDOW,'total_credits':30,'days':[
    {'date':'2026-11-01','total_credits':10,'one_off_credits':7,'scheduled_task_credits':2,'media_credits':1,'spaces_credits':0},
    {'date':'2026-11-02','total_credits':20,'one_off_credits':13,'scheduled_task_credits':6,'media_credits':1,'spaces_credits':0},
]}


@pytest.fixture
def settings(tmp_path):
    config=tmp_path/'sources.json'
    config.write_text(json.dumps({'sources':[SOURCE.model_dump()]}))
    return Settings(credentials=tmp_path/'missing.json',sheets_config=config,data_dir=tmp_path/'data',viktor_api_key='test-only-key')


class APIReader:
    def __init__(self): self.calls=[]; self.fail=False
    def fetch(self,source,start=None,end=None):
        self.calls.append((start,end))
        if self.fail: raise SheetReadError('network_error','Test network error')
        return SUMMARY,DAILY


def test_daily_records_reconcile_to_summary_without_duplicate_spending():
    records,summary=normalize_usage(SOURCE,SUMMARY,DAILY)
    assert len(records)==2 and sum(r.quantity for r in records)==30
    assert summary['total_credits']=='30' and summary['breakdown']['Scheduled tasks']=='8'
    assert records[0].cost == Decimal('0.0250') and records[0].person is None
    assert records[0].currency == 'USD' and records[0].cost_status == 'estimated'
    assert summary['estimated_usd'] == '0.0750'
    assert records[0].source_type=='viktor_api' and records[0].granularity=='daily_summary'
    assert records[0].credit_breakdown['One-off work']==7


@pytest.mark.parametrize('change',['duplicate_date','bad_total','different_window','bad_buckets','missing_days','non_finite','bad_date'])
def test_unverified_or_overlapping_api_data_fails_closed(change):
    daily=json.loads(json.dumps(DAILY))
    if change=='duplicate_date': daily['days'][1]['date']=daily['days'][0]['date']
    if change=='bad_total': daily['total_credits']=99
    if change=='different_window': daily['window']['timezone']='UTC'
    if change=='bad_buckets': daily['days'][0]['one_off_credits']=99
    if change=='missing_days': daily.pop('days')
    if change=='non_finite': daily['days'][0]['total_credits']='NaN'
    if change=='bad_date': daily['days'][0]['date']='not-a-date'
    with pytest.raises(SheetReadError): normalize_usage(SOURCE,SUMMARY,daily)


def test_transport_uses_only_usage_gets_and_identical_window(settings):
    calls=[]
    class Response:
        status_code=200
        def __init__(self,payload): self.payload=payload
        def json(self): return self.payload
    class Session:
        def __init__(self): self.headers={}
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def get(self,url,**kwargs):
            calls.append((url,kwargs,self.headers.copy()))
            return Response(SUMMARY if url.endswith('/summary') else DAILY)
    reader=ViktorAPIReader(settings,Session)
    reader.fetch(SOURCE)
    assert [c[0] for c in calls]==[API_BASE+'/usage/summary',API_BASE+'/usage/daily']
    assert calls[0][1]['params']==calls[1][1]['params']=={'period':'last_30_days','timezone':'Asia/Kolkata'}
    assert calls[0][2]['Authorization']=='Bearer test-only-key'
    assert calls[0][1]['allow_redirects'] is False


@pytest.mark.parametrize('code,status',[(401,'api_key_invalid'),(403,'access_denied'),(429,'rate_limited'),(500,'read_error')])
def test_api_errors_never_echo_secret_response(code,status):
    class Response:
        status_code=code
        def json(self): return {'detail':{'error':'unknown','message':'sensitive-test-key'}}
    with pytest.raises(SheetReadError) as exc: ViktorAPIReader.response_json(Response())
    assert exc.value.status==status and 'sensitive-test-key' not in str(exc.value)


def test_admin_scope_error_is_actionable():
    class Response:
        status_code=403
        def json(self): return {'detail':{'error':'admin_role_required'}}
    with pytest.raises(SheetReadError,match='workspace admin'): ViktorAPIReader.response_json(Response())


def test_api_dashboard_and_daily_csv_include_estimated_usd_and_native_credits(settings):
    client=TestClient(create_app(settings,api_reader=APIReader()))
    data=client.get('/dashboard').json()
    assert data['native_usage']==[{'unit':'credits','quantity':'30'}]
    assert data['costs'][0]['total']=='0.0750' and data['task_runs']==0
    assert data['costs'][0]['estimated']=='0.0750'
    assert data['viktor_summary']['total_credits']=='30'
    assert data['daily'][0]['usage'][0]['quantity']=='10'
    assert data['connections'][0]['status']=='connected'
    assert 'test-only-key' not in json.dumps(data)
    csv=client.get('/reports/daily.csv').text
    assert '10 credits' in csv and '20 credits' in csv
    assert 'USD' in csv and '0.0250' in csv


def test_custom_credit_rate_preserves_full_precision():
    records,summary=normalize_usage(SOURCE,SUMMARY,DAILY,Decimal('0.0017'))
    assert sum(r.cost for r in records)==Decimal('0.0510')
    assert summary['estimated_usd']=='0.0510'


def test_explicit_dates_are_requested_as_inclusive_local_days(settings):
    reader=APIReader(); client=TestClient(create_app(settings,api_reader=reader))
    data=client.get('/dashboard?start=2026-11-01&end=2026-11-02').json()
    start,end=reader.calls[0]
    assert start.isoformat()=='2026-11-01T00:00:00+05:30'
    assert end.isoformat()=='2026-11-03T00:00:00+05:30'
    assert data['total_records']==2
    assert client.get('/dashboard?start=2025-01-01&end=2026-11-01').status_code==422


def test_api_window_change_does_not_reuse_another_windows_snapshot(settings):
    reader=APIReader(); service=DashboardService(settings,api_reader=reader)
    assert len(service.all_records())==2
    reader.fail=True
    rows=service.all_records(datetime(2026,10,1).date(),datetime(2026,10,2).date())
    assert rows==[] and service.connections()[0]['stale'] is False


def test_same_window_failure_preserves_stale_data(settings):
    reader=APIReader(); service=DashboardService(settings,api_reader=reader)
    service.refresh(force=True); reader.fail=True; service.refresh(force=True)
    assert service.connections()[0]['stale'] is True and len(service.all_records())==2


def test_switching_from_sheet_to_api_discards_sheet_snapshot(settings):
    sheet=SOURCE.model_copy(update={'transport':'google_sheets'})
    settings.sheets_config.write_text(json.dumps({'sources':[sheet.model_dump()]}))
    class Sheets:
        def read(self,source): return 'old tab',[['Date','Credits'],['2026-11-01',999]]
    service=DashboardService(settings,reader=Sheets(),api_reader=APIReader())
    assert service.all_records()[0].quantity==999
    settings.sheets_config.write_text(json.dumps({'sources':[SOURCE.model_dump()]}))
    service.refresh(force=True)
    assert sum(r.quantity for r in service.all_records())==30


def test_missing_key_does_not_contact_viktor(settings,monkeypatch):
    monkeypatch.setattr(settings,'viktor_key',lambda:'')
    client=TestClient(create_app(settings))
    data=client.get('/dashboard').json()
    assert data['records']==[] and data['connections'][0]['status']=='api_key_missing'


def test_csv_cannot_mix_monthly_sheet_values_into_daily_api_usage(settings):
    client=TestClient(create_app(settings,api_reader=APIReader()))
    response=client.post('/imports?provider=viktor',content=b'Date,Credits\n2026-11-01,100\n')
    assert response.status_code==422 and 'disabled' in response.json()['detail']
