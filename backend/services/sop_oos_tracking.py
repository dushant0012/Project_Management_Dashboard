"""Sheet-backed out-of-stock reporting and constrained notification edits."""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from datetime import date as date_type, timedelta
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

WorkStatus = Literal["No activity", "Pending", "In progress", "Updated", "Unavailable"]
_WRITE_LOCK = threading.Lock()
_RECORDED_ACTIONS = {"canceled", "email sent", "final call - done", "final email sent - do not refund",
                     "replaced", "sc created", "initial call - done", "ffup email sent", "shipped"}


class OosRecord(BaseModel):
    row: int
    revision: str
    date_added: str
    order_date: str | None
    order_number: str
    channel: str
    item: str
    status: str
    refund_status: str
    follow_up: str
    notes: str
    amount: float | None = None


class OosDay(BaseModel):
    date: str
    orders: int
    emails_sent: int
    follow_ups: int
    pending: int
    work_status: WorkStatus
    amount: float | None = None


class OosReport(BaseModel):
    week_start: str
    week_end: str
    orders: int
    emails_sent: int
    follow_ups: int
    pending: int
    work_status: WorkStatus
    amount: float | None = None
    unpriced: int = 0
    daily: list[OosDay]
    records: list[OosRecord]
    status_options: list[str]


class OosUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    status: str | None = Field(default=None, max_length=100)
    follow_up: str | None = Field(default=None, max_length=2000)
    notes: str | None = Field(default=None, max_length=5000)

    @model_validator(mode="after")
    def has_fields(self):
        if all(getattr(self, name) is None for name in ("status", "follow_up", "notes")):
            raise ValueError("Supply at least one tracking field")
        return self


class OosSaved(BaseModel):
    saved: bool


def _cell(row: list, index: int) -> str:
    return str(row[index]) if index < len(row) else ""


def _header(raw: list) -> int:
    # The two identically named Status columns have distinct meanings. Fail
    # closed if the confirmed layout moves, rather than editing refund status.
    expected = {0: "dateadded", 1: "orderdate", 2: "channel", 3: "item", 4: "order",
                7: "status", 8: "status", 9: "ifpendingwhy", 10: "notes"}
    for index, row in enumerate(raw[:6]):
        names = [re.sub(r"[^a-z0-9]", "", str(value).lower()) for value in row]
        if len(names) > 10 and all(names[column] == name for column, name in expected.items()) and names.count("status") == 2:
            return index
    raise ValueError("The out-of-stock sheet columns changed")


def _order(value: str) -> str | None:
    clean = re.sub(r"\s+", "", value).lstrip("#")
    return clean.upper() if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*", clean) and any(c.isdigit() for c in clean) else None


def _date(value: str) -> str | None:
    from services.cs_dashboard_service import _parse_any_date
    parsed = _parse_any_date(value)
    if parsed:
        return parsed
    if re.fullmatch(r"\d{5}(?:\.0+)?", value.strip()) and 20000 <= float(value) <= 80000:
        return (date_type(1899, 12, 30) + timedelta(days=int(float(value)))).isoformat()
    return None


def _revision(headers: list, row: list) -> str:
    padded = [str(value) for value in row] + [""] * max(0, len(headers) - len(row))
    return hashlib.sha256(json.dumps([headers, padded], ensure_ascii=False).encode()).hexdigest()


def _records(raw: list, start: str, end: str) -> list[OosRecord]:
    header = _header(raw)
    records = []
    for row_number, row in enumerate(raw[header + 1:], header + 2):
        day = _date(_cell(row, 0))
        if not day or not start <= day <= end or not _order(_cell(row, 4)):
            continue
        records.append(OosRecord(row=row_number, revision=_revision(raw[header], row), date_added=day,
            order_date=_date(_cell(row, 1)), order_number=_cell(row, 4).strip(), channel=_cell(row, 2).strip(),
            item=_cell(row, 3).strip(), status=_cell(row, 7).strip(), refund_status=_cell(row, 8).strip(),
            follow_up=_cell(row, 9), notes=_cell(row, 10)))
    return records


def _totals(records: list[OosRecord]) -> dict:
    groups: dict[tuple, list[OosRecord]] = {}
    for record in records:
        groups.setdefault((record.date_added, record.channel.casefold(), _order(record.order_number)), []).append(record)
    emailed = followed = pending = 0
    for items in groups.values():
        states = [item.status.casefold() for item in items]
        emailed += any("email sent" in state for state in states)
        followed += any(state == "ffup email sent" for state in states)
        pending += any(state not in _RECORDED_ACTIONS for state in states)
    # The same order/SKU entered twice is one missing item, so price it once.
    priced = list({_price_key(record): record.amount for record in records if record.amount is not None}.values())
    status = "No activity" if not groups else "Pending" if pending == len(groups) else "In progress" if pending else "Updated"
    return dict(orders=len(groups), emails_sent=emailed, follow_ups=followed, pending=pending, work_status=status,
                amount=round(sum(priced), 2) if priced else None)


