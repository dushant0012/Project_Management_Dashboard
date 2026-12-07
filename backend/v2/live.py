"""Fresh numbers straight from the live source, for the new dashboard's Overview tables.

Pulling a whole window from a source on every page open is too slow (Freshdesk
takes minutes for 30 days), so each helper reads only what changed since the
newest record already stored, and the page merges that over the stored rows.
Every helper is cached for a short while, never raises, and returns
``(rows, info)`` where ``info`` says if it was live and why not if it wasn't:

    {"live": True, "at": "<iso time>", "fetched": 12}
    {"live": False, "at": None, "error": "why"}

Read-only: nothing here writes to a store or to the database.
"""

from __future__ import annotations

import json
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

from database import get_db

_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}


_running: set[str] = set()


def _json_default(o: Any) -> Any:
    if isinstance(o, (set, frozenset, tuple)):
        return sorted(o) if isinstance(o, (set, frozenset)) else list(o)
    if isinstance(o, (datetime, date)):
        return o.isoformat()
    return str(o)


def _save(key: str, value: Any) -> None:
    """Keep a successful pull in the database (v2_live_cache), so the page shows it at once after a restart.
    Rows older than 14 days are dropped, so date-keyed feeds don't pile up. Never raises."""
    try:
        if not (isinstance(value, tuple) and len(value) == 2 and isinstance(value[1], dict) and value[1].get("live")):
            return
        payload = json.dumps(value, default=_json_default)
        now = _iso(datetime.now(timezone.utc))
        with get_db(write=True) as db:
            db.execute("CREATE TABLE IF NOT EXISTS v2_live_cache (key TEXT PRIMARY KEY, saved_at TEXT NOT NULL, payload TEXT NOT NULL)")
            db.execute("INSERT INTO v2_live_cache(key, saved_at, payload) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET saved_at=excluded.saved_at, payload=excluded.payload",
                       (key, now, payload))
            db.execute("DELETE FROM v2_live_cache WHERE saved_at < ?", (_iso(datetime.now(timezone.utc) - timedelta(days=14)),))
    except Exception:
        pass


def _load(key: str) -> Any:
    """The last pull saved for this feed, or None."""
    try:
        with get_db() as db:
            r = db.execute("SELECT payload FROM v2_live_cache WHERE key=?", (key,)).fetchone()
        return tuple(json.loads(r[0])) if r else None
    except Exception:
        return None


