"""Inventory, Customer Service and Product Listings health dashboards.

Each page reads one Grok tracker sheet. A read takes a few seconds, so the
computed page is kept for FRESH_SECONDS; after that the last copy is answered
at once and the sheet is re-read in the background. Only one read per sheet
runs at a time, and if the sheet can't be read the last good copy is kept.
"""
from __future__ import annotations

import json
import threading
import time
from typing import Callable, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field as ModelField, ValidationError

from auth import check_section_access, get_current_user, require_section
from config import settings
from database import get_db
from routes import audit_dashboard
from services import item_subtasks
from services.dashboard_features import enforce_dashboard_feature
from services.ops_health import customer_service, images, inventory, listings, oos, order_shipping, returns

router = APIRouter(prefix="/api/ops-health", tags=["Ops Health"])

FRESH_SECONDS = 120  # a page younger than this is answered without reading the sheet
REFRESH_GAP_SECONDS = 15  # Refresh pressed again within this window reuses the read that just finished
# ponytail: one in-process copy per dashboard (the API runs a single worker); move to Redis if it runs several.

DASHBOARDS: dict[str, tuple[str, Callable[[str], dict], Callable[[], str]]] = {
    "inventory": (inventory.TITLE, inventory.load, lambda: settings.INVENTORY_HEALTH_SHEET_ID),
    "customer_service": (customer_service.TITLE, customer_service.load, lambda: settings.CUSTOMER_SERVICE_HEALTH_SHEET_ID),
    "listings": (listings.TITLE, listings.load, lambda: settings.LISTINGS_HEALTH_SHEET_ID),
    "returns": (returns.TITLE, returns.load, lambda: settings.RETURNS_HEALTH_SHEET_ID),
    "oos": (oos.TITLE, oos.load, lambda: settings.OOS_HEALTH_SHEET_ID),
    "images": (images.TITLE, images.load, lambda: settings.IMAGE_HEALTH_SHEET_ID),
    "order_shipping": (order_shipping.TITLE, order_shipping.load, lambda: settings.ORDER_SHIPPING_HEALTH_SHEET_ID),
    **{kind: (f"Order Shipping · {order_shipping.TAB_VIEWS[key][0]}", order_shipping.make_tab_loader(key), lambda: settings.ORDER_SHIPPING_HEALTH_SHEET_ID)
       for key, kind in order_shipping.TAB_PAGE_KINDS.items()},
}
_pages: dict[str, tuple[float, dict]] = {}
_locks = {kind: threading.Lock() for kind in DASHBOARDS}

Level = Literal["RED", "YELLOW", "OK"]
Status = Literal["RED", "YELLOW", "OK", "SNOOZED"]
Tone = Literal["neutral", "good", "warn", "bad", "info", "muted"]


class Field(BaseModel):
    label: str
    value: str
    note: str | None = None
    url: str | None = None


class Table(BaseModel):
    title: str
    columns: list[str]
    rows: list[list[str]]


class Link(BaseModel):
    label: str
    url: str


class Detail(BaseModel):
    title: str
    subtitle: str = ""
    status: Status | None = None
    fields: list[Field] = []
    more: int = 0
    note: str | None = None
    table: Table | None = None
    link: Link | None = None


class Tag(BaseModel):
    text: str
    tone: Tone = "neutral"


class Card(BaseModel):
    id: str
    # The sheet's own ID for the item; its subtasks are saved under it. Empty on a page built before
    # keys existed (a stored copy): those cards show no subtasks until the sheet is read again.
    key: str = ""
    level: Level
    title: str
    tag: str | None = None
    age: str
    what: str = ""
    tags: list[Tag] = []
    detail: Detail
    # Order Shipping's tab pages: every sheet column as text (the Sheet view), and what the Store / Type / Owner dropdowns filter by.
    cells: list[str] = []
    facets: dict[str, str] = {}


class Column(BaseModel):
    key: str
    title: str
    hint: str
    ok: str
    tone: Tone
    cards: list[Card]


class Check(BaseModel):
    id: str
    name: str
    level: Level
    status: Status
    count: float
    flag_at: float
    unit: str = ""
    kind: str = ""
    todo: str
    label: str
    detail: Detail


class Num(BaseModel):
    value: str
    label: str


class Bot(BaseModel):
    ok: bool
    text: str


class FooterItem(BaseModel):
    name: str
    status: str
    tone: Tone = "muted"


