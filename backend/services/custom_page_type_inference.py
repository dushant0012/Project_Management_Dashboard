"""Conservative semantic type inference for Custom Page columns.

Sheet values arrive as strings, so this module samples populated cells and
returns a display type without coercing or modifying the source data.
"""
from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any, Dict, Iterable, Sequence


SAMPLE_LIMIT = 200
NUMERIC_TYPES = {"integer", "number", "currency", "percentage"}

_URL_RE = re.compile(r"^(?:https?://|www\.)\S+$", re.I)
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
_IMAGE_EXT_RE = re.compile(r"\.(?:avif|gif|jpe?g|png|svg|webp)(?:[?#].*)?$", re.I)
_VIDEO_EXT_RE = re.compile(r"\.(?:m4v|mov|mp4|mpeg|ogv|webm)(?:[?#].*)?$", re.I)
_DATE_SHAPE_RE = re.compile(
    r"^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|"
    r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s.-]+\d{1,2}(?:,)?[\s.-]+\d{4})",
    re.I,
)
_BOOL_VALUES = {"true", "false", "yes", "no", "y", "n", "on", "off"}
_IDENTIFIER_HEADER_RE = re.compile(r"(?:^|[\s_-])(?:id|sku|upc|ean|zip|postal|tracking|order\s*(?:no|number|#)?)(?:$|[\s_-])", re.I)


def _sample(values: Iterable[Any]) -> list[str]:
    result: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if text:
            result.append(text)
            if len(result) >= SAMPLE_LIMIT:
                break
    return result


def _ratio(values: Sequence[str], predicate) -> float:
    return sum(1 for value in values if predicate(value)) / len(values) if values else 0.0


def _number(value: str) -> float | None:
    text = value.strip()
    if not text:
        return None
    negative = text.startswith("(") and text.endswith(")")
    text = re.sub(r"(?:USD|EUR|GBP|INR|CAD|AUD)", "", text, flags=re.I)
    text = re.sub(r"[$€£₹,%\s()]", "", text).replace(",", "")
    if not re.fullmatch(r"[-+]?(?:\d+(?:\.\d+)?|\.\d+)", text):
        return None
    try:
        parsed = float(text)
        return -abs(parsed) if negative else parsed
    except ValueError:
        return None


