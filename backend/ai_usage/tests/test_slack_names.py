import json
from decimal import Decimal

from ai_usage.integrations.viktor_people import ViktorPeopleService, normalize_people
from ai_usage.services.slack_names import load_slack_names
from test_people_allocations import PAYLOAD, run, session_factory, settings


def test_id_only_name_uses_provided_map_without_changing_ids_or_amounts():
    before=normalize_people(PAYLOAD,'last_30_days',Decimal('0.0025'),'now')
    after=normalize_people(PAYLOAD,'last_30_days',Decimal('0.0025'),'now',{'U222':'Edmund Cerdan','U111':'Do not replace an existing name'})
    user=after['users'][1]
    assert user['name']=='Edmund Cerdan' and user['identity_kind']=='mapped_identity'
    assert user['id']==user['chat_user_id']==user['slack_user_id']=='U222'
    assert user['source_name']=='U222' and user['name_source']=='slack_id_map'
    assert after['users'][0]['name']=='Alex Example'
    assert before['estimated_usd']==after['estimated_usd']
    assert [u['credits'] for u in before['users']]==[u['credits'] for u in after['users']]
    assert after['mapped_identities']==1 and after['named_identities']==3


def test_missing_map_entry_stays_unresolved():
    snapshot=normalize_people(PAYLOAD,'today',Decimal('0.0025'),'now',{'U999':'Different identity'})
    assert snapshot['users'][1]['name']=='U222'
    assert snapshot['users'][1]['identity_kind']=='source_identity'


def test_name_only_slack_id_can_be_resolved_and_remains_a_stable_identity():
    payload=json.loads(json.dumps(PAYLOAD));payload['users'][1]['chat_user_id']=None
    user=normalize_people(payload,'today',Decimal('0.0025'),'now',{'U222':'Mapped name'})['users'][1]
    assert user['id']=='U222' and user['slack_user_id']=='U222' and user['chat_user_id'] is None
    assert user['name']=='Mapped name'


def test_map_labels_do_not_merge_distinct_ids_or_turn_bots_into_people():
    payload=json.loads(json.dumps(PAYLOAD))
    payload['users'][0]['name']='U111'
    snapshot=normalize_people(payload,'today',Decimal('0.0025'),'now',{'U111':'Grok Bot','U222':'Grok Bot'})
    assert len(snapshot['users'])==4 and snapshot['identity_count']==4
    assert snapshot['users'][0]['id']!=snapshot['users'][1]['id']
    assert snapshot['named_people']==0
    assert all(u['identity_kind']=='mapped_identity' for u in snapshot['users'][:2])


def test_map_is_applied_to_existing_cache_and_reread_without_remote_query(settings):
    calls=[];service=ViktorPeopleService(settings,session_factory([run()],calls))
    service.refresh('last_30_days')
    path=settings.data_dir/'slack-id-to-name.json'
    path.write_text(json.dumps({'U222':'First label'}))
    assert service.get('last_30_days')['users'][1]['name']=='First label'
    path.write_text(json.dumps({'U222':'Updated label'}))
    assert service.get('last_30_days')['users'][1]['name']=='Updated label'
    assert len(calls)==1


def test_map_loader_accepts_bom_and_rejects_ambiguous_or_invalid_data(settings):
    path=settings.data_dir/'slack-id-to-name.json';path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps({'U222':' Edmund Cerdan '}),encoding='utf-8-sig')
    assert load_slack_names(settings)==({'U222':'Edmund Cerdan'},None)
    for text in ['{"U222":"One","U222":"Two"}','{"U222":42}','["not a mapping"]','invalid json']:
        path.write_text(text)
        mapping,warning=load_slack_names(settings)
        assert mapping=={} and warning


def test_bad_mapping_falls_back_to_source_data_instead_of_hiding_usage(settings):
    service=ViktorPeopleService(settings,session_factory([run()],[]))
    service.refresh('last_30_days')
    (settings.data_dir/'slack-id-to-name.json').write_text('invalid json')
    snapshot=service.get('last_30_days')
    assert snapshot['status']=='connected' and snapshot['estimated_usd']=='0.2500'
    assert snapshot['users'][1]['name']=='U222' and snapshot['name_mapping_warning']


def test_person_csv_resolves_names_and_preserves_original_id(settings):
    from fastapi.testclient import TestClient
    from ai_usage.main import create_app as original_create_app
from auth import require_admin

def create_app(*args, **kwargs):
    app = original_create_app(*args, **kwargs)
    app.dependency_overrides[require_admin] = lambda: {"id": 1, "role": "admin"}
    return app

    service=ViktorPeopleService(settings,session_factory([run()],[]))
    service.refresh('last_30_days')
    (settings.data_dir/'slack-id-to-name.json').write_text(json.dumps({'U222':'Edmund Cerdan'}))
    client=TestClient(create_app(settings,people_service=service))
    result=client.get('/reports/people.csv?period=last_30_days&q=U222').text
    assert 'Edmund Cerdan' in result and 'U222' in result and 'slack_id_map' in result
    assert 'Alex Example' not in result