class SectionChip(BaseModel):
    text: str
    tone: Tone = "neutral"


class Section(BaseModel):
    """A list beside the health checks (Image Health: top issues, grades, vendors); pages without one send none."""
    title: str
    chips: list[SectionChip]


class InventoryActivityDay(BaseModel):
    files: int
    succeeded: int
    skus_changed: float


class InventoryActivity(BaseModel):
    today: str
    by_day: dict[str, InventoryActivityDay]


class HealthPage(BaseModel):
    kind: str
    title: str
    fetched_at: str
    overall: Level
    headline: str
    summary: str
    checks: list[Check]
    nums: list[Num]
    bots: list[Bot]
    columns: list[Column]
    footer_summary: str
    footer: list[FooterItem]
    sections: list[Section] = []
    sheet_heads: list[str] = []
    sheet_options: dict[str, list[str]] = {}
    warning: str | None = None
    inventory_activity: InventoryActivity | None = None


def _reason(exc: Exception) -> str:
    text = str(getattr(exc, "reason", "") or exc or type(exc).__name__)
    return text if len(text) <= 200 else text[:197] + "…"


def _read(kind: str) -> dict:
    """Read the sheet once; anyone asking meanwhile waits and gets the same page."""
    with _locks[kind]:
        held = _pages.get(kind)
        if held and time.time() - held[0] < REFRESH_GAP_SECONDS:
            return held[1]
        _, load, sheet_id = DASHBOARDS[kind]
        try:
            page = load(sheet_id())
        except Exception as exc:
            if not held:
                raise
            print(f"[OpsHealth] {kind} refresh failed: {exc}")
            return {**held[1], "warning": f"Couldn't refresh ({_reason(exc)}). Showing the last data loaded."}
        _pages[kind] = (time.time(), page)
        return page


def _read_quietly(kind: str) -> None:
    try:
        _read(kind)
    except Exception as exc:  # the next request retries; the page keeps its last copy
        print(f"[OpsHealth] {kind} background refresh failed: {exc}")


def health_page(kind: str, refresh: bool = False) -> dict:
    held = _pages.get(kind)
    if held and not refresh:
        if time.time() - held[0] >= FRESH_SECONDS and not _locks[kind].locked():
            threading.Thread(target=_read_quietly, args=(kind,), daemon=True, name=f"ops-health-{kind}").start()
        return held[1]
    try:
        return _read(kind)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Couldn't read the {DASHBOARDS[kind][0]} sheet: {_reason(exc)}") from exc


@router.get("/inventory", response_model=HealthPage)
def inventory_health(refresh: bool = False, user: dict = Depends(require_section("products"))):
    enforce_dashboard_feature(user, "products", "can_feature_inventory_health")
    return health_page("inventory", refresh)


@router.get("/customer-service", response_model=HealthPage)
def customer_service_health(refresh: bool = False, user: dict = Depends(require_section("customer_service"))):
    return health_page("customer_service", refresh)


@router.get("/listings", response_model=HealthPage)
def listings_health(refresh: bool = False, user: dict = Depends(require_section("product_errors"))):
    return health_page("listings", refresh)


@router.get("/returns", response_model=HealthPage)
def returns_health(refresh: bool = False, user: dict = Depends(require_section("returns"))):
    return health_page("returns", refresh)


@router.get("/oos", response_model=HealthPage)
def oos_health(refresh: bool = False, user: dict = Depends(require_section("customer_service"))):
    return health_page("oos", refresh)


@router.get("/images", response_model=HealthPage)
def image_health(refresh: bool = False, user: dict = Depends(require_section("products"))):
    return health_page("images", refresh)


@router.get("/order-shipping", response_model=HealthPage)
def order_shipping_health(refresh: bool = False, user: dict = Depends(require_section("shipstation_exceptions"))):
    return health_page("order_shipping", refresh)


@router.get("/order-shipping-example-problems", response_model=HealthPage)
def order_shipping_example_problems(refresh: bool = False, user: dict = Depends(require_section("shipstation_exceptions"))):
    """Made-up rows through the same rules (the dashboard's "Preview: problems")."""
    return order_shipping.example("problems")


@router.get("/order-shipping-example-good", response_model=HealthPage)
def order_shipping_example_good(refresh: bool = False, user: dict = Depends(require_section("shipstation_exceptions"))):
    """Made-up rows through the same rules (the dashboard's "Preview: all good")."""
    return order_shipping.example("good")


