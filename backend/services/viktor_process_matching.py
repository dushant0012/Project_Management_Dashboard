"""Conservative correlation for Process Logs that do not expose a request key."""

import re
from dataclasses import dataclass


_LINK = re.compile(r"(?:https?://|www\.|mailto:|tel:)[^\s<>\"`]+", re.IGNORECASE)
_ORDER_ID = re.compile(
    r"(?<!\w)(?:#|order(?:\s+(?:number|no\.?|id))?\s*[:#]?\s*)(\d[\w-]*)",
    re.IGNORECASE,
)
_RUN_ROW = re.compile(r"-(?:row|d)?(\d+)$", re.IGNORECASE)
_UPLOADED_ATTACHMENT = re.compile(
    r"(?:[\w().-]+\.(?:csv|xlsx|png|jpe?g|webp|gif)\s*:\s*)?"
    r"/uploads/viktor-workflow-inputs/\d+/[^\s<>\"`]+"
    r"|[\w().-]+\.(?:csv|xlsx|png|jpe?g|webp|gif)\s*:\s*https?://[^\s<>\"`]+",
    re.IGNORECASE,
)


def _without_attachment_lines(value: str) -> str:
    """The link editor appends attachments on separate lines in the input cell."""
    content = [
        line for line in value.splitlines()
        if not _LINK.fullmatch(line.strip()) and not _UPLOADED_ATTACHMENT.fullmatch(line.strip())
    ]
    return "\n".join(content).strip() or value.strip()


def _normalize_text(value: str) -> str:
    def normalize_words(words: str) -> str:
        words = words.casefold()
        words = re.sub(r"(?<!\w)#(?=\d)", "", words)
        return re.sub(r"(?<=\d)--exc(?![\w-])", "", words)

    # URL paths and query strings are case sensitive; normalize only surrounding text.
    parts: list[str] = []
    start = 0
    for link in _LINK.finditer(value):
        parts.extend((normalize_words(value[start:link.start()]), link.group()))
        start = link.end()
    parts.append(normalize_words(value[start:]))
    return " ".join("".join(parts).split())


def _order_identifiers(value: str) -> frozenset[str]:
    text = _LINK.sub(" ", value).strip().casefold()
    identifiers = [match.group(1) for match in _ORDER_ID.finditer(text)]
    if re.fullmatch(r"#?\d[\w-]*", text):
        identifiers.append(text.lstrip("#"))
    return frozenset(identifier.removesuffix("--exc") for identifier in identifiers)


@dataclass(frozen=True)
class RequestInputMatcher:
    text: str
    order_ids: frozenset[str]
    required_links: frozenset[str]

    @classmethod
    def from_input(cls, value: str) -> "RequestInputMatcher":
        content = _without_attachment_lines(value)
        return cls(_normalize_text(content), _order_identifiers(content), frozenset(_LINK.findall(content)))

    def conflicts_with(self, value: str) -> bool:
        identifiers = _order_identifiers(value)
        return bool(self.order_ids and identifiers and self.order_ids != identifiers)

    def score(self, value: str) -> int:
        """Prefer exact text; accept decorated text only at identifier boundaries."""
        if not self.text or self.conflicts_with(value):
            return 0
        if not self.required_links.issubset(_LINK.findall(value)):
            return 0
        candidate = _normalize_text(_without_attachment_lines(value))
        if candidate == self.text:
            return 2
        if re.search(r"(?<![\w-])" + re.escape(self.text) + r"(?![\w-])", candidate):
            return 1
        return 0

    def matches_process_notes(self, value: str) -> bool:
        # An order number in a timestamp, row count, or URL is not an order reference.
        if self.order_ids and self.order_ids != _order_identifiers(value):
            return False
        return bool(self.score(value))


def matches_dashboard_row(
    run_id: str,
    request_input: str,
    process_logs: str,
    dashboard_row: int,
    sheet_row: int | None = None,
) -> bool:
    if sheet_row is not None and sheet_row == dashboard_row:
        return True
    suffix = _RUN_ROW.search(run_id.strip())
    if suffix:
        return int(suffix.group(1)) == dashboard_row
    marker = re.compile(rf"\brow\s*#?\s*{dashboard_row}(?![\w-]|\.\d)", re.IGNORECASE)
    return bool(marker.search(request_input) or marker.search(process_logs))


def contains_request_id(value: str, request_id: str) -> bool:
    if not value or not request_id:
        return False
    val = str(value).strip().casefold()
    req = str(request_id).strip().casefold()
    if req in val:
        return True
    # If request_id starts with "NTR-", check stripped prefix or core code e.g. "20260922-F6A343B2"
    clean_req = re.sub(r"^(?:NTR-)+", "", req, flags=re.IGNORECASE)
    if clean_req and len(clean_req) >= 6 and clean_req in val:
        return True
    return False