def _cached(key: str, ttl: float, fn: Callable[[], Any], default: Any = None) -> Any:
    """Cached for ``ttl`` seconds. With a ``default`` the call never waits: it returns the last
    answer (the last one saved in the database after a restart, or the default the very first time)
    and refreshes in the background. Every successful pull is saved to the database."""
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    if default is None:
        value = fn()
        with _lock:
            _cache[key] = (time.time(), value)
        _save(key, value)
        return value

    if hit is None:
        saved = _load(key)
        if saved is not None:
            hit = (0.0, saved)  # stale, so a refresh starts below, but it shows meanwhile
            with _lock:
                _cache.setdefault(key, hit)

    def refresh() -> None:
        try:
            value = fn()
            old = hit[1] if hit else None
            if old is not None and not value[1].get("live") and old[1].get("live"):
                # The source didn't answer this time: keep showing the last good pull, and say why it's old.
                value = (old[0], {**old[1], "stale_error": value[1].get("error")})
            with _lock:
                _cache[key] = (time.time(), value)
            _save(key, value)
        finally:
            with _lock:
                _running.discard(key)

    with _lock:
        start = key not in _running
        if start:
            _running.add(key)
    if start:
        threading.Thread(target=refresh, daemon=True, name=f"live-{key}").start()
    return hit[1] if hit else default


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def freshdesk_changes(max_pages: int = 8, ttl: float = 120.0) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Tickets Freshdesk changed since the newest one we have stored, in the stored row shape."""

    def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        try:
            from services import freshdesk_service as fd

            with get_db() as db:
                newest = db.execute("SELECT MAX(updated_at) FROM freshdesk_tickets").fetchone()[0]
                agents = {r["id"]: r["name"] for r in db.execute("SELECT id, name FROM freshdesk_agents")}
            try:
                since = datetime.fromisoformat((newest or "").replace("Z", "+00:00")) - timedelta(minutes=10)
            except ValueError:
                since = datetime.now(timezone.utc) - timedelta(days=1)
            since = max(since, datetime.now(timezone.utc) - timedelta(days=14))
            email_cfg, groups = fd._fetch_email_configs(), fd._fetch_groups()
            out: list[dict[str, Any]] = []
            pages = 0
            batch: list[dict[str, Any]] = []
            for t in fd._ticket_pages(_iso(since)):
                batch.append(t)
                if len(batch) >= 100:
                    pages += 1
                    if pages >= max_pages:
                        break
            for t in batch:
                p = fd._parse_ticket(t, email_cfg, groups)
                p["agent_name"] = agents.get(p.get("agent_id")) or ""
                p["escalated"] = 0
                out.append(p)
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out)}
        except Exception as e:  # no key, rate limit, network…
            return [], {"live": False, "at": None, "error": str(e)[:160]}

    return _cached("freshdesk", ttl, run, default=([], {"live": False, "at": None, "loading": True}))


def merge_by_id(stored: list[dict[str, Any]], fresh: list[dict[str, Any]], key: str = "id") -> list[dict[str, Any]]:
    """Stored rows with the live ones replacing or adding to them."""
    if not fresh:
        return stored
    live = {r[key]: r for r in fresh}
    return [r for r in stored if r[key] not in live] + list(live.values())


# ── Shopify orders ────────────────────────────────────────────────────────

_ORDERS_Q = """query($q:String!,$after:String){orders(first:250,after:$after,query:$q,sortKey:CREATED_AT){
  pageInfo{hasNextPage endCursor}
  nodes{id name createdAt cancelledAt test displayFinancialStatus
        currentTotalPriceSet{shopMoney{amount}} customer{id}}}}"""


def shopify_orders_since(store: str, since_iso: str, max_pages: int = 8, ttl: float = 300.0) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Orders a Shopify store got after ``since_iso`` (live, read-only)."""

    def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        try:
            from services.live_api_mcp_tools import call_tool

            out: list[dict[str, Any]] = []
            after = None
            for _ in range(max_pages):
                data = call_tool("shopify_live_query", {"store": store, "query": _ORDERS_Q,
                                                        "variables": {"q": f"created_at:>'{since_iso}'", "after": after}})["data"]["orders"]
                for n in data["nodes"]:
                    if n.get("test") or n.get("cancelledAt"):
                        continue
                    out.append({
                        "id": n["id"], "name": n["name"], "created_at": n["createdAt"],
                        "total": float(((n.get("currentTotalPriceSet") or {}).get("shopMoney") or {}).get("amount") or 0),
                        "customer_gid": (n.get("customer") or {}).get("id"),
                    })
                if not data["pageInfo"]["hasNextPage"]:
                    break
                after = data["pageInfo"]["endCursor"]
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out)}
        except Exception as e:
            return [], {"live": False, "at": None, "error": str(e)[:160]}

    return _cached(f"orders:{store}:{since_iso}", ttl, run)


# ── Shopify products ──────────────────────────────────────────────────────

_PRODUCTS_Q = """query($q:String!,$after:String){products(first:50,after:$after,query:$q,sortKey:UPDATED_AT,reverse:true){
  pageInfo{hasNextPage endCursor}
  nodes{id status updatedAt totalInventory
        variants(first:25){nodes{price compareAtPrice}}}}}"""


def shopify_products_changed(store: str, days: int = 2, max_pages: int = 12, ttl: float = 300.0) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """Products changed in the last ``days`` days, keyed by numeric Shopify product id: status, price, compare-at, stock."""

    def run() -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
        try:
            from services.live_api_mcp_tools import call_tool

            since = _iso(datetime.now(timezone.utc) - timedelta(days=days))
            out: dict[str, dict[str, Any]] = {}
            after = None
            for _ in range(max_pages):
                data = call_tool("shopify_live_query", {"store": store, "query": _PRODUCTS_Q,
                                                        "variables": {"q": f"updated_at:>'{since}'", "after": after}})["data"]["products"]
                for n in data["nodes"]:
                    vs = (n.get("variants") or {}).get("nodes") or []
                    prices = [float(v["price"]) for v in vs if v.get("price") not in (None, "")]
                    cmp_ = [float(v["compareAtPrice"]) for v in vs if v.get("compareAtPrice") not in (None, "")]
                    out[n["id"].rsplit("/", 1)[-1]] = {
                        "status": str(n.get("status") or "").lower(),
                        "price": min(prices) if prices else None,
                        "compare_at": max(cmp_) if cmp_ else None,
                        "stock": n.get("totalInventory"),
                    }
                if not data["pageInfo"]["hasNextPage"]:
                    break
                after = data["pageInfo"]["endCursor"]
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out)}
        except Exception as e:
            return {}, {"live": False, "at": None, "error": str(e)[:160]}

    return _cached(f"products:{store}:{days}", ttl, run, default=({}, {"live": False, "at": None, "loading": True}))


