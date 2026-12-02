"""Buying · pick what to order from a vendor's available-stock sheet.

Vendors share their open stock as Airtables (style, colour, photos, units per
size). The buyer used to scroll them with tiny pictures, guess what's new or
selling, and dictate the order by voice. Here each sheet becomes cards with
big pictures, and every line says:
  - New on this sheet (wasn't there at the last import)
  - whether we already sell the style, and how it sells for us (from Products,
    including the speed label)
  - which sizes are available
and the buyer clicks sizes to build the order, which is saved and copied as text.

Data: `v2_workspace` under "buying:data". A sheet is loaded from the
Airtable's CSV (⋯ → Download CSV); pictures are copied into uploads/buying at
import, because Airtable's picture links stop working after a few hours.
"""

from __future__ import annotations

import base64
import csv
import hashlib
import io
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from config import settings
from v2 import store
from v2.contract import Source, row

PAGE = "buying"
KEY = f"{PAGE}:data"
_IMG_HOSTS = (".airtableusercontent.com", ".airtable.com")
SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "1X", "2X", "3X", "0", "2", "4", "6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "14W", "16W", "18W", "20W", "22W", "24W", "26W"]

# The first lines of the London Times sheet as read on 2026-11-30, sizes S–16 only and no pictures.
_SEED_SIZES = ["S", "M", "L", "XL", "0", "2", "4", "6", "8", "10", "12", "14", "16"]
_SEED = """T10930M;BLACK;32;0 13 13 6 0 0 0 0 0 0 0 0 0
T10931M;FERN GREEN;21;0 0 0 0 0 0 1 2 0 0 0 0 0
T10931M;BLACK;10;0 0 0 0 0 0 1 1 0 0 0 0 0
T10759M;BLK/PURPLE;23;1 9 9 4 0 0 0 0 0 0 0 0 0
T10180M;BLACK;28;0 0 0 0 0 0 0 0 0 0 0 0 0
T10815M;BLACK;4;0 0 0 0 0 0 2 4 0 0 0 0 0
T7844M;NAVY MULTI;16;2 5 8 1 0 0 0 0 0 0 0 0 0
T5978M;BLACK/BLAC;35;0 0 0 0 0 0 3 0 0 0 0 0 0
T10812M;RUBY/GOLD;33;0 0 0 0 0 0 0 0 0 0 0 0 0
T10812M;NVY/FOREST;36;0 0 0 0 0 0 0 0 0 0 0 0 0
T10697M;NEUTRL CBO;5;0 0 0 0 0 0 1 1 0 0 0 0 0
T7620M;IVORY;29;0 0 0 0 0 0 0 0 0 0 0 0 0
T10623M;BLK/BROWN;5;0 1 2 2 0 0 0 0 0 0 0 0 0
T10013M;PINE/OLIVE;4;1 1 0 2 0 0 0 0 0 0 0 0 0
T10678M;DARK TEAL;38;0 0 0 0 0 0 0 2 0 0 0 0 0
T10687M;MAUVE/RUST;44;7 14 14 9 0 0 0 0 0 0 0 0 0"""


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(s).lower()).strip("-")[:50] or "x"


def _seed() -> dict[str, Any]:
    lines = []
    for ln in _SEED.splitlines():
        style, color, total, sizes = ln.split(";")
        q = {s: int(v) for s, v in zip(_SEED_SIZES, sizes.split()) if int(v) > 0}
        lines.append({"key": f"{style}|{color}", "style": style, "color": color, "total": int(total), "sizes": q, "images": [], "first_seen": "2026-11-30", "label": ""})
    return {"sample": True, "sheets": {"london-times": {"name": "London Times (JMB LT)", "vendor": "London Times", "imported_at": "2026-11-30", "imports": 1, "sizes": _SEED_SIZES, "lines": lines}}, "orders": {}}


def _data() -> dict[str, Any]:
    return store.get_workspace(KEY, _seed())