def _live_tab(kind: str):
    def live(refresh: bool = False, user: dict = Depends(require_section("shipstation_exceptions"))):
        return health_page(kind, refresh)
    return live


def _example_tab(key: str, scenario: str):
    def example(refresh: bool = False, user: dict = Depends(require_section("shipstation_exceptions"))):
        return order_shipping.example_tab(key, scenario)
    return example


def _tab_routes() -> None:
    """One page per tab of the shipping sheet (the page's sub-tabs), each with its own example data."""
    for key, kind in order_shipping.TAB_PAGE_KINDS.items():
        url = "/order-shipping-" + key
        router.add_api_route(url, _live_tab(kind), methods=["GET"], response_model=HealthPage)
        for scenario in ("problems", "good"):
            router.add_api_route(f"{url}-example-{scenario}", _example_tab(key, scenario), methods=["GET"], response_model=HealthPage)


class NewRow(BaseModel):
    values: dict[str, str] = ModelField(default_factory=dict, max_length=60)


class CellEdit(BaseModel):
    row: int = ModelField(ge=2, le=200000)
    header: str = ModelField(min_length=1, max_length=120)
    value: str = ModelField(default="", max_length=5000)
    expected_key: str = ModelField(default="", max_length=200)


def _no_write_access(exc: Exception) -> bool:
    text = str(exc)
    return "403" in text or "PERMISSION_DENIED" in text or "does not have permission" in text.lower()


def _write_problem(exc: Exception) -> str:
    if _no_write_access(exc):
        return ("The sheet is not shared with the dashboard as an Editor, so it can't be changed from here. "
                "Share the Grok Shipping Bot sheet with the dashboard's Google account as Editor.")
    return f"Couldn't write to the sheet: {_reason(exc)}"


def _edit_cell_route(key: str, kind: str):
    def edit(payload: CellEdit, user: dict = Depends(require_section("shipstation_exceptions", need_edit=True))):
        try:
            order_shipping.edit_cell(settings.ORDER_SHIPPING_HEALTH_SHEET_ID, key, payload.row, payload.header, payload.value, payload.expected_key)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=403 if _no_write_access(exc) else 502, detail=_write_problem(exc)) from exc
        _forget_order_shipping()
        return {"ok": True}
    return edit


def _add_row_route(key: str):
    def add(payload: NewRow | None = None, user: dict = Depends(require_section("shipstation_exceptions", need_edit=True))):
        try:
            row = order_shipping.add_row(settings.ORDER_SHIPPING_HEALTH_SHEET_ID, key, user.get("name") or user.get("email") or "Dashboard",
                                         {header: text[:5000] for header, text in (payload.values if payload else {}).items()})
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=403 if _no_write_access(exc) else 502, detail=_write_problem(exc)) from exc
        _forget_order_shipping()
        return {"ok": True, "row": row}
    return add


def _forget_order_shipping() -> None:
    """After a write, the next read of any Order Shipping page comes from the sheet."""
    for kind in ("order_shipping", *order_shipping.TAB_PAGE_KINDS.values()):
        _pages.pop(kind, None)


for _key, _kind in order_shipping.TAB_PAGE_KINDS.items():
    router.add_api_route(f"/order-shipping-{_key}/cell", _edit_cell_route(_key, _kind), methods=["PATCH"])
    router.add_api_route(f"/order-shipping-{_key}/rows", _add_row_route(_key), methods=["POST"], status_code=201)

_tab_routes()


# ---------- dashboard data attached to health items ----------