def _parse_date(value: str) -> datetime | None:
    text = value.strip()
    if not _DATE_SHAPE_RE.match(text):
        return None
    clean = re.sub(r"Z$", "+00:00", text)
    try:
        return datetime.fromisoformat(clean)
    except ValueError:
        pass
    for pattern in ("%m/%d/%Y", "%d/%m/%Y", "%m-%d-%Y", "%d-%m-%Y", "%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(text, pattern)
        except ValueError:
            continue
    return None


def _is_date(value: str) -> bool:
    return _parse_date(value) is not None


def _is_datetime(value: str) -> bool:
    return _is_date(value) and bool(re.search(r"(?:T|\s)\d{1,2}:\d{2}", value))


def _is_json(value: str) -> bool:
    if not value.startswith(("{", "[")):
        return False
    try:
        return isinstance(json.loads(value), (dict, list))
    except (TypeError, ValueError):
        return False


def _is_phone(value: str) -> bool:
    if not re.fullmatch(r"\+?[\d\s().-]+(?:\s*(?:x|ext\.?)\s*\d+)?", value, re.I):
        return False
    digits = re.sub(r"\D", "", value)
    return 7 <= len(digits) <= 15


def infer_column_type(header: str, values: Iterable[Any]) -> Dict[str, Any]:
    sample = _sample(values)
    total = len(sample)
    if not sample:
        return {"type": "text", "confidence": 0.0, "sample_count": 0, "unique_count": 0}

    name = header.strip().lower()
    url_ratio = _ratio(sample, lambda value: bool(_URL_RE.match(value)))
    image_ratio = _ratio(sample, lambda value: bool(_URL_RE.match(value)) and bool(_IMAGE_EXT_RE.search(value)))
    video_ratio = _ratio(sample, lambda value: bool(_URL_RE.match(value)) and bool(_VIDEO_EXT_RE.search(value)))
    image_hint = bool(re.search(r"image|photo|picture|thumbnail|avatar|logo|banner", name))
    video_hint = bool(re.search(r"video|movie|clip|reel", name))

    inferred = "text"
    confidence = 0.0
    if url_ratio >= 0.8:
        if video_ratio >= 0.6 or (video_hint and url_ratio >= 0.6):
            inferred, confidence = "video", max(video_ratio, url_ratio if video_hint else 0.0)
        elif image_ratio >= 0.6 or (image_hint and url_ratio >= 0.6):
            inferred, confidence = "image", max(image_ratio, url_ratio if image_hint else 0.0)
        else:
            inferred, confidence = "url", url_ratio
    else:
        checks = [
            ("boolean", _ratio(sample, lambda value: value.casefold() in _BOOL_VALUES), 0.9),
            ("email", _ratio(sample, lambda value: bool(_EMAIL_RE.match(value))), 0.85),
            ("json", _ratio(sample, _is_json), 0.85),
            ("datetime", _ratio(sample, _is_datetime), 0.8),
            ("date", _ratio(sample, _is_date), 0.8),
        ]
        for candidate, ratio, threshold in checks:
            if ratio >= threshold:
                inferred, confidence = candidate, ratio
                break

        if inferred == "text" and (re.search(r"phone|mobile|telephone|whatsapp", name) or _ratio(sample, lambda value: value.startswith("+")) >= 0.8):
            phone_ratio = _ratio(sample, _is_phone)
            if phone_ratio >= 0.8:
                inferred, confidence = "phone", phone_ratio

        if inferred == "text" and not _IDENTIFIER_HEADER_RE.search(name) and not re.search(r"phone|mobile|telephone", name):
            numeric_ratio = _ratio(sample, lambda value: _number(value) is not None)
            if numeric_ratio >= 0.85:
                currency_ratio = _ratio(sample, lambda value: bool(re.search(r"[$€£₹]|\b(?:USD|EUR|GBP|INR|CAD|AUD)\b", value, re.I)))
                percent_ratio = _ratio(sample, lambda value: "%" in value)
                parsed = [_number(value) for value in sample]
                if currency_ratio >= 0.6 or re.search(r"price|cost|amount|revenue|spend|sales|profit|total|balance", name):
                    inferred, confidence = "currency", max(currency_ratio, numeric_ratio * 0.9)
                elif percent_ratio >= 0.6 or re.search(r"percent|percentage|rate|ratio|margin|conversion|growth", name):
                    inferred, confidence = "percentage", max(percent_ratio, numeric_ratio * 0.9)
                elif all(value is not None and float(value).is_integer() for value in parsed):
                    # Leading-zero values are identifiers even when the header is vague.
                    if not any(re.fullmatch(r"[-+]?0\d+", value.replace(",", "")) for value in sample):
                        inferred, confidence = "integer", numeric_ratio
                else:
                    inferred, confidence = "number", numeric_ratio

    return {
        "type": inferred,
        "confidence": round(confidence, 3),
        "sample_count": total,
        "unique_count": len({value.casefold() for value in sample}),
    }


def infer_column_schema(headers: Sequence[str], rows: Sequence[Dict[str, Any]]) -> list[Dict[str, Any]]:
    return [
        {"name": header, **infer_column_type(header, (row.get(header, "") for row in rows))}
        for header in headers
    ]


def typed_sort_value(column_type: str, value: Any) -> tuple[int, Any]:
    """Return a stable comparable key matching the inferred semantic type."""
    text = str(value or "").strip()
    if not text:
        return (2, "")
    if column_type in NUMERIC_TYPES:
        number = _number(text)
        return (0, number) if number is not None else (1, text.casefold())
    if column_type in {"date", "datetime"}:
        parsed = _parse_date(text)
        return (0, parsed.timestamp()) if parsed is not None else (1, text.casefold())
    if column_type == "boolean":
        return (0, 1 if text.casefold() in {"true", "yes", "y", "on"} else 0)
    return (1, text.casefold())