def _save(data: dict[str, Any], user: dict | None) -> None:
    store.save_workspace(KEY, data, by=(user or {}).get("name") or (user or {}).get("email") or "")


def _ours() -> dict[str, dict[str, Any]]:
    """Our catalogue by style number, to show how a vendor's style already sells for us."""
    try:
        from v2.sources import products_master

        return {r["style"].upper(): r for r in products_master._catalogue()}
    except Exception:
        return {}


def _int(v: Any) -> int:
    try:
        return int(float(str(v).replace(",", "").strip() or 0))
    except ValueError:
        return 0


def _fetch_image(url: str, folder: Path) -> str | None:
    """Copy one picture from Airtable into uploads; returns its /uploads path."""
    import requests

    try:
        host = (urlparse(url).hostname or "").lower()
        if urlparse(url).scheme != "https" or not any(host.endswith(h) or host == h.lstrip(".") for h in _IMG_HOSTS):
            return None
        r = requests.get(url, timeout=20, stream=True)
        if r.status_code != 200 or not str(r.headers.get("content-type", "")).startswith("image/"):
            return None
        body = r.content
        if len(body) > 8_000_000:
            return None
        name = hashlib.sha1(body).hexdigest()[:16] + ".jpg"
        folder.mkdir(parents=True, exist_ok=True)
        # Vendor photos are several MB each; a card needs far less. Keep them at 1200 px.
        try:
            from PIL import Image

            im = Image.open(io.BytesIO(body)).convert("RGB")
            im.thumbnail((1200, 1200))
            im.save(folder / name, "JPEG", quality=82, optimize=True)
        except Exception:
            (folder / name).write_bytes(body)
        return f"/uploads/buying/{folder.name}/{name}"
    except Exception:
        return None


