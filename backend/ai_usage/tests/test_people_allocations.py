import json
from datetime import datetime, timezone
from decimal import Decimal

import pytest
import requests
from fastapi.testclient import TestClient

from ai_usage.config import Settings
from ai_usage.integrations.google_sheets import SheetReadError
from ai_usage.integrations.viktor_people import ViktorPeopleService, normalize_people
from ai_usage.main import create_app as original_create_app
from auth import require_admin

def create_app(*args, **kwargs):
    app = original_create_app(*args, **kwargs)
    app.dependency_overrides[require_admin] = lambda: {"id": 1, "role": "admin"}
    return app

from ai_usage.models import RoutineRecord
from ai_usage.services.allocations import allocate_routines

PAYLOAD={'users':[
    {'name':'Alex Example','email':'alex@example.test','chat_user_id':'U111','credits':60,'share_of_total':0.6,'thread_count':4},
    {'name':'U222','email':None,'chat_user_id':'U222','credits':20,'share_of_total':0.2,'thread_count':2},
    {'name':'Viktor API','email':None,'chat_user_id':None,'credits':15,'share_of_total':0.15,'thread_count':1},
    {'name':'Unknown user','email':None,'chat_user_id':None,'credits':5,'share_of_total':0.05,'thread_count':1},
],'total_credits':100,'error':None}


def run(payload=PAYLOAD,status='completed'):
    return {'id':'run-1','status':status,'completed_at':datetime.now(timezone.utc).isoformat(),'result':{'exit_code':0,'stdout':json.dumps(payload),'stdout_truncated':False}}


@pytest.fixture
def settings(tmp_path):
    config=tmp_path/'sources.json';config.write_text(json.dumps({'sources':[]}))
    return Settings(credentials=tmp_path/'missing.json',sheets_config=config,data_dir=tmp_path/'data',viktor_api_key='test-only-people-key')


def routine(share,name='Example routine'):
    return RoutineRecord(id=name,provider='grok',provider_name='Grok',name=name,usage_share=share,source_reference='https://docs.google.com/',source_row=2)


def test_user_supplied_weekly_and_monthly_allocation_bases():
    rows=allocate_routines([routine('11%'),routine('62%','Non-routine')],Decimal('200'),Decimal('50'))
    assert rows[0].weekly_allocated_usd==Decimal('5.50')
    assert rows[0].monthly_projected_usd==Decimal('22.00')
    assert rows[1].weekly_allocated_usd==Decimal('31.00')
    assert rows[1].monthly_projected_usd==Decimal('124.00')


def test_less_than_one_percent_remains_an_upper_bound():
    row=allocate_routines([routine('<1%')],Decimal('200'),Decimal('50'))[0]
    assert row.weekly_allocated_usd==Decimal('0.50') and row.monthly_projected_usd==Decimal('2.00')
    assert row.allocation_is_upper_bound is True


@pytest.mark.parametrize('share',['unknown','101%','-1%',''])
def test_unknown_or_invalid_shares_are_not_invented(share):
    assert allocate_routines([routine(share)],Decimal('200'),Decimal('50'))[0].weekly_allocated_usd is None


def test_no_renormalization_of_rounded_source_percentages():
    rows=allocate_routines([routine('100%'),routine('<1%','Small share')],Decimal('200'),Decimal('50'))
    assert rows[0].weekly_allocated_usd==50
    assert rows[1].weekly_allocated_usd==Decimal('0.50') and rows[1].allocation_is_upper_bound


def test_person_report_preserves_identity_kinds_and_independent_total():
    snapshot=normalize_people(PAYLOAD,'last_30_days',Decimal('0.0025'),'2026-11-12T00:00:00Z')
    assert [u['identity_kind'] for u in snapshot['users']]==['person','source_identity','shared','unattributed']
    assert snapshot['named_people']==1 and snapshot['identity_count']==4
    assert snapshot['estimated_usd']=='0.2500' and snapshot['partial'] is False
    assert snapshot['users'][0]['estimated_usd']=='0.1500'


def test_person_report_marks_partial_return_without_guessing_people():
    payload=json.loads(json.dumps(PAYLOAD));payload['total_credits']=200
    snapshot=normalize_people(payload,'this_month',Decimal('0.0025'),'2026-11-12T00:00:00Z')
    assert snapshot['partial'] is True and snapshot['shown_credits']=='100'
    assert snapshot['identity_count']==4


def test_duplicate_person_id_and_impossible_totals_are_rejected():
    payload=json.loads(json.dumps(PAYLOAD));payload['users'][1]['chat_user_id']='U111'
    with pytest.raises(SheetReadError,match='duplicate'):normalize_people(payload,'today',Decimal('0.0025'),'now')
    payload=json.loads(json.dumps(PAYLOAD));payload['total_credits']=1
    with pytest.raises(SheetReadError,match='exceed'):normalize_people(payload,'today',Decimal('0.0025'),'now')


def session_factory(responses,calls):
    class Response:
        def __init__(self,item):self.item=item;self.status_code=item.get('http',200)
        def json(self):return self.item.get('body',self.item)
    class Session:
        def __init__(self):self.headers={}
        def __enter__(self):return self
        def __exit__(self,*args):pass
        def request(self,method,url,kwargs):
            calls.append((method,url,kwargs))
            item=responses.pop(0)
            if isinstance(item,Exception):raise item
            return Response(item)
        def post(self,url,**kwargs):return self.request('POST',url,kwargs)
        def get(self,url,**kwargs):return self.request('GET',url,kwargs)
    return Session