# ── ShipStation order lines (Orders page) ─────────────────────────────────


def shipstation_lines(ttl: float = 120.0) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Today's ShipStation order lines, classified into pickup / pick list / review (read-only, nothing saved)."""

    def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        try:
            from services.dispatch_board_service import fetch_shipstation_lines

            lines, start = fetch_shipstation_lines()
            return lines, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(lines), "since": start.isoformat()}
        except Exception as e:  # no key, no orders yet today, rate limit…
            return [], {"live": False, "at": None, "error": str(e)[:160]}

    return _cached("shipstation", ttl, run, default=([], {"live": False, "at": None, "loading": True}))


# ── Search Console top pages (SEO page) ───────────────────────────────────

GSC_SITES = {
    "TDO": "sc-domain:thedressoutlet.com",
    "UK": "https://thedressoutlet.co.uk/",
    "KOS": "https://koscouture.com/",
    "WDO": "sc-domain:wholesaledressoutlet.com",
    "IA": "sc-domain:immediateapparel.com",
}
_titles: dict[str, tuple[float, int | None]] = {}


def _title_len(url: str) -> int | None:
    import re
    import requests

    hit = _titles.get(url)
    if hit and time.time() - hit[0] < 86400:
        return hit[1]
    n = None
    try:
        r = requests.get(url, headers={"User-Agent": "Mozilla/5.0 (TDO SEO check)"}, timeout=15)
        m = re.search(r"<title[^>]*>(.*?)</title>", r.text, re.S | re.I) if r.status_code == 200 else None
        n = len(re.sub(r"\s+", " ", m.group(1)).strip()) if m else None
    except Exception:
        pass
    _titles[url] = (time.time(), n)
    return n


def _crux_key() -> str:
    """Chrome UX Report API key: SEO_CONSOLE_API_KEY in .env, or backend/seo_console_api_key.txt. Empty until one is added."""
    import os
    from pathlib import Path

    f = Path(__file__).resolve().parents[1] / "seo_console_api_key.txt"
    return os.getenv("SEO_CONSOLE_API_KEY") or (f.read_text("utf-8").strip() if f.exists() else "")


def _lcp_seconds(url: str, key: str) -> float | None:
    """Mobile LCP (p75, seconds) for the page, else for its whole site; None when Chrome has too little traffic."""
    import requests

    origin = "/".join(url.split("/", 3)[:3])
    for target in ({"url": url}, {"origin": origin}):
        try:
            r = requests.post(f"https://chromeuxreport.googleapis.com/v1/records:queryRecord?key={key}",
                              json={**target, "formFactor": "PHONE", "metrics": ["largest_contentful_paint"]}, timeout=15)
            if r.status_code == 200:
                p75 = r.json()["record"]["metrics"]["largest_contentful_paint"]["percentiles"]["p75"]
                return round(float(p75) / 1000, 1)
        except Exception:
            continue
    return None