def _parse(text: str) -> tuple[list[str], list[dict[str, Any]]]:
    rows = [r for r in csv.reader(io.StringIO(text)) if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise ValueError("The file has no rows")
    head = [h.strip() for h in rows[0]]
    low = [h.lower() for h in head]

    def col(*names: str) -> int | None:
        return next((i for i, h in enumerate(low) if any(n in h for n in names)), None)

    c_style, c_color, c_total, c_img, c_label = col("style"), col("color", "colour"), col("totalqty", "total"), col("image", "photo", "picture"), col("label")
    if c_style is None:
        raise ValueError("The file needs a Style column")
    used = {c for c in (c_style, c_color, c_total, c_img, c_label) if c is not None}
    # Every other column whose values are numbers is a size.
    size_cols = [i for i in range(len(head)) if i not in used and head[i] and any(re.fullmatch(r"-?\d+(\.0+)?", (r[i] if i < len(r) else "").strip() or "x") for r in rows[1:30])]
    sizes = [head[i] for i in size_cols]
    out = []
    for r in rows[1:]:
        get = lambda i: (r[i].strip() if i is not None and i < len(r) else "")  # noqa: E731
        style = get(c_style)
        if not style:
            continue
        q = {head[i]: _int(get(i)) for i in size_cols}
        q = {k: v for k, v in q.items() if v > 0}  # negative = oversold at the vendor
        urls = re.findall(r"\((https://[^)\s]+)\)", get(c_img)) or re.findall(r"https://\S+", get(c_img))
        out.append({"style": style, "color": get(c_color), "total": _int(get(c_total)) if c_total is not None else sum(q.values()), "sizes": q, "urls": urls[:3], "label": get(c_label)})
    return sizes, out


def _import(data: dict[str, Any], text: str, name: str, commit: bool) -> dict[str, Any]:
    sizes, parsed = _parse(text)
    sid = _slug(name)
    old = (data.get("sheets") or {}).get(sid) if not data.get("sample") else None
    known = {ln["key"]: ln for ln in (old or {}).get("lines", [])}
    new_keys = [f"{p['style']}|{p['color']}" for p in parsed if f"{p['style']}|{p['color']}" not in known]
    if not commit:
        return {"ok": True, "preview": {"lines": len(parsed), "units": sum(p["total"] for p in parsed), "sizes": sizes, "pictures": sum(1 for p in parsed if p["urls"]),
                                        "new": len(new_keys) if old else None, "gone": len([k for k in known if k not in {f"{p['style']}|{p['color']}" for p in parsed}]) if old else None, "sheet": name}}
    today = date.today().isoformat()
    folder = Path(settings.UPLOADS_DIR) / "buying" / sid
    jobs = [(i, u) for i, p in enumerate(parsed) for u in p["urls"] if not known.get(f"{p['style']}|{p['color']}", {}).get("images")]
    with ThreadPoolExecutor(max_workers=8) as pool:
        got = list(pool.map(lambda j: (j[0], _fetch_image(j[1], folder)), jobs))
    by_line: dict[int, list[str]] = {}
    for i, path in got:
        if path:
            by_line.setdefault(i, []).append(path)
    lines = []
    for i, p in enumerate(parsed):
        key = f"{p['style']}|{p['color']}"
        prev = known.get(key)
        lines.append({"key": key, "style": p["style"], "color": p["color"], "total": p["total"], "sizes": p["sizes"], "label": p["label"],
                      "images": by_line.get(i) or (prev or {}).get("images", []), "first_seen": (prev or {}).get("first_seen", today)})
    if data.get("sample"):
        data = {"sample": False, "sheets": {}, "orders": {}}
    ordered = [s for s in SIZE_ORDER if s in sizes] + [s for s in sizes if s not in SIZE_ORDER]
    data.setdefault("sheets", {})[sid] = {"name": name, "vendor": (old or {}).get("vendor") or name, "imported_at": today, "imports": (old or {}).get("imports", 0) + 1, "sizes": ordered, "lines": lines}
    return {"ok": True, "data": data, "added": len(lines), "new": len(new_keys) if old else None, "pictures": sum(len(v) for v in by_line.values()), "sheet": sid}


def create(data_in: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    data = _data()
    if data_in.get("csv_b64"):
        name = str(data_in.get("name") or "").strip() or "Vendor sheet"
        text = base64.b64decode(data_in["csv_b64"]).decode("utf-8-sig", errors="replace")
        out = _import(data, text, name, bool(data_in.get("commit")))
        if out.get("data"):
            _save(out.pop("data"), user)
        return out
    if "save_order" in data_in:
        sid = str(data_in.get("sheet") or "")
        if sid not in (data.get("sheets") or {}):
            raise ValueError("Unknown sheet")
        clean = {str(k): {str(s): _int(q) for s, q in (v or {}).items() if _int(q) > 0} for k, v in (data_in["save_order"] or {}).items()}
        data.setdefault("orders", {})[sid] = {k: v for k, v in clean.items() if v}
        _save(data, user)
        return {"ok": True}
    if data_in.get("vendor") is not None and data_in.get("sheet"):
        sh = (data.get("sheets") or {}).get(str(data_in["sheet"]))
        if not sh:
            raise ValueError("Unknown sheet")
        sh["vendor"] = str(data_in["vendor"])[:80]
        _save(data, user)
        return {"ok": True}
    raise ValueError("Nothing to do")


def load(store_key: str = "", **_: Any) -> dict[str, Any]:
    data = _data()
    sheets = data.get("sheets") or {}
    sid = store_key if store_key in sheets else next(iter(sheets), "")
    sh = sheets.get(sid) or {"name": "", "sizes": [], "lines": [], "imported_at": "", "imports": 0}
    ours = _ours()
    first_import = sh.get("imports", 1) <= 1
    rows = []
    for ln in sh["lines"]:
        mine = ours.get(ln["style"].upper())
        sp = (mine or {}).get("speed") or {}
        rows.append(row(ln["key"], {
            "style": ln["style"], "color": ln["color"], "total": ln["total"], "sizes_open": len(ln["sizes"]),
            "is_new": (not first_import) and ln["first_seen"] >= sh["imported_at"],
            "we_sell": bool(mine), "our_sold_30": mine["sold"][30] if mine else None, "our_sold_365": mine["sold"][365] if mine else None,
            "our_stock": mine["inventory"] if mine else None, "our_speed": sp.get("fast") or sp.get("slow") or "", "our_per_week": sp.get("per_week"),
        }, title=ln["style"], subtitle=ln["color"]))
        rows[-1]["detail"] = {"buying": {"sizes": ln["sizes"], "images": ln["images"], "label": ln.get("label", ""), "first_seen": ln["first_seen"]}}
    # What already works for us from this vendor: its styles we sell, best first.
    vendor = (sh.get("vendor") or "").casefold()
    mine_v = sorted((r for r in ours.values() if (r["vendor"] or "").casefold() == vendor and r["sold"][365] > 0), key=lambda r: -r["sold"][365])
    ours_top = [{"style": r["style"], "image": r["image"], "sold_365": r["sold"][365], "sold_30": r["sold"][30], "stock": r["inventory"],
                 "speed": (r.get("speed") or {}).get("fast") or (r.get("speed") or {}).get("slow") or "", "on_sheet": any(ln["style"].upper() == r["style"].upper() for ln in sh["lines"])} for r in mine_v[:8]]
    return {
        "fields": [],
        "rows": rows,
        "meta": {
            "ours_top": ours_top, "ours_count": sum(1 for r in ours.values() if (r["vendor"] or "").casefold() == vendor),
            "no_range": True, "sheet": sid, "sheet_name": sh["name"], "vendor": sh.get("vendor") or sh["name"], "sizes": sh["sizes"], "imported_at": sh["imported_at"], "first_import": first_import,
            "sheets": [{"key": k, "name": v["name"], "lines": len(v["lines"]), "imported_at": v["imported_at"]} for k, v in sheets.items()],
            "order": (data.get("orders") or {}).get(sid, {}),
            "sample_note": "A few real lines from the London Times sheet, without pictures and with part of the sizes. Import the sheet's CSV (in Airtable: ⋯ → Download CSV) to load every line, every size and the pictures." if data.get("sample") else "",
        },
    }


def workspace(**_: Any) -> dict[str, Any]:
    return {
        "team": {"bot": "Buying bot", "lead": "Buyer", "owner": "Farzan", "direction": "Buy what sells: new styles that fit our customer, reorders of what moves fast, in the sizes we run out of."},
        "skills": [
            {"title": "How does it sell elsewhere?", "summary": "Looks a style up on Nordstrom, Macy's, Dillard's and Google by style number and by picture: is it listed, at what price, how many reviews, is it marked best seller or on sale.", "ask": "Check <style> on other stores", "steps": ["Search the style number and the picture", "Note price, reviews, best-seller and sale marks per store", "Write one line per style: buy, skip or small test"], "rules": ["Say 'not found' rather than guess"], "stores": [], "skillStatus": "draft", "priority": 1, "lastRun": ""},
            {"title": "Read the vendor sheets", "summary": "Loads each vendor's sheet every morning and lists what's new and what sold out.", "ask": "What's new on the vendor sheets?", "steps": ["Load each sheet", "Compare with yesterday", "List new lines and lines that are gone"], "rules": [], "stores": [], "skillStatus": "draft", "priority": 2, "lastRun": ""},
            {"title": "Suggest the order", "summary": "Proposes an order per vendor: styles that sell fast for us and are running out, in the sizes we sell.", "ask": "Suggest an order for <vendor>", "steps": ["Take our fast sellers that are low on stock", "Match the vendor's open sizes to the sizes we sell", "Draft the order for approval"], "rules": ["Never send an order without approval"], "stores": [], "skillStatus": "draft", "priority": 3, "lastRun": ""},
        ],
    }


SOURCE = Source(key=PAGE, section="products", load=load, workspace=workspace, extra={"create": create})
