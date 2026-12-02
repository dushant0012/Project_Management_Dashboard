"""Read vendor inventory candidates from CSV, Excel, or text-based PDF files."""

from __future__ import annotations

import csv
import io
import re
from itertools import chain
from pathlib import Path
from typing import Any, Iterable, Iterator

from config import settings


SKU_HEADERS = {
    "sku", "product code", "item code", "variant sku", "variation sku",
    "variationsku", "product sku", "upc",
}
AVAILABLE_HEADERS = {
    "available", "quantity", "qty", "current qty", "currentqty",
    "inventory", "stock", "on hand", "immediate stock",
}
MAX_ROWS = settings.LISTING_INVENTORY_MAX_ROWS


def _clean(value: Any) -> str:
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", str(value or "").strip())
    return re.sub(r"[\s._/\\-]+", " ", text.casefold())


def _csv_rows(path: Path) -> Iterator[list[Any]]:
    raw = path.read_bytes()
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    text = raw.decode(encoding, errors="replace")
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    yield from csv.reader(io.StringIO(text), dialect=dialect)


def _xlsx_rows(path: Path) -> Iterator[list[Any]]:
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = max(workbook.worksheets, key=lambda item: item.max_row or 0)
        for row in sheet.iter_rows(values_only=True):
            yield list(row)
    finally:
        workbook.close()


def _xls_rows(path: Path) -> Iterator[list[Any]]:
    import xlrd

    workbook = xlrd.open_workbook(path, on_demand=True)
    try:
        sheet = max(workbook.sheets(), key=lambda item: item.nrows)
        for row in range(sheet.nrows):
            yield [sheet.cell_value(row, column) for column in range(sheet.ncols)]
    finally:
        workbook.release_resources()


def _pdf_rows(path: Path) -> Iterator[list[Any]]:
    from pypdf import PdfReader

    extracted = False
    for page in PdfReader(str(path)).pages:
        for line in (page.extract_text() or "").splitlines():
            cells = [cell.strip() for cell in re.split(r"\t|\||\s{2,}", line) if cell.strip()]
            if len(cells) > 1:
                extracted = True
                yield cells
    if not extracted:
        raise ValueError("PDF has no extractable table text; upload a searchable PDF or run OCR first")


def _rows(path: Path) -> Iterable[list[Any]]:
    suffix = path.suffix.casefold()
    if suffix == ".csv":
        return _csv_rows(path)
    if suffix == ".xlsx":
        return _xlsx_rows(path)
    if suffix == ".xls":
        return _xls_rows(path)
    if suffix == ".pdf":
        return _pdf_rows(path)
    raise ValueError("Inventory discovery accepts CSV, XLS, XLSX, and PDF files")


def is_inventory_file(path: Path) -> bool:
    """Recognize compact SKU/quantity feeds without parsing the whole workbook."""
    iterator = iter(_rows(path))
    try:
        for _ in range(40):
            row = next(iterator, None)
            if row is None:
                break
            headers = [_clean(value) for value in row]
            populated = [value for value in headers if value]
            if (
                any(value in SKU_HEADERS for value in headers)
                and any(value in AVAILABLE_HEADERS for value in headers)
                and (len(populated) <= 5 or "immediate stock" in headers)
            ):
                return True
        return False
    finally:
        close = getattr(iterator, "close", None)
        if close:
            close()


def parse_inventory_file(path: Path) -> list[dict[str, Any]]:
    """Return exact vendor SKUs and source values without inferring code structure."""
    iterator = iter(_rows(path))
    preview: list[list[Any]] = []
    for _ in range(40):
        try:
            preview.append(next(iterator))
        except StopIteration:
            break
    header_index = -1
    sku_index = -1
    available_index: int | None = None
    for index, row in enumerate(preview):
        cleaned = [_clean(value) for value in row]
        sku = next((i for i, value in enumerate(cleaned) if value in SKU_HEADERS), -1)
        if sku < 0:
            continue
        header_index, sku_index = index, sku
        available_index = next(
            (i for i, value in enumerate(cleaned) if value in AVAILABLE_HEADERS), None
        )
        break
    if header_index < 0:
        raise ValueError("No SKU, Product Code, Item Code, or UPC header was found")

    headers = [str(value or "").strip() for value in preview[header_index]]
    data_rows = chain(preview[header_index + 1 :], iterator)
    candidates: dict[str, dict[str, Any]] = {}
    for row_number, row in enumerate(data_rows, start=header_index + 2):
        if row_number > MAX_ROWS:
            raise ValueError(f"Inventory source exceeds the {MAX_ROWS:,}-row safety limit")
        sku = str(row[sku_index] if sku_index < len(row) else "").strip()
        if not sku or _clean(sku) in SKU_HEADERS:
            continue
        key = sku.casefold()
        values = {
            headers[index] or f"column_{index + 1}": str(value).strip()
            for index, value in enumerate(row)
            if index < len(headers) and value not in (None, "") and index != sku_index
        }
        available = (
            str(row[available_index]).strip()
            if available_index is not None and available_index < len(row)
            and row[available_index] not in (None, "") else None
        )
        candidate = candidates.setdefault(key, {
            "sku": sku, "available": available, "inventory": {}, "source_rows": [],
        })
        if candidate["available"] in (None, "") and available not in (None, ""):
            candidate["available"] = available
        candidate["inventory"].update(values)
        candidate["source_rows"].append(row_number)
    if not candidates:
        raise ValueError("The inventory source contains no product codes")
    return list(candidates.values())