def build_oos_report(raw: list, week_start: date_type, status_options: list[str] | None = None, *,
                     include_records: bool = True, prices: dict[tuple[str, str], float] | None = None) -> OosReport:
    start = week_start - timedelta(days=week_start.weekday())
    end = start + timedelta(days=6)
    records = _records(raw, start.isoformat(), end.isoformat())
    if prices is not None:
        for record in records:
            record.amount = prices.get(_price_key(record))
    by_day: dict[str, list[OosRecord]] = {}
    for record in records:
        by_day.setdefault(record.date_added, []).append(record)
    daily = [OosDay(date=(day := (start + timedelta(days=i)).isoformat()), **_totals(by_day.get(day, []))) for i in range(7)]
    return OosReport(week_start=start.isoformat(), week_end=end.isoformat(), **_totals(records),
        unpriced=sum(record.amount is None for record in records) if prices is not None else 0,
        daily=daily if include_records else [],
        records=sorted(records, key=lambda r: (r.date_added, r.row), reverse=True) if include_records else [],
        status_options=(status_options or []) if include_records else [])


def oos_week_data(raw: list, start: str, end: str) -> dict:
    # CS requests are Monday-to-Sunday. Reuse the exact same projection as the
    # modal so the overview and its editor cannot calculate different totals.
    report = build_oos_report(raw, date_type.fromisoformat(start))
    return {"daily": {day.date: day.orders for day in report.daily if start <= day.date <= end},
            "people": {}, "daily_people": {}, "ok": True, "work_status": report.work_status}


def _config() -> dict:
    from services.cs_dashboard_service import _SHEET_CONFIG
    return _SHEET_CONFIG["sheet_oos"]


def _read(refresh: bool = False) -> list:
    from services import cs_dashboard_service as cs
    cfg = _config()
    if refresh:
        cs._sheet_cache.pop((cfg["spreadsheet_id"], cfg["tab"]), None)
    return cs._read_sheet_rows_cfg(cfg)


def _status_options(raw: list, *, refresh: bool = False) -> list[str]:
    from services.sheets import get_data_validations
    cfg, header = _config(), _header(raw)
    rules = get_data_validations(cfg["spreadsheet_id"], f"'{cfg['tab']}'!A{header + 2}:N{header + 7}", force_refresh=refresh)
    values = rules.get(7, {}).get("values", [])
    return list(dict.fromkeys(values or [_cell(row, 7).strip() for row in raw[header + 1:] if _cell(row, 7).strip()]))


# Dollar value of the out-of-stock item itself: Shopify's charged USD unit price
# for the sheet's SKU on that order, times its quantity. Only TDO Retail orders
# live in the TDO Shopify store; anything unmatched stays unpriced, never zero.
_PRICE_TTL = 6 * 3600
_PRICE_CACHE: dict[str, tuple[float, dict[str, float] | None]] = {}
_PRICE_LOCK = threading.Lock()


def _price_key(record: OosRecord) -> tuple[str, str]:
    return (_order(record.order_number) or "", record.item.strip().casefold())


def _is_tdo_retail(record: OosRecord) -> bool:
    return record.channel.strip().casefold() == "tdo retail" and (_order(record.order_number) or "").isdigit()


def _line_prices(node: dict) -> dict[str, float]:
    from services.customer_master_service import _money_pair
    prices: dict[str, float] = {}
    for edge in ((node.get("lineItems") or {}).get("edges") or []):
        line = (edge or {}).get("node") or {}
        sku = str(line.get("sku") or "").strip().casefold()
        unit = _money_pair(line.get("discountedUnitPriceAfterAllDiscountsSet"))["usd"]
        if sku and unit is not None:
            prices[sku] = round(prices.get(sku, 0.0) + unit * int(line.get("quantity") or 0), 2)
    return prices


def _order_prices(orders: list[str], refresh: bool = False) -> dict[str, dict[str, float] | None]:
    from services.customer_master_service import CURRENCY_BACKFILL_BATCH, _fetch_orders_by_name
    now, result, missing = time.time(), {}, []
    with _PRICE_LOCK:
        for order in orders:
            cached = _PRICE_CACHE.get(order)
            if cached and not refresh and now - cached[0] < _PRICE_TTL:
                result[order] = cached[1]
            else:
                missing.append(order)
    for i in range(0, len(missing), CURRENCY_BACKFILL_BATCH):
        batch = missing[i:i + CURRENCY_BACKFILL_BATCH]
        try:
            found = _fetch_orders_by_name("tdo", ["#" + order for order in batch])
        except Exception:
            continue  # Shopify unavailable: leave unpriced and retry on the next read.
        with _PRICE_LOCK:
            for order in batch:
                node = found.get("#" + order)
                result[order] = _line_prices(node) if node else None
                _PRICE_CACHE[order] = (now, result[order])
    return result


