"""Shared helpers: sheet tabs/writing, state, logging, HTTP, Shopify, Viktor."""
import datetime, json, os, re, time
import requests
import config as C

for _d in (C.DATA, C.LOGS, C.OUTPUT): os.makedirs(_d, exist_ok=True)
TODAY = datetime.date.today().isoformat()
P = "Product URL", "Product Title"

# tab -> (header, recommended fix). Order = order on the Summary.
TABS = {
    "404 - Dead Products": ([*P, "Status Code", "Source"], "Redirect to a live product or remove links"),
    "Server Errors 5xx": ([*P, "Status Code"], "Investigate server error"),
    "Redirect Chains": ([*P, "Redirect Path", "Number of Hops"], "Point links/redirects straight to the final URL"),
    "Soft 404": ([*P, "Page Title Shown"], "Return a real 404 or restore content"),
    "Slow Pages": ([*P, "Response Time (ms)"], "Reduce apps/scripts/image weight"),
    "Missing Titles": ([*P], "Add SEO title"),
    "Title Length": ([*P, "Title", "Length", "Problem"], f"Keep SEO title {C.TITLE_MIN}-{C.TITLE_MAX} characters"),
    "Duplicate Titles": ([*P, "Title", "Products Sharing It"], "Make each title unique"),
    "Missing Meta Descriptions": ([*P], "Add meta description"),
    "Meta Description Length": ([*P, "Meta Description", "Length", "Problem"], f"Keep meta description {C.DESC_MIN}-{C.DESC_MAX} characters"),
    "Duplicate Meta Descriptions": ([*P, "Meta Description", "Products Sharing It"], "Make each description unique"),
    "H1 Issues": ([*P, "H1 Count", "Problem"], "Exactly one H1 per page"),
    "Canonical Issues": ([*P, "Canonical URL", "Problem"], "Canonical should point to the page URL"),
    "Noindex Pages": ([*P, "Robots Tag"], "Remove noindex if the page should rank"),
    "Blocked by Robots.txt": ([*P], "Unblock in robots.txt"),
    "Thin Content": ([*P, "Description Word Count"], f"Write {C.THIN_WORDS}+ word product description"),
    "Near-Duplicate Content": ([*P, "Similar Product URL", "Similarity %"], "Rewrite so each description is unique"),
    "Spelling & Grammar": ([*P, "Field", "Error", "Suggestion"], "Correct the text in Shopify"),
    "Missing Image Alt Text": ([*P, "Images Missing Alt", "Total Images"], "Add alt text to product images"),
    "Oversized Images": ([*P, "Image URL", "Size (KB)"], "Compress image under 1 MB (count = images, not products)"),
    "Broken Images": ([*P, "Image URL", "Status Code"], "Re-upload or remove image"),
    "Broken Outbound Links": ([*P, "Link URL", "Status Code"], "Fix or remove link in description"),
    "Product Schema Issues": ([*P, "Problem"], "Fix product structured data"),
    "Out of Stock Indexed": ([*P, "Stock Status"], "Restock, noindex, or redirect"),
    "Open Graph Missing": ([*P, "Missing Tags"], "Add social sharing tags (theme)"),
    "Tracking Missing": ([*P, "Missing Tags"], "Add missing tracking tag"),
    "Mixed Content": ([*P, "HTTP Resource URL"], "Load resource over HTTPS"),
    "URL Format Issues": ([*P, "Problem"], "Use lowercase hyphenated URL"),
    "Accessibility Issues": (["Page URL", "Page", "Problem", "Count"], "Fix labels, contrast and headings"),
    "Missing from Sitemap": ([*P, "Product Status"], "Publish to Online Store / check sitemap"),
    "Orphan Products": ([*P, "Reason"], "Add the product to a published collection"),
    "Crawl Depth over 3": ([*P, "Clicks from Homepage"], "Link the product from menus/collections closer to home"),
    "Empty Collections": (["Collection URL", "Collection Title", "Products"], "Add products, or unpublish/redirect the collection"),
    "Collection Issues": (["Collection URL", "Collection Title", "Problem", "Details"], "Fix collection SEO (title, meta, H1, canonical)"),
    "Pagination Issues": (["Page URL", "Collection Title", "Problem"], "Paginated pages should self-canonicalise and be crawlable"),
    "Site-wide Issues": (["Check", "Result", "Recommended Fix"], "Fix once in theme / settings"),
    "Page Speed & Core Web Vitals": (["Page URL", "Page Type", "Performance", "LCP (s)", "CLS", "TBT (ms)", "Accessibility", "SEO", "Mobile Issues"], "Improve slow templates (images, apps, scripts)"),
    "Merchant Center Mismatch": ([*P, "Variant SKU", "Site Price", "GMC Price", "Site Availability", "GMC Availability", "Variants Affected"], "Resync feed so price/stock match the site"),
    "Merchant Center Disapproved": ([*P, "GMC Status", "Issues", "Variants Affected"], "Fix the listed GMC issues"),
    "Missing from Merchant Center": ([*P, "Stock Status", "Variants on Site"], "Check product is in the Google & YouTube channel"),
    "GMC Landing Page Issues": ([*P, "Problem"], "Landing page must load, be indexable and buyable"),
    "Retail vs Wholesale Duplicates": (["TDO URL", "TDO Title", "WDO URL", "Match", "Similarity %"], "Rewrite retail copy or canonicalise wholesale"),
}
if not C.SPELL_ENABLED: TABS.pop("Spelling & Grammar", None)
if not C.PAGESPEED_ENABLED: TABS.pop("Page Speed & Core Web Vitals", None)
NO_DATE = {"Site-wide Issues"}


