"""H05 report shaped exactly like the developer kit, with server-side Sheets reads."""
import json
import logging
import threading
from datetime import datetime, timezone

from database import get_db
from services.sop_abandoned_report import _date
from services.sop_new_overview_store import ensure_store

SHEET_ID = "1-eNSSlU5T_7aMfFIP5m5be4rajgL1s-nLoZK1vOJXbw"
LEAD_FIELDS = ['Store', 'Customer ID', 'Country', 'Region / State', 'Signup Date', 'Order Count',
               'Outreach Status', 'Assigned To', 'First Attempt', 'Last Attempt', 'Last Reached',
               'Next Follow-up', 'Help Provided', 'Order After Outreach', 'Order Date', 'Order ID / Link', 'Acquisition Source']
EVENT_FIELDS = ['Contact Date', 'Store', 'Customer ID', 'Contacted By', 'Channel', 'Outcome', 'Help Provided']
_lock = threading.Lock()


def store_name(value):
    aliases = {'IM': 'IA', 'IMMEDIATE APPAREL': 'IA', 'WHOLESALE DRESS OUTLET': 'WDO', 'KOS COUTURE': 'KOS'}
    stores = {aliases.get(s.strip().upper(), s.strip().upper()) for s in str(value or '').split(';') if s.strip()}
    if len(stores) > 1:
        return 'Multiple stores'
    return next(iter(stores)) if stores and stores <= {'IA', 'WDO', 'KOS'} else 'Unknown'


def signup_date(value):
    """Merged sheet rows remain one lead, assigned to their first valid signup."""
    dates = (_date(part.strip()) for part in str(value or '').split(';'))
    return min((date for date in dates if date), default='')


def normalize(leads, events):
    def records(rows, required):
        headers = [str(x).strip().lower() for x in rows[0]] if rows else []
        if any(k.lower() not in headers for k in required):
            raise ValueError('H05 source headers have changed')
        for number, row in enumerate(rows[1:], 2):
            if any(str(x or '').strip() for x in row):
                yield number, {key: str(row[i] or '').strip() if i < len(row) else '' for i, key in enumerate(headers)}
    unique, total = {}, 0
    for number, r in records(leads, LEAD_FIELDS):
        total += 1
        store = store_name(r['store'])
        key = store + '|' + (r['customer id'] or f'row-{number}')
        if key in unique:
            continue
        try:
            count = max(0, float(r['order count'] or 0))
        except ValueError:
            count = 0
        unique[key] = dict(key=key, store=store, country=r['country'] or 'Unknown', region=r['region / state'] or 'Unknown',
                           signup=signup_date(r['signup date']), orderCount=count, status=r['outreach status'],
                           owner=r['assigned to'] or 'Unassigned', first=_date(r['first attempt']), last=_date(r['last attempt']),
                           reached=_date(r['last reached']), next=_date(r['next follow-up']), help=r['help provided'].lower() == 'yes',
                           orderFlag=r['order after outreach'].lower() == 'yes', orderDate=_date(r['order date']),
                           orderEvidence=bool(r['order id / link']), source=r['acquisition source'] or 'Unknown')
    log = []
    for number, r in records(events, EVENT_FIELDS):
        store = store_name(r['store'])
        log.append(dict(date=_date(r['contact date']), key=store + '|' + r['customer id'], store=store,
                        staff=r['contacted by'] or 'Unassigned', channel=r['channel'], outcome=r['outcome'],
                        help=r['help provided'].lower() == 'yes', validKey=bool(r['store'] and r['customer id']), row=number))
    values = list(unique.values())
    return {'leads': values, 'events': log, 'quality': {'duplicateRows': total - len(values),
            'missingSignup': sum(not r['signup'] for r in values), 'invalidEventDates': sum(not e['date'] for e in log)}}


def read_source():
    from services.sheets import _get_service
    service = _get_service()
    book = service.spreadsheets().get(spreadsheetId=SHEET_ID, fields='sheets.properties').execute(num_retries=1)
    def read_tab(gid, wanted):
        tab = next(s['properties'] for s in book['sheets'] if s['properties']['sheetId'] == gid)
        title = "'" + tab['title'].replace("'", "''") + "'"
        headers = service.spreadsheets().values().get(spreadsheetId=SHEET_ID, range=f'{title}!1:1').execute(num_retries=1).get('values', [[]])[0]
        index = {str(h).strip().lower(): i + 1 for i, h in enumerate(headers)}
        def column(n):
            result = ''
            while n:
                n, digit = divmod(n - 1, 26)
                result = chr(65 + digit) + result
            return result
        columns = [column(index[name.lower()]) for name in wanted]
        rows = [wanted]
        total = tab['gridProperties']['rowCount']
        for start in range(2, total + 1, 1000):
            end = min(start + 999, total)
            ranges = [f'{title}!{col}{start}:{col}{end}' for col in columns]
            result = service.spreadsheets().values().batchGet(spreadsheetId=SHEET_ID, ranges=ranges, valueRenderOption='FORMATTED_VALUE').execute(num_retries=1)
            blocks = result.get('valueRanges', [])
            if len(blocks) != len(columns):
                raise ValueError('Incomplete H05 sheet response')
            for i in range(end - start + 1):
                rows.append([block.get('values', [])[i][0] if i < len(block.get('values', [])) and block['values'][i] else '' for block in blocks])
        return rows
    # No email, phone, customer names, or free-text notes enter the report.
    return read_tab(0, LEAD_FIELDS), read_tab(1005, EVENT_FIELDS)


def get_report(force=False):
    ensure_store()
    with _lock:
        with get_db() as conn:
            row = conn.execute("SELECT data_json FROM sop_new_overview_documents WHERE key='outreach'").fetchone()
            previous = json.loads(row['data_json']) if row else None
        if not force and previous and previous.get('mode') == 'Authenticated sheet sync':
            try:
                if (datetime.now(timezone.utc) - datetime.fromisoformat(previous['loadedAt'])).total_seconds() < 5:
                    return {'data': previous, 'error': '', 'stale': False}
            except (ValueError, KeyError):
                pass
        try:
            data = normalize(*read_source())
            if not data['leads']:
                raise ValueError('No H05 leads returned')
            data.update(loadedAt=datetime.now(timezone.utc).isoformat(), source=f'https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit', mode='Authenticated sheet sync')
            with get_db(write=True) as conn:
                conn.execute("INSERT INTO sop_new_overview_documents(key,data_json) VALUES('outreach',?) ON CONFLICT(key) DO UPDATE SET data_json=excluded.data_json", (json.dumps(data),))
            return {'data': data, 'error': '', 'stale': False}
        except Exception as exc:
            logging.getLogger(__name__).warning('H05 sync failed (%s)', type(exc).__name__)
            return {'data': previous, 'stale': True, 'error': 'Sheet sync failed. Showing saved H05 data; retry Refresh from sheet.'}