def test_person_report_is_on_demand_and_survives_restart(settings):
    calls=[];reader=ViktorPeopleService(settings,session_factory([run()],calls))
    assert reader.get('last_30_days')['status']=='not_loaded' and not calls
    snapshot=reader.refresh('last_30_days')
    assert snapshot['status']=='connected' and len(calls)==1
    assert calls[0][2]['json']['args']==['last_30_days']
    assert 'get_usage_by_user' in calls[0][2]['json']['code']
    assert calls[0][2]['json']['wait_seconds']==10
    assert 'test-only-people-key' not in json.dumps(snapshot)
    assert ViktorPeopleService(settings).get('last_30_days')['identity_count']==4


def test_pending_scripts_are_polled_without_creating_new_runs(settings):
    calls=[];reader=ViktorPeopleService(settings,session_factory([run(status='in_progress'),run()],calls))
    assert reader.refresh('today')['status']=='pending'
    assert reader.get('today')['status']=='connected'
    assert [c[0] for c in calls]==['POST','GET']


def test_selecting_a_new_period_loads_once_and_reuses_the_snapshot(settings):
    calls=[];people=ViktorPeopleService(settings,session_factory([run()],calls))
    client=TestClient(create_app(settings,people_service=people))
    assert client.get('/people?period=last_7_days').json()['status']=='not_loaded'
    assert client.post('/people/load?period=last_7_days').json()['status']=='connected'
    assert client.post('/people/load?period=last_7_days').json()['status']=='connected'
    assert len(calls)==1 and calls[0][2]['json']['args']==['last_7_days']


def test_loading_a_pending_period_polls_instead_of_starting_a_second_script(settings):
    calls=[];people=ViktorPeopleService(settings,session_factory([run(status='in_progress'),run()],calls))
    assert people.load('last_7_days')['status']=='pending'
    assert people.load('last_7_days')['status']=='connected'
    assert [c[0] for c in calls]==['POST','GET']


def test_timeout_retry_reuses_idempotency_key(settings):
    calls=[];reader=ViktorPeopleService(settings,session_factory([requests.Timeout(),run()],calls))
    assert reader.refresh('today')['status']=='network_error'
    assert reader.refresh('today')['status']=='connected'
    assert calls[0][2]['headers']['Idempotency-Key']==calls[1][2]['headers']['Idempotency-Key']


def test_completed_cached_report_without_terminal_flag_refreshes_with_new_run(settings):
    calls=[];reader=ViktorPeopleService(settings,session_factory([run(),run()],calls))
    reader.refresh('today')
    reader.state['today'].pop('run_terminal')
    reader.refresh('today')
    assert [c[0] for c in calls]==['POST','POST']
    assert calls[0][2]['headers']['Idempotency-Key']!=calls[1][2]['headers']['Idempotency-Key']


def test_failed_poll_retries_the_existing_run(settings):
    calls=[];reader=ViktorPeopleService(settings,session_factory([run(status='in_progress'),{'http':500},run()],calls))
    reader.refresh('today')
    assert reader.get('today')['status']=='report_error'
    assert reader.refresh('today')['status']=='connected'
    assert [c[0] for c in calls]==['POST','GET','GET']


def test_script_scope_errors_are_actionable_and_sanitized(settings):
    calls=[];reader=ViktorPeopleService(settings,session_factory([{'http':403,'body':{'detail':'private-debug-data'}}],calls))
    snapshot=reader.refresh('today')
    assert snapshot['status']=='access_denied' and 'scripts:execute' in snapshot['message']
    assert 'private-debug-data' not in json.dumps(snapshot)


def test_truncated_stdout_is_not_used(settings):
    value=run();value['result']['stdout_truncated']=True
    reader=ViktorPeopleService(settings,session_factory([value],[]))
    assert reader.refresh('today')['status']=='report_partial'


def test_people_endpoints_export_and_do_not_add_snapshot_to_daily_spend(settings):
    people=ViktorPeopleService(settings,session_factory([run()],[]))
    client=TestClient(create_app(settings,people_service=people))
    assert client.get('/people?period=arbitrary').status_code==422
    assert client.post('/people/refresh?period=last_30_days').json()['identity_count']==4
    data=client.get('/dashboard').json()
    assert data['costs']==[] and data['total_records']==0
    assert data['person_usage']['named_people']==1
    csv=client.get('/reports/people.csv?period=last_30_days&identity_kind=person').text
    assert 'Alex Example' in csv and 'Viktor API' not in csv and '0.1500' in csv


def test_grok_subscription_and_allocations_are_not_added_twice(settings):
    from ai_usage.models import SourceConfig
    source=SourceConfig(id='grok',name='Grok',spreadsheet_id='test',sheet_gid=1,source_kind='routine_inventory',monthly_subscription_usd=Decimal('200'),weekly_allocation_usd=Decimal('50'))
    settings.sheets_config.write_text(json.dumps({'sources':[source.model_dump(mode='json')]}))
    class Reader:
        def read(self,source):return 'Usage per routine',[
            ['Routine','Bot','Schedule','Runs a week','About runs a day','Share of all Grok Bot usage (last 7 days)'],
            ['Example','Bot','Daily','7','1','11%'],
        ]
    data=TestClient(create_app(settings,reader=Reader())).get('/dashboard').json()
    assert data['costs']==[] and data['total_records']==0
    assert data['subscriptions'][0]['monthly_usd']=='200'
    assert data['routines'][0]['weekly_allocated_usd']=='5.50'
    assert data['providers'][0]['monthly_subscription_usd']=='200'
