"""Source-reported thread credits, kept separate from daily billing totals."""
from datetime import datetime
from ai_usage.adapters.viktor_api import credits
from ai_usage.integrations.google_sheets import SheetReadError
from ai_usage.integrations.viktor_people import ViktorPeopleService, PERIODS

CODE = '''import asyncio, json, sys
from sdk.tools.account_tools import get_usage_threads
async def main():
    period, page = sys.argv[1].split(":")
    result = await get_usage_threads(period=period, order="last_created", thread_type="all", page=int(page), limit=50)
    data = result.model_dump()
    if data.get("error"):
        raise SystemExit(1)
    print(json.dumps(data, default=str))
asyncio.run(main())
'''


def normalize_tasks(payload, key, rate, updated, name_map=None):
    if not isinstance(payload, dict) or payload.get('error') or not isinstance(payload.get('threads'), list):
        raise SheetReadError('schema_error', 'Viktor did not return a valid task report.')
    result, seen = [], set()
    for row in payload['threads']:
        if not isinstance(row, dict) or not row.get('thread_id') or not isinstance(row.get('title'), str):
            raise SheetReadError('schema_error', 'Viktor task report contains an invalid task.')
        task_id = str(row['thread_id'])
        if task_id in seen:
            raise SheetReadError('schema_error', 'Viktor returned duplicate tasks on this page.')
        seen.add(task_id)
        try:
            created = datetime.fromisoformat(row['created_at'].replace('Z', '+00:00'))
            if created.tzinfo is None: raise ValueError()
        except (KeyError, ValueError, TypeError, AttributeError):
            raise SheetReadError('schema_error', 'Viktor task creation time is invalid.') from None
        quantity = credits(row.get('credits'))
        result.append({'id': 'viktor:thread:' + task_id, 'provider': 'viktor', 'provider_name': 'Viktor',
                       'task': row['title'], 'kind': 'thread_usage', 'created_at': created.isoformat(),
                       'quantity': str(quantity), 'unit': 'credits', 'estimated_usd': str(quantity * rate),
                       'person': None, 'owner_source': 'not_reported',
                       'source_reference': 'Viktor SDK get_usage_threads'})
    if not isinstance(payload.get('has_next'), bool):
        raise SheetReadError('schema_error', 'Viktor task pagination is missing.')
    return {'tasks': result, 'has_next': payload['has_next'], 'updated_at': updated}


class ViktorTasksService(ViktorPeopleService):
    cache_filename = 'viktor-tasks.json'
    default_message = 'Preparing the read-only Viktor task report.'
    code = CODE
    report_message = 'Viktor task usage loaded. Credits cover the selected period; dates are thread creation times.'
    normalize = staticmethod(normalize_tasks)

    def validate_period(self, key):
        period, page = key.split(':')
        if period not in PERIODS or not page.isdigit() or not 1 <= int(page) <= 10000:
            raise ValueError('Invalid task reporting period or page.')