def gsc_top_pages(start: str | None = None, end: str | None = None, per_store: int = 15, ttl: float = 3600.0) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Top pages per store from Google Search Console for the dates asked (default: the last 28 days, ending 2 days ago),
    with each page's title length. Search Console itself keeps about 16 months, so it is the history: nothing is copied."""
    last = datetime.now(timezone.utc).date() - timedelta(days=2)  # newest day Search Console has final numbers for
    try:
        e_d = min(date.fromisoformat(end), last) if end else last
        s_d = date.fromisoformat(start) if start else e_d - timedelta(days=27)
    except ValueError:
        e_d = last
        s_d = e_d - timedelta(days=27)
    s_d = max(s_d, e_d - timedelta(days=486))  # the furthest back Search Console answers
    if s_d > e_d:
        s_d = e_d

    def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        try:
            from concurrent.futures import ThreadPoolExecutor
            from pathlib import Path

            from google.auth.transport.requests import Request
            from google.oauth2.credentials import Credentials
            from googleapiclient.discovery import build

            creds = Credentials.from_authorized_user_file(
                str(Path(__file__).resolve().parents[1] / "seo_console_token.json"), ["https://www.googleapis.com/auth/webmasters.readonly"])
            if not creds.valid:
                creds.refresh(Request())  # in memory only; the token file is never rewritten
            def one(item: tuple[str, str]) -> list[dict[str, Any]]:
                store, site = item
                svc = build("searchconsole", "v1", credentials=creds, cache_discovery=False)
                res = svc.searchanalytics().query(siteUrl=site, body={
                    "startDate": s_d.isoformat(), "endDate": e_d.isoformat(), "dimensions": ["page"],
                    "rowLimit": per_store, "type": "web"}).execute()
                return [{"store": store, "url": r["keys"][0], "clicks": int(r["clicks"]), "impressions": int(r["impressions"]),
                         "ctr": round(r["ctr"] * 100, 2), "position": round(r["position"], 1)} for r in res.get("rows", [])]

            with ThreadPoolExecutor(max_workers=5) as pool:
                rows = [r for part in pool.map(one, GSC_SITES.items()) for r in part]
            with ThreadPoolExecutor(max_workers=8) as pool:
                for r, n in zip(rows, pool.map(lambda r: _title_len(r["url"]), rows)):
                    r["title_len"] = n
            ckey = _crux_key()
            with ThreadPoolExecutor(max_workers=8) as pool:
                for r, v in zip(rows, pool.map(lambda r: _lcp_seconds(r["url"], ckey) if ckey else None, rows)):
                    r["lcp"] = v
            return rows, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(rows), "from": s_d.isoformat(), "to": e_d.isoformat(), "speed_key": bool(ckey)}
        except Exception as e:
            return [], {"live": False, "at": None, "error": str(e)[:160]}

    return _cached(f"gsc_pages:{s_d}:{e_d}", ttl, run, default=([], {"live": False, "at": None, "loading": True}))


# ── Klaviyo campaigns and flow emails (Email Marketing page) ──────────────

_KL_REV = "2026-04-15"
_KL_STATS = ["delivered", "opens", "clicks", "unsubscribes", "bounced", "spam_complaints", "conversion_uniques", "conversion_value"]