def _item_prices(records: list[OosRecord], refresh: bool = False) -> dict[tuple[str, str], float]:
    retail = [record for record in records if _is_tdo_retail(record)]
    orders = _order_prices(sorted({_order(record.order_number) for record in retail}), refresh)
    prices = {}
    for record in retail:
        order, sku = _price_key(record)
        amount = (orders.get(order) or {}).get(sku)
        if amount is not None:
            prices[(order, sku)] = amount
    return prices


def get_oos_report(week_start: date_type, refresh: bool = False, *, include_records: bool = True) -> OosReport:
    raw = _read(refresh)
    start = week_start - timedelta(days=week_start.weekday())
    prices = _item_prices(_records(raw, start.isoformat(), (start + timedelta(days=6)).isoformat()), refresh)
    return build_oos_report(raw, week_start, _status_options(raw, refresh=refresh) if include_records else [],
                            include_records=include_records, prices=prices)


def _formula_columns(row_number: int) -> set[int]:
    # A RAW note beginning with '=' is text, not a formula. Inspect typed cell
    # metadata only for this uncommon case instead of rejecting literal notes.
    from services import sheets
    cfg = _config()
    metadata = sheets._get_service().spreadsheets().get(
        spreadsheetId=cfg["spreadsheet_id"], ranges=[f"'{cfg['tab']}'!H{row_number}:K{row_number}"],
        includeGridData=True, fields="sheets(data(startColumn,rowData(values(userEnteredValue))))",
    ).execute(num_retries=sheets.NUM_RETRIES)
    for sheet in metadata.get("sheets", []):
        for grid in sheet.get("data", []):
            rows = grid.get("rowData", [])
            if rows:
                start = grid.get("startColumn", 7)
                return {start + offset for offset, cell in enumerate(rows[0].get("values", []))
                        if cell.get("userEnteredValue", {}).get("formulaValue")}
    raise HTTPException(409, "This field could not be verified. Refresh before saving.")


def update_oos_record(row_number: int, data: OosUpdate) -> OosSaved:
    """Recheck the source row and write only H/J/K, never formulas or refund status."""
    from services import sheets, cs_dashboard_service as cs
    cfg = _config()
    if not _WRITE_LOCK.acquire(timeout=5):
        raise HTTPException(409, "Another update is saving. Please retry.")
    try:
        raw = _read(refresh=True)
        header = _header(raw)
        if row_number <= header + 1 or row_number > len(raw):
            raise HTTPException(409, "This row moved or was removed. Refresh the tracker.")
        row = raw[row_number - 1]
        if not _order(_cell(row, 4)) or not _date(_cell(row, 0)) or _revision(raw[header], row) != data.revision:
            raise HTTPException(409, "This order changed in the sheet. Refresh before saving.")
        status = data.status.strip() if data.status is not None else None
        if status is not None and status != _cell(row, 7).strip() and status not in ["", *_status_options(raw, refresh=True)]:
            raise HTTPException(400, "Choose an existing notification status.")
        latest = sheets.read_sheet(cfg["spreadsheet_id"], f"'{cfg['tab']}'!A{row_number}:N{row_number}", value_render_option="FORMULA")
        if not latest:
            raise HTTPException(409, "This order row is no longer available.")
        current = latest[0]
        if (_date(_cell(current, 0)) != _date(_cell(row, 0)) or _order(_cell(current, 4)) != _order(_cell(row, 4))
                or any(_cell(current, col) != _cell(row, col) for col in (2, 3, 7, 8, 9, 10))):
            raise HTTPException(409, "This order changed while saving. Refresh before retrying.")
        updates = []
        formulas = None
        for value, column, letter in ((status, 7, "H"), (data.follow_up, 9, "J"), (data.notes, 10, "K")):
            if value is None or value == _cell(row, column):
                continue
            if _cell(current, column).lstrip().startswith("="):
                if formulas is None:
                    formulas = _formula_columns(row_number)
                if column in formulas:
                    raise HTTPException(409, "This field is formula-controlled and cannot be edited here.")
            updates.append({"range": f"'{cfg['tab']}'!{letter}{row_number}", "values": [[value]]})
        if updates:
            sheets.batch_write_cells(cfg["spreadsheet_id"], updates, value_input_option="RAW", retry_on_error=False)
        return OosSaved(saved=True)
    finally:
        cs._sheet_cache.pop((cfg["spreadsheet_id"], cfg["tab"]), None)
        _WRITE_LOCK.release()