# URL name -> (page, the section whose view / edit access the subtasks follow), as the pages above.
SUBTASK_PAGES: dict[str, tuple[str, str]] = {
    "inventory": ("inventory", "products"),
    "customer-service": ("customer_service", "customer_service"),
    "listings": ("listings", "product_errors"),
    "returns": ("returns", "returns"),
    "oos": ("oos", "customer_service"),
    "images": ("images", "products"),
    "order-shipping": ("order_shipping", "shipstation_exceptions"),
    **{"order-shipping-" + key: (kind, "shipstation_exceptions") for key, kind in order_shipping.TAB_PAGE_KINDS.items()},
    # Products › Product Sync builds its page in the browser from the Sync sheet; it keys items "issue:<Issue ID>".
    "product-sync": ("product_sync", "products"),
    # Pick Desk keeps its own pick_desk.* permissions; its Health tab shows only the inherited Audit Template checks.
    "pick-desk": ("pick_desk", "pick_desk"),
    # Product Errors > Vendor tracker: the vendors come from the page itself; this tab adds the inherited Audit Template checks.
    "vendor-tracker": ("vendor_tracker", "product_errors"),
    # The other Product Errors tabs (Incoming, Missing, Listing Queue, Vendor Coverage, Listing).
    "incoming-batch": ("incoming_batch", "product_errors"),
    "missing-items": ("missing_items", "product_errors"),
    "listing-queue": ("listing_queue", "product_errors"),
    "vendor-coverage": ("vendor_coverage", "product_errors"),
    "product-listing": ("product_listing", "product_errors"),
    "verified-sources": ("verified_sources", "product_errors"),
    # Ads Department: the Meta Campaigns / Ad sets / Ads tabs.
    "ads-campaigns": ("ads_campaigns", "ads"),
    "ads-adsets": ("ads_adsets", "ads"),
    "ads-ads": ("ads_ads", "ads"),
    "ads-live-conversions": ("ads_live_conversions", "ads"),
    "ads-order-tracking": ("ads_order_tracking", "ads"),
    # ShipStation Exceptions: access follows that page (any of its sections), see _subtask_page.
    "shipstation-exceptions": ("shipstation_exceptions", "shipstation_exceptions"),
    # SEO console (Search Console views).
    "seo-issues": ("seo_issues", "seo"),
    "seo-pages": ("seo_pages", "seo"),
    "seo-sitemaps": ("seo_sitemaps", "seo"),
    "seo-enhancements": ("seo_enhancements", "seo"),
    # Product Errors > Google Listing Health tab.
    "google-listing-health": ("google_listing_health", "product_errors"),
    # Email > Klaviyo overview.
    "klaviyo-overview": ("klaviyo_overview", "email"),
}
# Email › Audit: one Audit Template board per email source, kept on the dashboard only (no bot sheet).
EMAIL_PAGES: dict[str, tuple[str, str]] = {f"email-{s}": (f"email_{s}", "email") for s in audit_dashboard.EMAIL_SOURCES}
# Wholesale › Overview › Template board: one Master Template board per wholesale store, like the email sources.
WHOLESALE_PAGES: dict[str, tuple[str, str]] = {f"wholesale-{s}": (f"wholesale_{s}", "w_list") for s in audit_dashboard.WHOLESALE_STORES}
_HUB_PAGES = {**SUBTASK_PAGES, **EMAIL_PAGES, **WHOLESALE_PAGES}
# Pages with no sheet items of their own: only audit checks and manual items live in these dashboards.
NO_NATIVE_KINDS = {"pick_desk", "vendor_tracker", "incoming_batch", "missing_items", "listing_queue", "vendor_coverage", "product_listing", "verified_sources", "ads_campaigns", "ads_adsets", "ads_ads", "ads_live_conversions", "ads_order_tracking", "shipstation_exceptions", "seo_issues", "seo_pages", "seo_sitemaps", "seo_enhancements", "google_listing_health", "klaviyo_overview"}
DETAIL_PAGES = {"inventory", "listings", "customer-service"}
DETAIL_KINDS = {SUBTASK_PAGES[page][0] for page in DETAIL_PAGES}


class SubtasksIn(BaseModel):
    key: str
    subtasks: list
    previous: list | None = None


def _subtask_page(page: str, user: dict, edit: bool = False) -> str:
    if page not in _HUB_PAGES:
        raise HTTPException(status_code=404, detail="No such health page")
    kind, section = _HUB_PAGES[page]
    if kind == "shipstation_exceptions":
        from routes.warehouse.shipstation_exceptions import SECTIONS as SHIPSTATION_SECTIONS
        if not any(check_section_access(user, name, need_edit=edit) for name in SHIPSTATION_SECTIONS):
            raise HTTPException(status_code=403, detail="Access denied for section: shipstation_exceptions")
        return kind
    if kind == "pick_desk":
        from routes.pick_desk import has_level
        if not has_level(user, "lead" if edit else "picker"):
            raise HTTPException(status_code=403, detail=f"Access denied for section: {section}")
        return kind
    if not check_section_access(user, section, need_edit=edit):
        raise HTTPException(status_code=403, detail=f"Access denied for section: {section}")
    if kind == "inventory":
        enforce_dashboard_feature(user, "products", "can_feature_inventory_health")
    if page in EMAIL_PAGES:
        enforce_dashboard_feature(user, "email", "can_feature_email_overview")
    return kind