def klaviyo_messages(start: str, end: str, ttl: float = 900.0) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """Campaign and flow-email numbers for a date range, straight from Klaviyo, keyed by message id.

    One Klaviyo account per store: TDO uses KLAVIYO_API_KEY; the others light up on their own the moment their
    key is added to the backend .env as KLAVIYO_API_KEY_UK / _KOS / _WDO / _IA (read-only keys are enough)."""

    def keys() -> dict[str, str]:
        import os

        from config import settings

        out = {"TDO": settings.KLAVIYO_API_KEY or ""}
        for st in ("UK", "KOS", "WDO", "IA"):
            out[st] = os.getenv(f"KLAVIYO_API_KEY_{st}", "")
        return out

    def one_store(store: str, key: str) -> dict[str, dict[str, Any]]:
        import requests
        from concurrent.futures import ThreadPoolExecutor

        H = {"Authorization": f"Klaviyo-API-Key {key}", "revision": _KL_REV, "accept": "application/json", "content-type": "application/json"}

        def get(path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
            r = requests.get(f"https://a.klaviyo.com/api/{path}", headers=H, params=params, timeout=40)
            r.raise_for_status()
            return r.json()

        metric = next((m["id"] for m in get("metrics/")["data"] if m["attributes"]["name"] == "Placed Order"), None)
        tf = {"start": f"{start}T00:00:00+00:00", "end": f"{(date.fromisoformat(end) + timedelta(days=1)).isoformat()}T00:00:00+00:00"}

        def report(kind: str) -> list[dict[str, Any]]:
            body = {"data": {"type": f"{kind}-values-report", "attributes": {"timeframe": tf, "conversion_metric_id": metric, "statistics": _KL_STATS}}}
            r = requests.post(f"https://a.klaviyo.com/api/{kind}-values-reports/", headers=H, json=body, timeout=90)
            r.raise_for_status()
            return r.json()["data"]["attributes"]["results"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            camp_f, flow_f = pool.submit(report, "campaign"), pool.submit(report, "flow")
            camp_rows, flow_rows = camp_f.result(), flow_f.result()

        flows = {f["id"]: f["attributes"] for f in get("flows/", {"page[size]": 50})["data"]}
        names: dict[str, dict[str, Any]] = {}
        page = get("campaigns/", {"filter": "equals(messages.channel,'email')", "include": "campaign-messages", "page[size]": 50, "sort": "-scheduled_at"})
        for _ in range(6):
            camps = {c["id"]: c["attributes"] for c in page["data"]}
            for inc in page.get("included", []):
                d = (inc["attributes"] or {}).get("definition") or {}
                cid = next((c["id"] for c in page["data"] if any(m["id"] == inc["id"] for m in c["relationships"]["campaign-messages"]["data"])), None)
                ca = camps.get(cid, {})
                names[inc["id"]] = names[cid] = {"name": ca.get("name"), "label": d.get("label"), "subject": (d.get("content") or {}).get("subject"),
                                                 "status": ca.get("status"), "sent": (ca.get("send_time") or ca.get("scheduled_at") or "")[:10]}
            nxt = (page.get("links") or {}).get("next")
            if not nxt:
                break
            r = requests.get(nxt, headers=H, timeout=40)
            r.raise_for_status()
            page = r.json()

        def counts(s: dict[str, Any]) -> dict[str, Any]:
            return {"delivered": s.get("delivered") or 0, "opened": s.get("opens") or 0, "clicked": s.get("clicks") or 0,
                    "unsubscribed": s.get("unsubscribes") or 0, "bounced": s.get("bounced") or 0, "spam": s.get("spam_complaints") or 0,
                    "orders": s.get("conversion_uniques") or 0, "revenue": s.get("conversion_value") or 0}

        out: dict[str, dict[str, Any]] = {}
        for r in camp_rows:
            mid = r["groupings"]["campaign_message_id"]
            n = names.get(mid) or names.get(r["groupings"].get("campaign_id")) or {}
            out[mid] = {"store": store, "type": "Campaign", "attribute_name": n.get("name"), "message_name": n.get("label") or n.get("name"),
                        "subject": n.get("subject"), "status": n.get("status"), "sent": n.get("sent"), **counts(r["statistics"])}
        for r in flow_rows:
            mid = r["groupings"]["flow_message_id"]
            f = flows.get(r["groupings"]["flow_id"], {})
            out[mid] = {"store": store, "type": "Flow", "attribute_name": f.get("name"), "message_name": None, "subject": None,
                        "status": (f.get("status") or "").title(), "sent": None, **counts(r["statistics"])}
        return out

    def run() -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
        try:
            from concurrent.futures import ThreadPoolExecutor

            ks = keys()
            have = {s: k for s, k in ks.items() if k}
            waiting = [s for s, k in ks.items() if not k]
            out: dict[str, dict[str, Any]] = {}
            errors: dict[str, str] = {}
            with ThreadPoolExecutor(max_workers=max(1, len(have))) as pool:
                futs = {s: pool.submit(one_store, s, k) for s, k in have.items()}
                for s, f in futs.items():
                    try:
                        out.update(f.result())
                    except Exception as e:  # a bad key for one store must not hide the others
                        errors[s] = str(e)[:100]
            info = {"live": bool(out), "at": _iso(datetime.now(timezone.utc)) if out else None, "fetched": len(out),
                    "connected": [s for s in have if s not in errors], "failed": errors, "waiting_for_key": waiting}
            return out, info
        except Exception as e:
            return {}, {"live": False, "at": None, "error": str(e)[:160]}

    return _cached(f"klaviyo:{start}:{end}", ttl, run, default=({}, {"live": False, "at": None, "loading": True}))


# ── The Orders workbook: Pickups, Pick List, RISKEY, RF Hold Orders ───────


def orders_sheet(ttl: float = 120.0) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """The team's Orders Google Sheet, read-only: pickup and pick-list lines plus risk / RF-hold cases.
    Set DISPATCH_BOARD_SHEET_ID in the backend .env to the workbook's id."""

    def run() -> tuple[dict[str, Any] | None, dict[str, Any]]:
        try:
            from config import settings
            from services.dispatch_board_service import fetch_operational_sheet

            if not (settings.DISPATCH_BOARD_SHEET_ID or "").strip():
                return None, {"live": False, "at": None, "error": "DISPATCH_BOARD_SHEET_ID is not set"}
            data = fetch_operational_sheet()
            return data, {"live": True, "at": _iso(datetime.now(timezone.utc)), "lines": len(data["order_lines"]), "cases": len(data["cases"])}
        except Exception as e:
            return None, {"live": False, "at": None, "error": str(e)[:160]}

    return _cached("orders_sheet", ttl, run, default=(None, {"live": False, "at": None, "loading": True}))


# ── Faire (wholesale marketplace) ─────────────────────────────────────────


def faire_orders(since_date: str, ttl: float = 900.0) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Faire orders created on or after ``since_date`` (YYYY-MM-DD), reduced to what the pages need.

    Reads FAIRE_ACCESS_TOKEN and, if it's ever added, FAIRE_IM_ACCESS_TOKEN (the second Faire account)."""

    def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        try:
            import os

            from faire_service import FaireService

            accounts = [("FAIRE", os.getenv("FAIRE_ACCESS_TOKEN") or os.getenv("FAIRE_API_KEY") or ""),
                        ("FAIRE_IM", os.getenv("FAIRE_IM_ACCESS_TOKEN") or "")]
            out: list[dict[str, Any]] = []
            used: list[str] = []
            for label, token in accounts:
                if not token:
                    continue
                used.append(label)
                for o in FaireService(access_token=token).get_orders(created_at_min=f"{since_date}T00:00:00Z"):
                    items = [(i.get("product_name") or i.get("sku") or "Item", int(i.get("quantity") or 0), (i.get("price_cents") or 0) * int(i.get("quantity") or 0) / 100)
                             for i in o.get("items", []) if str(i.get("state") or "").upper() != "CANCELED"]
                    if not items:
                        continue
                    out.append({"account": label, "id": o["id"], "retailer_id": o.get("retailer_id"), "created_at": str(o.get("created_at") or ""),
                                "gross": round(sum(x[2] for x in items), 2), "items": items})
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out), "accounts": used}
        except Exception as e:
            return [], {"live": False, "at": None, "error": str(e)[:160]}

    return _cached(f"faire:{since_date}", ttl, run, default=([], {"live": False, "at": None, "loading": True}))