def header(t):
    h = TABS[t][0]
    return h if t in NO_DATE else h + ["Checked On"]


# ---------------- logging & state
LOG = open(os.path.join(C.LOGS, f"audit_{TODAY}.log"), "a", encoding="utf-8")


def log(*a):
    msg = f"{datetime.datetime.now():%H:%M:%S} " + " ".join(str(x) for x in a)
    print(msg, flush=True); LOG.write(msg + "\n"); LOG.flush()


STATE_FILE = os.path.join(C.DATA, "state.json")


def state():
    try: return json.load(open(STATE_FILE))
    except (OSError, ValueError): return {}


def save_state(s):
    tmp = STATE_FILE + ".tmp"; json.dump(s, open(tmp, "w")); os.replace(tmp, STATE_FILE)


# ---------------- output: one CSV per tab (output/<run date>/<Tab>.csv)
import csv, shutil


def run_dir():
    s = state()
    if not s.get("run_date"): s["run_date"] = TODAY; save_state(s)
    d = os.path.join(C.OUTPUT, s["run_date"]); os.makedirs(d, exist_ok=True)
    return d


def csv_path(t):
    return os.path.join(run_dir(), re.sub(r'[\/:*?"<>|&]+', "-", t) + ".csv")


def _write(t, rows, mode):
    p = csv_path(t); new = mode == "w" or not os.path.exists(p)
    with open(p, mode if not new else "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        if new: w.writerow(header(t))
        w.writerows(rows)


def ensure_tab(t):
    if not os.path.exists(csv_path(t)): _write(t, [], "w")


def replace_tab(t, rows):
    """Write one tab in full: local CSV + Google Sheet (idempotent)."""
    if t not in NO_DATE: rows = [list(r) + [TODAY] for r in rows]
    _write(t, rows, "w")
    sheet_write(t, rows, replace=True)
    log(f"  {t}: {len(rows)} rows")


def append_once(t, rows, key):
    """Append a batch's rows exactly once (marker in state) - safe to re-run after a crash."""
    s = state(); mk = f"{key}|{t}"
    if not rows or mk in set(s.get("written", [])): return
    rows = [list(r) + [TODAY] for r in rows]
    _write(t, rows, "a")
    sheet_write(t, rows, replace=False)
    s = state(); s.setdefault("written", []).append(mk); save_state(s)


def read_tab(t):
    p = csv_path(t)
    if not os.path.exists(p): return []
    with open(p, newline="", encoding="utf-8-sig") as f: return list(csv.reader(f))[1:]


def publish_latest():
    latest = os.path.join(C.OUTPUT, "latest")
    shutil.rmtree(latest, ignore_errors=True); shutil.copytree(run_dir(), latest)


# ---------------- Google Sheet output
# Every tab write goes to the sheet. Rules:
#  * a tab that already exists in the sheet (made by your team, or mapped in config.TAB_MAP) is never renamed or
#    cleared - new rows are ADDED under its own column headers, URLs already in the tab are skipped;
#  * a tab that does not exist is created (dark header) and is owned by the script: each run refreshes its rows.
SHEET_ID = C.SHEET_ID
_SH = None
_TABINFO = {}                       # sheet tab title -> {"gid", "header", "own"}
OWN_FILE = os.path.join(C.DATA, "sheet_own_tabs.json")


def _own_tabs():
    try: return set(json.load(open(OWN_FILE)).get(SHEET_ID, []))
    except (OSError, ValueError): return set()


def _mark_own(title):
    try: d = json.load(open(OWN_FILE))
    except (OSError, ValueError): d = {}
    d.setdefault(SHEET_ID, [])
    if title not in d[SHEET_ID]: d[SHEET_ID].append(title)
    json.dump(d, open(OWN_FILE, "w"))


def target_tab(t):
    return C.TAB_MAP.get(t, t)


def _tab(t):
    """Find (or create) the sheet tab for audit tab t; cached."""
    title = target_tab(t)
    if title in _TABINFO: return title, _TABINFO[title]
    meta = retry(lambda: sheets().get(spreadsheetId=SHEET_ID, fields="sheets.properties").execute())
    ids = {s["properties"]["title"]: s["properties"]["sheetId"] for s in meta["sheets"]}
    if title not in ids:
        r = retry(lambda: sheets().batchUpdate(spreadsheetId=SHEET_ID, body={"requests": [
            {"addSheet": {"properties": {"title": title, "gridProperties": {"frozenRowCount": 1}}}}]}).execute())
        gid = r["replies"][0]["addSheet"]["properties"]["sheetId"]
        retry(lambda: sheets().values().update(spreadsheetId=SHEET_ID, range=f"'{title}'!A1", valueInputOption="RAW",
                                               body={"values": [header(t)]}).execute())
        retry(lambda: sheets().batchUpdate(spreadsheetId=SHEET_ID, body={"requests": [
            {"repeatCell": {"range": {"sheetId": gid, "startRowIndex": 0, "endRowIndex": 1},
                            "cell": {"userEnteredFormat": {"textFormat": {"bold": True, "foregroundColor": {"red": 1, "green": 1, "blue": 1}},
                                                           "backgroundColor": {"red": 0.13, "green": 0.2, "blue": 0.33}}},
                            "fields": "userEnteredFormat(textFormat,backgroundColor)"}},
            {"updateDimensionProperties": {"range": {"sheetId": gid, "dimension": "COLUMNS", "startIndex": 0, "endIndex": 3},
                                           "properties": {"pixelSize": 340}, "fields": "pixelSize"}}]}).execute())
        _mark_own(title); log(f"  sheet: created tab '{title}'")
        hdr, own = header(t), True
    else:
        gid = ids[title]
        hdr = (retry(lambda: sheets().values().get(spreadsheetId=SHEET_ID, range=f"'{title}'!1:1").execute()).get("values") or [[]])[0]
        own = title in _own_tabs() and title not in C.TAB_MAP.values()
        if not hdr:   # empty existing tab: give it our header, still treated as "add only"
            hdr = header(t)
            retry(lambda: sheets().values().update(spreadsheetId=SHEET_ID, range=f"'{title}'!A1", valueInputOption="RAW", body={"values": [hdr]}).execute())
    _TABINFO[title] = {"gid": gid, "header": hdr, "own": own}
    return title, _TABINFO[title]


_URL_NAMES = {"product url", "page url", "url", "address", "affected url", "collection url", "tdo url", "link url"}


def _map_rows(t, sheet_hdr, rows, start_no):
    """Re-order our rows to the columns of an existing tab (matched by header name)."""
    ours = [h.strip().lower() for h in header(t)]
    url_i = next((i for i, h in enumerate(ours) if h in _URL_NAMES), 0)
    out = []
    for n, r in enumerate(rows):
        line = []
        for h in sheet_hdr:
            k = h.strip().lower()
            if k in ours: line.append(r[ours.index(k)] if ours.index(k) < len(r) else "")
            elif k.startswith(("sr no", "sr. no", "s.no", "#")): line.append(start_no + n)
            elif k in _URL_NAMES: line.append(r[url_i])
            elif k.startswith("status") and "status code" in ours: line.append(r[ours.index("status code")])
            elif ("date" in k or "checked" in k) and "checked on" in ours: line.append(r[ours.index("checked on")])
            elif k in ("title", "product title", "page title") and len(ours) > 1: line.append(r[1])
            else: line.append("")
        out.append(line)
    return out


def sheet_write(t, rows, replace):
    """Send rows of audit tab t to the Google Sheet (see rules above)."""
    if C.OUTPUT_MODE != "sheet": return
    title, info = _tab(t)
    rows = [["" if v is None else v for v in r] for r in rows]
    if info["own"]:
        if replace: retry(lambda: sheets().values().clear(spreadsheetId=SHEET_ID, range=f"'{title}'!A2:ZZ").execute())
        data = rows
    else:   # existing tab: add only new URLs, under its own headers
        existing = retry(lambda: sheets().values().get(spreadsheetId=SHEET_ID, range=f"'{title}'!A2:ZZ").execute()).get("values", [])
        seen = {c for row in existing for c in row if isinstance(c, str) and c.startswith("http")}
        ours = [h.strip().lower() for h in header(t)]
        ui = next((i for i, h in enumerate(ours) if h in _URL_NAMES), 0)
        fresh = [r for r in rows if not (r and str(r[ui]) in seen)]
        data = _map_rows(t, info["header"], fresh, len(existing) + 1)
    for i in range(0, len(data), 5000):
        chunk = data[i:i + 5000]
        retry(lambda: sheets().values().append(spreadsheetId=SHEET_ID, range=f"'{title}'!A1", valueInputOption="RAW",
                                               insertDataOption="INSERT_ROWS" if not info["own"] else "OVERWRITE",
                                               body={"values": chunk}).execute())


def sheets():
    global _SH
    if _SH is None:
        from google.oauth2 import service_account
        from googleapiclient.discovery import build
        cr = service_account.Credentials.from_service_account_file(C.SERVICE_ACCOUNT, scopes=["https://www.googleapis.com/auth/spreadsheets"])
        _SH = build("sheets", "v4", credentials=cr, cache_discovery=False).spreadsheets()
    return _SH


_LAST_CALL = [0.0]


def retry(fn, tries=8):
    """Google Sheets call with pacing (Google allows ~60 requests/min per user) and retry on 429 / network errors."""
    for a in range(tries):
        wait = 1.1 - (time.time() - _LAST_CALL[0])
        if wait > 0: time.sleep(wait)
        _LAST_CALL[0] = time.time()
        try: return fn()
        except Exception as e:
            if a == tries - 1: raise
            log("  sheet retry:", str(e)[:120]); time.sleep(min(90, 15 * (a + 1)))


# ---------------- HTTP (storefront)
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
S = requests.Session(); S.headers.update(UA); S.max_redirects = 10
S.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=40))