def _page_can_edit(page: str, kind: str, user: dict) -> bool:
    if kind == "shipstation_exceptions":
        from routes.warehouse.shipstation_exceptions import SECTIONS as SHIPSTATION_SECTIONS
        return any(check_section_access(user, name, need_edit=True) for name in SHIPSTATION_SECTIONS)
    return check_section_access(user, _HUB_PAGES[page][1], need_edit=True)


def _subtask_page_can_edit(user: dict) -> bool:
    from routes.pick_desk import has_level
    return has_level(user, "lead")


@router.get("/{page}/subtasks")
def health_subtasks(page: str, user: dict = Depends(get_current_user)):
    """Every item's subtasks on one page, by item key, and whether this person may change them."""
    kind = _subtask_page(page, user)
    scope = f"ops_health:{kind}"
    audit_key = audit_dashboard.HUB_AUDIT_KEYS[kind]
    overrides = item_subtasks.read_overrides(scope)
    can_edit = (_subtask_page_can_edit(user) if kind == "pick_desk"
                else _page_can_edit(page, kind, user))
    return {"can_edit": can_edit,
            "items": item_subtasks.read_all(scope), "titles": overrides["title"], "levels": overrides["level"],
            "manual": item_subtasks.read_manual(scope), "hidden_item_keys": list(overrides["hidden"]),
            "audit_template": {
                "statuses": audit_dashboard.STATUS_LABELS,
                "items": audit_dashboard.health_audit_items(audit_key),
                "board_groups": audit_dashboard.board_groups(audit_key),
                "hidden_board_columns": audit_dashboard.hidden_board_columns(audit_key),
            }}


@router.post("/{page}/board-groups", status_code=201)
def create_health_board_group(page: str, payload: audit_dashboard.BoardGroupIn, user: dict = Depends(get_current_user)):
    kind = _subtask_page(page, user, edit=True)
    return audit_dashboard.create_board_group(audit_dashboard.HUB_AUDIT_KEYS[kind], payload, user)


@router.delete("/{page}/board-columns/{column_key}")
def delete_health_board_column(page: str, column_key: str, user: dict = Depends(get_current_user)):
    kind = _subtask_page(page, user, edit=True)
    if not column_key.startswith("audit:"):
        raise HTTPException(404, "Only added columns can be deleted")
    return audit_dashboard.delete_board_column(audit_dashboard.HUB_AUDIT_KEYS[kind], column_key.removeprefix("audit:"), user)


AUDIT_ITEM_PREFIX = "audit:"


def _audit_item_id(key: str) -> int | None:
    if not key.startswith(AUDIT_ITEM_PREFIX):
        return None
    item = key.removeprefix(AUDIT_ITEM_PREFIX)
    if not item.isascii() or not item.isdecimal() or len(item) > 19 or not 0 < int(item) < 2**63:
        raise HTTPException(404, "Check not found")
    return int(item)


def _on_page(kind: str, key: str, *, include_checks: bool = False) -> None:
    """Changes only reach items the page shows: a sheet item on the server's copy, or one the team added.
    Product Sync's page is built in the browser, so its sheet items are only checked for a key."""
    if not key:
        raise HTTPException(status_code=422, detail="key is required")
    if _audit_item_id(key) is not None:
        raise HTTPException(404, "Use the audit item controls for this check")
    if item_subtasks.is_manual(f"ops_health:{kind}", key) or (kind == "product_sync" and not key.startswith("manual:")):
        return
    if kind in audit_dashboard.EMAIL_AUDIT_KEYS:
        # email boards hold checks, manual items and message cards built in the browser; there is no bot sheet
        if key.startswith("msg:"):
            return
    elif kind in audit_dashboard.WHOLESALE_AUDIT_KEYS:
        # store boards hold Master items, added items and customer cards built in the browser; there is no bot sheet
        if key.startswith("cust:"):
            return
    elif kind in NO_NATIVE_KINDS:
        pass  # no sheet items: only manual and audit items live here
    elif kind != "product_sync":
        page = health_page(kind)
        if kind in DETAIL_KINDS and include_checks and key.startswith("check:"):
            if any(check["id"] == key.removeprefix("check:") for check in page["checks"]):
                return
        elif any(card.get("key") == key for column in page["columns"] for card in column["cards"]):
            return
    raise HTTPException(status_code=404, detail="That item is no longer on the page. Refresh to see the latest.")