def faire_sales_store(rg: dict[str, tuple[str, str]]) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Faire as one more store on the Sales page: totals for the chosen dates, the period before and the same days last year."""
    orders, info = faire_orders(rg["ly"][0])
    if not info.get("live"):
        return None, info

    def total(a: str, b: str) -> list[float | None]:
        os_ = [o for o in orders if a <= o["created_at"][:10] <= b]
        gross = round(sum(o["gross"] for o in os_), 2)
        n = len(os_)
        return [gross, 0.0, gross, 0.0, n, round(gross / n, 2) if n else None]  # Faire doesn't report returns or discounts

    def products(a: str, b: str) -> list[list[Any]]:
        agg: dict[str, list[float]] = {}
        for o in orders:
            if a <= o["created_at"][:10] <= b:
                for name, qty, gross in o["items"]:
                    v = agg.setdefault(name, [0.0, 0.0])
                    v[0] += gross
                    v[1] += qty
        return [[k, round(v[0], 2), v[1]] for k, v in sorted(agg.items(), key=lambda kv: -kv[1][0])[:12]]

    d = {"cur": [total(*rg["cur"])], "prev": [total(*rg["prev"])], "ly": [total(*rg["ly"])],
         "pr_c": products(*rg["cur"]), "pr_p": products(*rg["prev"])}
    return d, info


def shopify_units_sold(store: str, days: int = 30, ttl: float = 900.0) -> tuple[dict[str, int], dict[str, Any]]:
    """Units sold per numeric Shopify product id over the last ``days`` days (ShopifyQL; needs the read_reports scope)."""

    def run() -> tuple[dict[str, int], dict[str, Any]]:
        try:
            from services.live_api_mcp_tools import call_tool

            q = ('query { x: shopifyqlQuery(query: "FROM sales SHOW net_items_sold GROUP BY product_id '
                 f'SINCE -{int(days)}d UNTIL today ORDER BY net_items_sold DESC LIMIT 1000") {{ tableData {{ rows }} parseErrors }} }}')
            x = call_tool("shopify_live_query", {"store": store, "query": q})["data"]["x"]
            if x.get("parseErrors"):
                raise RuntimeError(str(x["parseErrors"])[:120])
            out = {str(r["product_id"]): int(float(r["net_items_sold"] or 0)) for r in (x.get("tableData") or {}).get("rows", []) if r.get("product_id")}
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out)}
        except Exception as e:  # e.g. IA's token has no read_reports scope
            return {}, {"live": False, "at": None, "error": str(e)[:120]}

    return _cached(f"units:{store}:{days}", ttl, run, default=({}, {"live": False, "at": None, "loading": True}))


def redo_returns(since: str, ttl: float = 900.0) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Return items (sku, reason, created_at) Redo changed on or after ``since`` (YYYY-MM-DD). Read-only; empty until Redo has newer returns."""

    def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        try:
            from services.merchandising import redo_returns_service as rs

            data = rs.fetch_all_redo_orders(since)
            out: list[dict[str, Any]] = []
            for ret in data.get("returns", []):
                created = str(ret.get("createdAt") or ret.get("created_at") or ret.get("updatedAt") or "")
                for i, it in enumerate(ret.get("items") or []):
                    sku = str(it.get("sku") or "").strip()
                    if sku:
                        out.append({"key": f"{ret.get('id')}:{i}:{sku}", "sku": sku, "created_at": created,
                                    "reason": str(it.get("reason") or "Not specified").strip().capitalize()})
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out)}
        except Exception as e:
            return [], {"live": False, "at": None, "error": str(e)[:160]}

    return _cached(f"redo:{since}", ttl, run, default=([], {"live": False, "at": None, "loading": True}))