def fetch(u, **kw):
    """GET with retry on 429/network errors. Returns (response | Exception, ms)."""
    err = RuntimeError("rate limited")
    for a in range(6):
        t = time.time()
        try:
            r = S.get(u, timeout=30, **kw)
            if r.status_code == 429:
                time.sleep(int(r.headers.get("Retry-After") or 0) or 15 * (a + 1)); continue
            return r, round((time.time() - t) * 1000)
        except requests.TooManyRedirects as e:
            return e, 0
        except requests.RequestException as e:
            err = e; time.sleep(3)
    return err, 0


def link_status(u):
    """Status code for a link/image; 'No response' when unreachable."""
    try:
        r = S.head(u, timeout=15, allow_redirects=True)
        if r.status_code in (400, 403, 405) or r.status_code >= 500:
            r = S.get(u, timeout=15, allow_redirects=True, stream=True); r.close()
        return r.status_code, int(r.headers.get("content-length") or 0)
    except requests.RequestException:
        return "No response", 0


def handle(u):
    return u.rstrip("/").split("?")[0].rsplit("/", 1)[-1]


def name_from_url(u):
    return re.sub(r"[-_]+", " ", handle(u)).strip().title()


# ---------------- Shopify Admin
_TOKENS = {}


def shop_creds(store, fresh=False):
    """(domain, token) from the dashboard's app.db store_credentials (tdo / wdo). A fresh token is minted with the
    app's client credentials (same as the dashboard) and kept in memory only - app.db is never modified."""
    import sqlite3
    con = sqlite3.connect(f"file:{C.APP_DB}?mode=ro", uri=True)
    row = con.execute("select shop_domain, client_id, client_secret from store_credentials where lower(store_name)=?", (store.lower(),)).fetchone()
    con.close()
    if not row: raise SystemExit(f"No Shopify credentials for store '{store}' in app.db")
    dom, cid, sec = row
    if fresh or not _TOKENS.get(store):
        r = requests.post(f"https://{dom}/admin/oauth/access_token", timeout=30,
                          json={"client_id": cid, "client_secret": sec, "grant_type": "client_credentials"})
        if r.status_code != 200: raise SystemExit(f"Shopify token request failed for {store}: {r.status_code} {r.text[:150]}")
        _TOKENS[store] = r.json()["access_token"]
    return dom, _TOKENS[store]


