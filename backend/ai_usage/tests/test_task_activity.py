import json
from decimal import Decimal
from datetime import datetime, timezone
import pytest
from fastapi.testclient import TestClient
from ai_usage.config import Settings
from ai_usage.main import create_app
from ai_usage.integrations.viktor_tasks import ViktorTasksService, normalize_tasks
from ai_usage.integrations.google_sheets import SheetReadError
from ai_usage.services.ownership import OwnershipStore, OwnershipInput
from ai_usage.models import RoutineRecord
from auth import require_admin

PAYLOAD={'threads':[{'thread_id':'thread-1','title':'Review queue','created_at':'2026-11-13T10:00:00Z','credits':133,'agent_runs_path':None}], 'has_next':True,'error':None}

@pytest.fixture
def settings(tmp_path):
    path=tmp_path/'sources.json';path.write_text('{"sources": []}')
    return Settings(credentials=tmp_path/'none',sheets_config=path,data_dir=tmp_path/'data',viktor_api_key='test-key')

def test_tasks_keep_real_dates_credits_and_do_not_invent_owners():
    report=normalize_tasks(PAYLOAD,'last_30_days:1',Decimal('.0025'),'now')
    row=report['tasks'][0]
    assert row['task']=='Review queue' and row['quantity']=='133'
    assert row['estimated_usd']=='0.3325'
    assert row['person'] is None and report['has_next']
    assert row['created_at']=='2026-11-13T10:00:00+00:00'

@pytest.mark.parametrize('payload',[{'threads':[]}, {**PAYLOAD,'threads':PAYLOAD['threads']*2}, {**PAYLOAD,'threads':[{**PAYLOAD['threads'][0],'credits':-1}]}])
def test_reject_invalid_or_duplicate_task_results(payload):
    with pytest.raises(SheetReadError):normalize_tasks(payload,'last_30_days:1',Decimal('.0025'),'now')

def test_explicit_owner_persists_without_changing_cost(settings):
    rows=normalize_tasks(PAYLOAD,'last_30_days:1',Decimal('.0025'),'now')['tasks']
    store=OwnershipStore(settings.data_dir)
    store.save(OwnershipInput(source_id=rows[0]['id'],person='Alex Example'))
    assigned=OwnershipStore(settings.data_dir).apply(rows)[0]
    assert assigned['person']=='Alex Example' and assigned['owner_source']=='manual_assignment'
    assert assigned['quantity']==rows[0]['quantity'] and assigned['estimated_usd']==rows[0]['estimated_usd']
    store.save(OwnershipInput(source_id=rows[0]['id'],person=''))
    assert store.apply(rows)[0]['person'] is None

def test_task_cache_pages_are_separate_and_do_not_enter_daily_totals(settings):
    tasks=ViktorTasksService(settings)
    entry=tasks._entry('last_30_days:1');entry['period']='last_30_days:1'
    tasks._process(entry,{'id':'run1','status':'completed','completed_at':datetime.now(timezone.utc).isoformat(),'result':{'exit_code':0,'stdout':json.dumps(PAYLOAD)}})
    assert tasks.get('last_30_days:1')['tasks'][0]['task']=='Review queue'
    assert tasks.get('last_30_days:2')['status']=='not_loaded'
    app=create_app(settings,tasks_service=tasks)
    app.dependency_overrides[require_admin]=lambda:{'id':1,'role':'admin'}
    app.state.service.all_routines=lambda:[RoutineRecord(id='grok:routine:2',provider='grok',provider_name='Grok',name='Queue review',bot='Support',source_reference='https://docs.google.com/test#gid=1&range=2:2',source_row=2)]
    client=TestClient(app)
    report=client.get('/activity').json()
    assert len(report['tasks'])==1 and len(report['routines'])==1
    owner_id=report['routines'][0]['id']
    assert client.put('/activity/owner',json={'source_id':owner_id,'person':'Sam Example'}).status_code==200
    assert client.get('/activity?provider=grok').json()['routines'][0]['person']=='Sam Example'
    assert client.get('/activity?provider=grok').json()['tasks']==[]
    assert client.get('/activity?period=last_90_days').json()['tasks']==[]
    custom = client.get('/activity?period=custom')
    assert custom.status_code == 200
    assert custom.json()['tasks'] == []
    assert len(custom.json()['routines']) == 1
    assert client.get('/dashboard').json()['costs']==[]
    assert client.post('/activity/load?period=last_90_days').status_code==422