def shopify_stock(store: str, ttl: float = 1800.0, max_pages: int = 800) -> tuple[dict[str, int], dict[str, Any]]:
    """Total stock for every product in a store, keyed by numeric product id (read-only, refreshed every 30 minutes)."""

    def run() -> tuple[dict[str, int], dict[str, Any]]:
        try:
            from services.live_api_mcp_tools import call_tool

            q = "query($after:String){ products(first:250, after:$after){ nodes{ id totalInventory } pageInfo{ hasNextPage endCursor } } }"
            out: dict[str, int] = {}
            after = None
            for _ in range(max_pages):
                d = call_tool("shopify_live_query", {"store": store, "query": q, "variables": {"after": after}})["data"]["products"]
                for n in d["nodes"]:
                    out[n["id"].rsplit("/", 1)[-1]] = int(n.get("totalInventory") or 0)
                if not d["pageInfo"]["hasNextPage"]:
                    break
                after = d["pageInfo"]["endCursor"]
            else:
                raise RuntimeError("page limit reached; stock incomplete")
            return out, {"live": True, "at": _iso(datetime.now(timezone.utc)), "fetched": len(out)}
        except Exception as e:
            return {}, {"live": False, "at": None, "error": str(e)[:120]}

    return _cached(f"stock:{store}", ttl, run, default=({}, {"live": False, "at": None, "loading": True}))


# ── Sync now (the Sync button on each live page) ──────────────────────────

_manual: set[str] = set()  # pages whose Sync-now load is still running

# Which cached live feeds each page reads.
PAGE_FEEDS: dict[str, tuple[str, ...]] = {
    "ads": (),
    "sales": ("faire:",),
    "products": ("products:", "stock:", "units:"),
    "wholesale": ("orders:", "faire:"),
    "orders": ("orders_sheet", "shipstation"),
    "customer-service": ("freshdesk", "redo:"),
    "seo": ("gsc_pages",),
    "email-marketing": ("klaviyo:",),
}


def invalidate(page: str) -> int:
    """Mark the page's live feeds stale (the old answer keeps showing until the new one lands). Returns how many."""
    prefixes = PAGE_FEEDS.get(page, ())
    n = 0
    with _lock:
        for k, (_t, v) in list(_cache.items()):
            if k.startswith(prefixes):
                _cache[k] = (0.0, v)
                n += 1
    return n


def syncing(page: str) -> bool:
    """True while any of the page's feeds is still being pulled."""
    prefixes = PAGE_FEEDS.get(page, ())
    with _lock:
        return page in _manual or any(k.startswith(prefixes) for k in _running)