def gql(store, q, v=None):
    dom, tok = shop_creds(store)
    for a in range(5):
        r = requests.post(f"https://{dom}/admin/api/{C.SHOPIFY_API_VERSION}/graphql.json",
                          headers={"X-Shopify-Access-Token": tok}, json={"query": q, "variables": v or {}}, timeout=120)
        if r.status_code == 401 and a == 0: dom, tok = shop_creds(store, fresh=True); continue
        if r.status_code in (429, 502, 503): time.sleep(5 * (a + 1)); continue
        r.raise_for_status(); return r.json()
    r.raise_for_status()


def bulk_export(store, query, out_file):
    """Run a Shopify bulk query (read-only) and save the JSONL result."""
    while (gql(store, "{currentBulkOperation{status}}")["data"]["currentBulkOperation"] or {}).get("status") in ("CREATED", "RUNNING"):
        log("  waiting for another bulk export on", store); time.sleep(20)
    res = gql(store, 'mutation($q:String!){bulkOperationRunQuery(query:$q){bulkOperation{id} userErrors{message}}}', {"q": query})
    errs = res["data"]["bulkOperationRunQuery"]["userErrors"]
    if errs: raise SystemExit(f"Shopify bulk export error: {errs}")
    while True:
        time.sleep(15)
        op = gql(store, "{currentBulkOperation{status objectCount url errorCode}}")["data"]["currentBulkOperation"]
        log(f"  bulk {store}: {op['status']} {op['objectCount']}")
        if op["status"] in ("COMPLETED", "FAILED", "CANCELED", "EXPIRED"): break
    if op["status"] != "COMPLETED": raise SystemExit(f"bulk export failed: {op}")
    if not op["url"]: open(out_file, "w").close(); return
    with requests.get(op["url"], stream=True, timeout=900) as r, open(out_file + ".tmp", "wb") as f:
        for ch in r.iter_content(1 << 20): f.write(ch)
    os.replace(out_file + ".tmp", out_file)


