"""The read-only SDK query supplied in viktor_person_usage.py, with caching.

No uploaded file is executed or dynamically imported by the running server.
"""
import hashlib
import json
import os
import threading
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import requests

from ai_usage.adapters.viktor_api import credits
from ai_usage.integrations.google_sheets import SheetReadError
from ai_usage.integrations.viktor_api import API_BASE
from ai_usage.services.slack_names import load_slack_names, SLACK_ID

PERIODS={"today","this_month","last_month","last_7_days","last_30_days"}
CODE='''import asyncio, json, sys
from sdk.tools.account_tools import get_usage_by_user

async def main():
    result = await get_usage_by_user(period=sys.argv[1], limit=100)
    data = result.model_dump()
    print(json.dumps(data))
    if data.get("error"):
        raise SystemExit(1)

asyncio.run(main())
'''


def normalize_people(payload, period, rate, updated_at, name_map=None):
    name_map=name_map or {}
    if not isinstance(payload,dict) or payload.get('error') or not isinstance(payload.get('users'),list):
        raise SheetReadError('report_error','Viktor could not return a valid per-person usage report. Check workspace admin access.')
    total=credits(payload.get('total_credits'))
    users=[]; seen=set()
    for index,row in enumerate(payload['users']):
        if not isinstance(row,dict):
            raise SheetReadError('schema_error','Viktor returned an invalid person entry.')
        quantity=credits(row.get('credits'))
        name=str(row.get('name') or 'Unknown user')
        source_name=name
        email=row.get('email') or None
        chat_id=row.get('chat_user_id') or None
        if (email is not None and not isinstance(email,str)) or (chat_id is not None and not isinstance(chat_id,str)):
            raise SheetReadError('schema_error','Viktor returned an invalid person identity field.')
        identity=str(chat_id or email or name)
        if identity in seen:
            raise SheetReadError('schema_error','Viktor returned duplicate person identities; no duplicate amounts were loaded.')
        seen.add(identity)
        slack_id=chat_id or (name if SLACK_ID.fullmatch(name) else None)
        mapped_name=name_map.get(slack_id) if (name==slack_id or name.lower() in {'unknown user','unattributed','unknown'}) else None
        if mapped_name:
            name=mapped_name
            kind='mapped_identity'
        elif name.lower() in {'unknown user','unattributed','unknown'}:
            kind='unattributed'
        elif not chat_id and not email:
            kind='shared'
        elif name==chat_id:
            kind='source_identity'
        else:
            kind='person'
        share=row.get('share_of_total')
        if share is not None:
            share=credits(share)
            if share>1:
                raise SheetReadError('schema_error','Viktor returned an invalid person usage share.')
        threads=row.get('thread_count')
        if isinstance(threads,bool) or (threads is not None and (not isinstance(threads,int) or threads<0)):
            raise SheetReadError('schema_error','Viktor returned an invalid thread count.')
        users.append({'id':identity,'name':name,'email':email,'chat_user_id':chat_id,'identity_kind':kind,
                      'source_name':source_name,'slack_user_id':slack_id,'name_source':'slack_id_map' if mapped_name else 'viktor_api',
                      'credits':str(quantity),'estimated_usd':str(quantity*rate),'share':str(share) if share is not None else None,'threads':threads})
    shown=sum((Decimal(u['credits']) for u in users),Decimal(0))
    if shown>total:
        raise SheetReadError('summary_mismatch','The person entries exceed this report total; no overlapping total was loaded.')
    return {'period':period,'updated_at':updated_at,'users':users,'total_credits':str(total),'estimated_usd':str(total*rate),
            'shown_credits':str(shown),'shown_estimated_usd':str(shown*rate),'usd_per_credit':str(rate),
            'named_people':sum(u['identity_kind']=='person' for u in users),'identity_count':len(users),
            'named_identities':sum(u['identity_kind'] not in {'source_identity','unattributed'} for u in users),
            'mapped_identities':sum(u['name_source']=='slack_id_map' for u in users),
            'partial':shown!=total or len(users)>=100,
            'coverage_note':'Person-period SDK report. Its reporting boundaries and attribution coverage can differ from daily workspace usage. These amounts are a separate breakdown and are never added to daily totals.'}