def _detail_page(page: str, user: dict, *, edit: bool = False) -> str:
    if page not in DETAIL_PAGES:
        raise HTTPException(status_code=404, detail="No such health details page")
    return _subtask_page(page, user, edit)


class HealthItemChange(BaseModel):
    key: str = ModelField(min_length=1, max_length=item_subtasks.MAX_KEY)
    target: Literal["files", "tags", "approvals"]
    op: Literal["add", "update", "delete", "set", "set_all"]
    id: str | None = ModelField(default=None, max_length=40)
    kind: Literal["source", "images", "videos"] | None = None
    status: str | None = ModelField(default=None, max_length=40)
    value: str | dict[str, str | bool] | None = None


@router.get("/{page}/item-details")
def health_item_details(
    page: str,
    key: str = Query(min_length=1, max_length=item_subtasks.MAX_KEY),
    user: dict = Depends(get_current_user),
):
    kind = _detail_page(page, user)
    _on_page(kind, key, include_checks=True)
    return item_subtasks.read_details(f"ops_health:{kind}", key)


@router.patch("/{page}/item-details")
def change_health_item_details(page: str, payload: HealthItemChange, user: dict = Depends(get_current_user)):
    kind = _detail_page(page, user, edit=True)
    _on_page(kind, payload.key, include_checks=True)
    return item_subtasks.apply_detail_change(f"ops_health:{kind}", payload.key, payload.model_dump(exclude={"key"}), user)


class HealthTagCategory(BaseModel):
    name: str = ModelField(max_length=100)
    tags: list[str] = ModelField(max_length=200)


class HealthTagCatalog(BaseModel):
    key: str = ModelField(min_length=1, max_length=item_subtasks.MAX_KEY)
    categories: list[HealthTagCategory] = ModelField(max_length=100)
    selected_tags: list[str] = ModelField(max_length=30)
    revision: str = ModelField(min_length=64, max_length=64)


@router.put("/{page}/item-details/tags")
def save_health_tag_catalog(page: str, payload: HealthTagCatalog, user: dict = Depends(get_current_user)):
    kind = _detail_page(page, user, edit=True)
    _on_page(kind, payload.key, include_checks=True)
    return item_subtasks.save_tag_catalog(
        f"ops_health:{kind}", payload.key, [category.model_dump() for category in payload.categories], payload.selected_tags, payload.revision, user,
    )


class ManualIn(BaseModel):
    column: str
    title: str
    audit_status: Literal["error", "warning", "passed", "open"] | None = None
    audit_group: str | None = None


@router.post("/{page}/items")
def add_health_item(page: str, payload: ManualIn, user: dict = Depends(get_current_user)):
    """+ on a board column: an item the team adds themselves, kept on the dashboard (the bots' sheet is not touched)."""
    kind = _subtask_page(page, user, edit=True)
    audit_key = audit_dashboard.HUB_AUDIT_KEYS[kind]
    if payload.audit_status or payload.audit_group:
        title = payload.title.strip()
        if not title or len(title) > 500:
            raise HTTPException(422, "A check title needs 1-500 characters")
        data = {"check": title, "status": payload.audit_status or "open"}
        if payload.audit_group:
            data["board_group"] = payload.audit_group
        return audit_dashboard.create_check(audit_key, audit_dashboard.ItemIn(data=data), user, health_column=payload.column)
    with get_db(write=True) as conn:
        audit_dashboard.require_available_check_name(conn, audit_key, payload.title, health_column=payload.column)
        return item_subtasks.add_manual(conn, f"ops_health:{kind}", payload.column, payload.title, user)


@router.delete("/{page}/items/{item_id}")
def delete_health_item(page: str, item_id: str, user: dict = Depends(get_current_user)):
    """Remove a saved audit or manual item from this dashboard."""
    kind = _subtask_page(page, user, edit=True)
    if (audit_id := _audit_item_id(item_id)) is not None:
        return audit_dashboard.delete_item(audit_dashboard.HUB_AUDIT_KEYS[kind], audit_id, user)
    item_subtasks.delete_manual(f"ops_health:{kind}", item_id)
    return {"ok": True}