def load_products(path=None):
    """Products from the Admin export with _img, _var, _col children attached. Key = handle."""
    path = path or os.path.join(C.DATA, "products.jsonl")
    P_, by = {}, {}
    for line in open(path, encoding="utf-8"):
        o = json.loads(line)
        if "handle" in o and "__parentId" not in o:
            o["_img"], o["_var"], o["_col"] = [], [], []; P_[o["id"]] = o
        elif o.get("__parentId") in P_:
            par = P_[o["__parentId"]]
            if "price" in o: par["_var"].append(o)
            elif "image" in o or "alt" in o: par["_img"].append(o)
            elif "handle" in o: par["_col"].append(o["handle"])
    for p in P_.values(): by[p["handle"]] = p
    return by


num = lambda gid: str(gid).rsplit("/", 1)[-1]


def live(p):
    return p.get("status") == "ACTIVE" and bool(p.get("onlineStoreUrl"))


# ---------------- Viktor (Merchant Center access)
VIKTOR = "https://api.viktor.com/api/public/v1"


def viktor_run(code, args, timeout=600):
    """Run a Python script in Viktor's sandbox and return (stdout, [artifact bytes])."""
    if not C.env("VIKTOR_API_KEY"): raise SystemExit("VIKTOR_API_KEY missing in .env")
    H = {"Authorization": "Bearer " + C.env("VIKTOR_API_KEY")}
    run = requests.post(f"{VIKTOR}/scripts/runs", headers=H, timeout=120,
                        json={"code": code, "args": args, "timeout_seconds": timeout, "wait_seconds": 5}).json()
    rid = run["id"]
    while run.get("status") not in ("completed", "failed", "timed_out", "cancelled"):
        time.sleep(15)
        run = requests.get(f"{VIKTOR}/scripts/runs/{rid}", headers=H, timeout=60).json()
    res = run.get("result") or {}
    if run["status"] != "completed" or res.get("exit_code"):
        raise RuntimeError(f"Viktor run {rid} {run['status']}: {(res.get('stderr') or '')[-400:]}")
    files = []
    for a in res.get("artifacts", []):
        u = requests.get(f"{VIKTOR}/files/{a['id']}/download-url", headers=H, timeout=60).json()["url"]
        files.append(requests.get(u, timeout=600).content)
    return res.get("stdout", ""), files