class ViktorPeopleService:
    cache_filename = 'viktor-people.json'
    code = CODE
    report_message = 'Person usage loaded from your supplied SDK query.'
    default_message = 'Load person usage to run the read-only SDK report.'
    normalize = staticmethod(normalize_people)

    def validate_period(self, period):
        if period not in PERIODS: raise ValueError('Choose a supported person-report period.')

    def __init__(self,settings,session_factory=requests.Session):
        self.settings=settings; self.session_factory=session_factory
        self.lock=threading.RLock(); self.path=settings.data_dir/self.cache_filename
        self.state=json.loads(self.path.read_text(encoding='utf-8')) if self.path.exists() else {}

    def _save(self):
        self.path.parent.mkdir(parents=True,exist_ok=True)
        temporary=self.path.with_suffix('.tmp')
        temporary.write_text(json.dumps(self.state,ensure_ascii=False),encoding='utf-8')
        os.replace(temporary,self.path)

    def _entry(self,period):
        self.validate_period(period)
        fingerprint=hashlib.sha256(self.settings.viktor_key().encode()).hexdigest()
        entry=self.state.get(period)
        if not entry or entry.get('credential_fingerprint')!=fingerprint:
            entry={'credential_fingerprint':fingerprint,'status':'not_loaded'}
            self.state[period]=entry
        return entry

    @staticmethod
    def _json(response):
        if response.status_code in (401,403):
            raise SheetReadError('access_denied','Person usage requires scripts:execute scope and a workspace-admin key owner.')
        if response.status_code==429:
            raise SheetReadError('rate_limited','Viktor script rate limit reached. Wait before refreshing the person report.')
        if response.status_code not in (200,201,202):
            raise SheetReadError('report_error',f'Viktor person report returned HTTP {response.status_code}.')
        try: result=response.json()
        except ValueError: raise SheetReadError('schema_error','Viktor returned unreadable script-run metadata.') from None
        if not isinstance(result,dict): raise SheetReadError('schema_error','Viktor returned invalid script-run metadata.')
        return result

    def _process(self,entry,run):
        if isinstance(run.get('id'),str): entry['run_id']=run['id']
        if run.get('status') in {'queued','in_progress'}:
            entry.update(status='pending',run_terminal=False); self._save(); return
        entry['run_terminal']=True
        result=run.get('result') or {}
        if not isinstance(result,dict):
            raise SheetReadError('schema_error','Viktor returned invalid person-report script output.')
        if run.get('status')!='completed' or result.get('exit_code') not in (None,0):
            raise SheetReadError('report_error','The person-usage script failed. Check workspace admin access and scripts:execute scope.')
        if result.get('stdout_truncated'):
            raise SheetReadError('report_partial','Viktor truncated the person report; no incomplete JSON was loaded.')
        try: payload=json.loads(result.get('stdout',''))
        except (ValueError,TypeError): raise SheetReadError('schema_error','The person script did not return valid usage JSON.') from None
        updated=run.get('completed_at') or datetime.now(timezone.utc).isoformat()
        self.normalize(payload,entry['period'],self.settings.viktor_rate(),updated)
        entry.update(status='connected',payload=payload,updated_at=updated,message=self.report_message)
        entry.pop('error',None); self._save()

    def _poll(self,entry):
        with self.session_factory() as session:
            session.headers.update({'Authorization':'Bearer '+self.settings.viktor_key(),'Accept':'application/json'})
            run=self._json(session.get(API_BASE+'/scripts/runs/'+entry['run_id'],timeout=20,allow_redirects=False))
        self._process(entry,run)

    def get(self,period,poll=True):
        with self.lock:
            entry=self._entry(period)
            if poll and entry.get('status')=='pending' and entry.get('run_id'):
                try: self._poll(entry)
                except SheetReadError as error: entry.update(status=error.status,message=str(error)); self._save()
                except requests.RequestException: entry['message']='Could not poll Viktor; the same script run will be retried.'
            result={'status':entry.get('status','not_loaded'),'period':period,'message':entry.get('message',self.default_message),'stale':False}
            if entry.get('payload'):
                name_map,mapping_warning=load_slack_names(self.settings)
                result.update(self.normalize(entry['payload'],period,self.settings.viktor_rate(),entry.get('updated_at'),name_map))
                result['name_mapping_warning']=mapping_warning
                age=(datetime.now(timezone.utc)-datetime.fromisoformat(entry['updated_at'].replace('Z','+00:00'))).total_seconds()
                result['stale']=result['status']!='connected' or age>900
            return result

    def load(self,period):
        """Load a missing report once; concurrent selectors reuse the result/run."""
        with self.lock:
            entry=self._entry(period)
            if entry.get('status')=='not_loaded':
                return self.refresh(period)
            return self.get(period)

    def refresh(self,period):
        with self.lock:
            entry=self._entry(period); entry['period']=period
            if not self.settings.viktor_key():
                entry.update(status='api_key_missing',message='Add VIKTOR_API_KEY to the backend secret environment file.')
                return self.get(period,poll=False)
            if entry.get('run_id') and not entry.get('run_terminal',entry.get('status')=='connected'):
                entry['status']='pending'
                return self.get(period)
            # Persist the idempotency key before a network request; a timeout retry
            # uses the same key instead of launching another remote script.
            if entry.get('status') not in {'pending','network_error'} or not entry.get('idempotency_key'):
                entry['idempotency_key']=str(uuid.uuid4()); entry.pop('run_id',None)
            entry['status']='pending'; self._save()
            try:
                with self.session_factory() as session:
                    session.headers.update({'Authorization':'Bearer '+self.settings.viktor_key(),'Accept':'application/json'})
                    run=self._json(session.post(API_BASE+'/scripts/runs',json={'code':self.code,'args':[period],'timeout_seconds':120,'wait_seconds':10},headers={'Idempotency-Key':entry['idempotency_key']},timeout=20,allow_redirects=False))
                self._process(entry,run)
            except SheetReadError as error: entry.update(status=error.status,message=str(error)); self._save()
            except requests.RequestException: entry.update(status='network_error',message='Could not reach Viktor. Refresh retries the same report request.'); self._save()
            return self.get(period,poll=False)