@router.delete("/{page}/native-items")
def delete_health_native_item(
    page: str,
    key: str = Query(min_length=1, max_length=item_subtasks.MAX_KEY),
    user: dict = Depends(get_current_user),
):
    kind = _subtask_page(page, user, edit=True)
    if kind in NO_NATIVE_KINDS:
        exists = False
    elif kind == "product_sync":
        # Product Sync builds its cards in the browser using sheet issue IDs and system check IDs.
        prefix, _, item_id = key.partition(":")
        exists = prefix in {"issue", "check"} and bool(item_id.strip())
    elif kind in audit_dashboard.EMAIL_AUDIT_KEYS:
        exists = key.startswith("msg:") and len(key) > 4  # message cards are built in the browser
    elif kind in audit_dashboard.WHOLESALE_AUDIT_KEYS:
        exists = key.startswith("cust:") and len(key) > 5  # customer cards are built in the browser
    else:
        exists = any((card.get("key") or card["id"]) == key
                     for column in health_page(kind)["columns"] for card in column["cards"])
    if not exists:
        raise HTTPException(404, "That item is no longer on the page. Refresh to see the latest.")
    item_subtasks.hide_board_item(f"ops_health:{kind}", key, user)
    return {"ok": True}


@router.put("/{page}/subtasks")
def save_health_subtasks(page: str, payload: SubtasksIn, user: dict = Depends(get_current_user)):
    """Replace one item's subtasks; the page sends the whole list, as the audit does."""
    kind = _subtask_page(page, user, edit=True)
    if (audit_id := _audit_item_id(payload.key)) is not None:
        if payload.previous is None:
            raise HTTPException(422, "The previous subtasks are required for audit checks")
        try:
            field = audit_dashboard.FieldIn(field="subtasks", value=json.dumps(payload.subtasks, ensure_ascii=False),
                                            previous_value=json.dumps(payload.previous, ensure_ascii=False))
        except ValidationError as exc:
            raise HTTPException(422, "The audit subtask list is too large") from exc
        result = audit_dashboard.update_field(audit_dashboard.HUB_AUDIT_KEYS[kind], audit_id, field, user)
        return {"key": payload.key, "subtasks": json.loads(result["data"]["subtasks"])}
    _on_page(kind, payload.key, include_checks=True)
    return {"key": payload.key, "subtasks": item_subtasks.write(f"ops_health:{kind}", payload.key, payload.subtasks, user)}


class TitleIn(BaseModel):
    key: str
    title: str


@router.put("/{page}/title")
def save_health_title(page: str, payload: TitleIn, user: dict = Depends(get_current_user)):
    """Rename one item on the dashboard (the bots' sheet is not changed); an empty name goes back to the sheet's."""
    kind = _subtask_page(page, user, edit=True)
    if (audit_id := _audit_item_id(payload.key)) is not None:
        title = payload.title.strip()
        if not title or len(title) > 500:
            raise HTTPException(422, "A check title needs 1-500 characters")
        result = audit_dashboard.update_field(audit_dashboard.HUB_AUDIT_KEYS[kind], audit_id,
                                              audit_dashboard.FieldIn(field="check", value=title), user)
        return {"key": payload.key, "title": result["data"]["check"]}
    _on_page(kind, payload.key)
    return {"key": payload.key, "title": item_subtasks.write_override(f"ops_health:{kind}", payload.key, "title", payload.title, user)}


class LevelIn(BaseModel):
    key: str
    level: str


@router.put("/{page}/level")
def save_health_level(page: str, payload: LevelIn, user: dict = Depends(get_current_user)):
    """Set an item's level (RED / YELLOW / OK) on the dashboard, as Task Management's priority; "" goes back to the sheet's."""
    kind = _subtask_page(page, user, edit=True)
    _on_page(kind, payload.key)
    return {"key": payload.key, "level": item_subtasks.write_override(f"ops_health:{kind}", payload.key, "level", payload.level, user)}


@router.patch("/{page}/audit-items/{item_id}")
def update_health_audit_item(page: str, item_id: int, payload: audit_dashboard.FieldIn, user: dict = Depends(get_current_user)):
    kind = _subtask_page(page, user, edit=True)
    if not 0 < item_id < 2**63:
        raise HTTPException(404, "Check not found")
    if payload.field not in {"status", "signals", "priority"}:
        raise HTTPException(422, "This audit field is unavailable here")
    return audit_dashboard.update_field(audit_dashboard.HUB_AUDIT_KEYS[kind], item_id, payload, user)
