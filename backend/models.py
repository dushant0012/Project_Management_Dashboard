"""
Pydantic models for request / response validation.
"""
from __future__ import annotations
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator
from typing import Optional
import re


from dashboard_catalog import DASHBOARD_FEATURES, DASHBOARD_SECTIONS
ADMIN_ONLY_DASHBOARD_SECTIONS = frozenset({"hubstaff"})
SECTION_VIEW_FIELDS = {
    "ads": ("can_sub_view_ads_conversions", "can_sub_view_ads_order_tracking"),
    "email": ("can_sub_view_email_klaviyo",),
    "seo": ("can_sub_view_seo_sheet_data",),
    "product_errors": (
        "can_sub_view_product_errors_inventory_update", "can_sub_view_product_errors_audit_inventory",
        "can_sub_view_product_errors_listing", "can_sub_view_product_errors_oos",
        "can_sub_view_product_errors_error_overview", "can_sub_view_product_errors_product_error",
    ),
    "products": ("can_sub_view_products_issues", "can_sub_edit_details", "can_sub_edit_graphs", "can_sub_edit_inventory"),
    "returns": ("can_sub_view_returns_returns_redo", "can_sub_view_returns_manual_returns", "can_sub_edit_details"),
    "customer_service": ("can_sub_view_customer_service_overview",),
    "w_list": ("can_sub_view_w_list_wholesale_oos", "can_sub_edit_details"),
    # The Designer workspace: its two side tabs, and the detail popup. Listed
    # here so granting one of them does not require granting section-wide edit
    # — the same arrangement products, returns and w_list already use.
    "designer": ("can_sub_view_designer_images", "can_sub_view_designer_option1",
                 "can_sub_view_designer_connections", "can_sub_edit_details"),
}


def normalize_email(value: str) -> str:
    value = value.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
        raise ValueError("Enter a valid email address")
    return value


def nonempty_name(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("Name cannot be empty")
    return value


# ── Auth ──────────────────────────────────────────────────────

class UserCreate(BaseModel):
    email: str
    name: str
    password: str = Field(min_length=6)
    role: str = "employee"

    _email = field_validator("email")(normalize_email)
    _name = field_validator("name")(nonempty_name)


class UserLogin(BaseModel):
    email: str
    password: str


class UserOut(BaseModel):
    id: int
    email: str
    name: str
    role: str
    department_id: Optional[int] = None
    department_name: Optional[str] = None


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut
    department_id: Optional[int] = None
    department_name: Optional[str] = None


# ── Admin visibility ──────────────────────────────────────────

class VisibilityRule(BaseModel):
    model_config = ConfigDict(extra="allow")
    user_id: int
    section: str
    can_view: bool = False
    can_edit: bool = False
    can_sub_edit: bool = False
    can_sub_edit_prices: bool = False
    can_sub_edit_push: bool = False
    can_sub_edit_details: bool = False
    can_sub_edit_graphs: bool = False
    can_sub_edit_inventory: bool = False
    can_sub_edit_notes: bool = False
    can_sub_edit_push_view_tags: bool = False
    can_sub_edit_push_edit_tags: bool = False
    can_sub_edit_push_view_google_label: bool = False
    can_sub_edit_push_edit_google_label: bool = False
    can_sub_edit_push_view_status: bool = False
    can_sub_edit_push_edit_status: bool = False
    can_sub_edit_push_view_price: bool = False
    can_sub_edit_push_edit_price: bool = False
    can_sub_edit_push_view_publish_channels: bool = False
    can_sub_edit_push_edit_publish_channels: bool = False
    can_sub_edit_push_view_notes: bool = False
    can_sub_edit_push_edit_notes: bool = False
    can_sub_view_ads_conversions: bool = False
    can_sub_view_ads_order_tracking: bool = False
    can_sub_view_email_klaviyo: bool = False
    can_sub_view_seo_sheet_data: bool = False
    can_sub_view_product_errors_inventory_update: bool = False
    can_sub_view_product_errors_audit_inventory: bool = False
    can_sub_view_product_errors_listing: bool = False
    can_sub_view_product_errors_oos: bool = False
    can_sub_view_product_errors_error_overview: bool = False
    can_sub_view_product_errors_product_error: bool = False
    can_sub_view_products_issues: bool = False
    can_sub_view_returns_returns_redo: bool = False
    can_sub_view_returns_manual_returns: bool = False
    can_sub_view_customer_service_overview: bool = False
    can_sub_view_w_list_wholesale_oos: bool = False
    can_sub_view_designer_images: bool = False
    can_sub_view_designer_option1: bool = False
    can_sub_view_designer_connections: bool = False
    expected_previous: Optional[dict[str, StrictBool]] = None

    @model_validator(mode="after")
    def validate_feature_flags(self):
        for key, value in (self.model_extra or {}).items():
            if not re.fullmatch(r"can_feature_[a-z][a-z0-9_]*", key) or type(value) is not bool:
                raise ValueError("Additional visibility fields must be boolean can_feature_<name> flags")
        return self


VISIBILITY_FIELDS = tuple(name for name in VisibilityRule.model_fields if name not in {"user_id", "section", "expected_previous"})


def normalize_section_permissions(section: str, values: dict, features: list[dict] | None = None, *, feature_view_allowed: bool | None = None) -> dict[str, bool]:
    definitions = DASHBOARD_FEATURES.get(section, []) if features is None else features
    flags = {name: bool(values.get(name, False)) for name in VISIBILITY_FIELDS}
    flags.update({feature["key"]: bool(values.get(feature["key"], False)) for feature in definitions})
    if not flags["can_view"]:
        if not feature_view_allowed:
            return dict.fromkeys(flags, False)
        # A dashboard may already be reachable through another section. This
        # preserves only its View features, never canonical/legacy authority.
        flags.update(dict.fromkeys(VISIBILITY_FIELDS, False))
    if not flags["can_edit"]:
        view_fields = SECTION_VIEW_FIELDS.get(section, ())
        for name in VISIBILITY_FIELDS:
            if name.startswith("can_sub_edit") and name not in view_fields:
                flags[name] = False
        for feature in definitions:
            if feature["access"] == "edit":
                flags[feature["key"]] = False
    if not flags["can_sub_edit_push"]:
        for name in VISIBILITY_FIELDS:
            if name.startswith("can_sub_edit_push_"):
                flags[name] = False
    for name in VISIBILITY_FIELDS:
        if name.startswith("can_sub_edit_push_edit_"):
            view_name = name.replace("can_sub_edit_push_edit_", "can_sub_edit_push_view_")
            if not flags[view_name]:
                flags[name] = False
    # Feature declarations form a validated DAG. Repeatedly clear descendants
    # so order in the catalogue never changes the effective permission result.
    for _ in definitions:
        changed = False
        for feature in definitions:
            if feature.get("parent_key") and not flags.get(feature["parent_key"], False) and flags[feature["key"]]:
                flags[feature["key"]] = False
                changed = True
        if not changed:
            break
    return flags


class VisibilityUpdate(BaseModel):
    rules: list[VisibilityRule]


# ── Products ──────────────────────────────────────────────────

class ProductRow(BaseModel):
    id: Optional[int] = None
    style_number: str
    product_url: Optional[str] = None
    admin_link: Optional[str] = None
    date_created: Optional[str] = None
    vendor: Optional[str] = None
    page_views_90d: Optional[int] = None
    units_sold_90d: Optional[int] = None
    views_per_unit: Optional[str] = None
    conversion_rate: Optional[float] = None
    return_rate_90d: Optional[float] = None
    current_target_tags: Optional[str] = None
    other_tags: Optional[str] = None
    anomalies: Optional[str] = None
    suggested_tag_action: Optional[str] = None
    frank_approval: Optional[str] = None
    listing_notes: Optional[str] = None
    blog_sync_status: Optional[str] = None
    monitoring_status: Optional[str] = None
    last_updated: Optional[str] = None
    cached_at: Optional[str] = None
    # Enriched fields from Shopify sync
    variants: Optional[list[VariantInfo]] = None
    images: Optional[list[ImageInfo]] = None
    shopify_status: Optional[str] = None


class VariantInfo(BaseModel):
    variant_id: str
    sku: Optional[str] = None
    title: Optional[str] = None
    option1: Optional[str] = None  # color
    option2: Optional[str] = None  # size
    option3: Optional[str] = None
    price: Optional[str] = None
    compare_at_price: Optional[str] = None
    """None when Shopify does not track this variant's stock — which is NOT the
    same as 0, and must not be rendered as sold out. See `_variant_is_tracked`
    in routes/products.py."""
    inventory_quantity: Optional[int] = 0


class ImageInfo(BaseModel):
    image_id: str
    src: Optional[str] = None
    alt: Optional[str] = None
    position: int = 1


# ── Notes & Todos ─────────────────────────────────────────────

class NoteUpsert(BaseModel):
    style_number: str
    note: str
    updated_by: Optional[str] = None


class CostUpdate(BaseModel):
    style_number: str
    cost: Optional[float] = None
    updated_by: Optional[str] = None


class TodoCreate(BaseModel):
    style_number: str
    product_url: Optional[str] = None
    text: str
    created_by: Optional[str] = None


# ── Shopify push ──────────────────────────────────────────────

class TagPush(BaseModel):
    style_number: str
    admin_link: str = ""
    action: str  # "add" | "remove"
    tag: str
    store: str = "tdo"  # target store: tdo | wdo | kos | im


class PricePush(BaseModel):
    style_number: str
    admin_link: str = ""
    new_price: str
    compare_at_price: Optional[str] = None
    store: str = "tdo"  # target store: tdo | wdo | kos | im


class CustomGoogleLabelPush(BaseModel):
    style_number: str
    admin_link: str = ""
    label: str
    store: str = "tdo"  # target store: tdo | wdo | kos | im
    key: str = "custom_label_0"


class FairePricePush(BaseModel):
    style_number: str
    new_price: str
    retail_price: Optional[str] = None


class StatusPush(BaseModel):
    style_number: str
    admin_link: str = ""
    status: str  # "active" | "draft" | "archived"
    store: str = "tdo"  # target store: tdo | wdo | kos | im


# ── Sheet update ──────────────────────────────────────────────

class PublishChannelsPush(BaseModel):
    style_number: str
    admin_link: str = ""
    store: str = "tdo"  # target store: tdo | wdo | kos | im
    publication_ids: Optional[list[str]] = None


class SheetApprovalUpdate(BaseModel):
    style_number: str
    approval: str  # "Approved" | "Rejected" | "Pending"
    row_index: int  # 1-based row (header = row 1)


# ── Analytics ─────────────────────────────────────────────────

class AnalyticsPoint(BaseModel):
    date: str
    pageviews: int = 0
    sessions: int = 0
    users: int = 0


class AnalyticsData(BaseModel):
    url: str
    title: Optional[str] = None
    total_views: int = 0
    total_sessions: int = 0
    total_users: int = 0
    daily: list[AnalyticsPoint] = []


# ── SKU analysis ──────────────────────────────────────────────

class SkuAnalysis(BaseModel):
    best_colors: list[dict] = []
    best_sizes: list[dict] = []
    total_units_by_color: list[dict] = []
    total_units_by_size: list[dict] = []


# Fix forward refs
ProductRow.model_rebuild()


# ── Work Orders Module Enhancement Models ─────────────────

# ── Departments ───────────────────────────────────────────
class DepartmentCreate(BaseModel):
    name: str
    description: Optional[str] = None

    _name = field_validator("name")(nonempty_name)


class DepartmentOut(BaseModel):
    id: int
    name: str
    description: Optional[str]
    created_at: str
    member_count: int


# ── Admin User Management ─────────────────────────────────
class AdminUserCreate(BaseModel):
    username: str
    email: str
    password: str = Field(min_length=6)
    role: str = "employee"
    department_id: Optional[int] = None

    _email = field_validator("email")(normalize_email)
    _username = field_validator("username")(nonempty_name)


class AdminUserUpdate(BaseModel):
    username: Optional[str] = None
    email: Optional[str] = None
    role: Optional[str] = None
    department_id: Optional[int] = None
    expected_department_id: Optional[int] = None
    is_active: Optional[bool] = None
    visibility_rules: Optional[list[VisibilityRule]] = None

    @field_validator("username", "email")
    @classmethod
    def validate_identity(cls, value, info):
        if value is None:
            raise ValueError(f"{info.field_name} cannot be null")
        return normalize_email(value) if info.field_name == "email" else nonempty_name(value)

    @field_validator("role", "is_active")
    @classmethod
    def reject_null(cls, value):
        if value is None:
            raise ValueError("Value cannot be null")
        return value


class AdminUserOut(BaseModel):
    id: int
    username: str
    email: str
    role: str
    department_id: Optional[int]
    department_name: Optional[str]
    is_active: bool
    created_at: str


# ── Subtasks ──────────────────────────────────────────────
class SubtaskCreate(BaseModel):
    title: str
    assigned_to: Optional[int] = None
    deadline: Optional[str] = None
    start_date: Optional[str] = None
    priority: Optional[str] = "medium"
    status: Optional[str] = "open"


class SubtaskOut(BaseModel):
    id: int
    work_order_id: int
    title: str
    is_completed: bool
    assigned_to: Optional[int]
    assignee_name: Optional[str]
    deadline: Optional[str]
    start_date: Optional[str] = None
    priority: Optional[str] = "medium"
    status: Optional[str] = "open"
    created_at: str
    completed_at: Optional[str]


# ── Performance Analytics ─────────────────────────────────
class UserPerformanceOut(BaseModel):
    user_id: int
    user_name: str
    employee_email: Optional[str] = None
    department_name: Optional[str]
    tasks_assigned: int
    tasks_completed: int
    tasks_in_progress: int
    tasks_overdue: int
    tasks_overdue_total: int
    avg_completion_days: float
    completion_rate: float
    comments_posted: int
    activity_score: float
    subtasks_created: int


class AIPerformanceReview(BaseModel):
    user_id: int
    user_name: str
    period_days: int
    performance_data: UserPerformanceOut
    ai_review: str
    generated_at: str


# ── Spreadsheet Import ────────────────────────────────────
class ImportResult(BaseModel):
    total_rows: int
    imported: int
    skipped: int
    errors: list[str]


class LocalTagsUpdate(BaseModel):
    style_number: str
    tags: str


class CustomTagRequest(BaseModel):
    tag: str


class CustomerNotesUpdate(BaseModel):
    customer_name: str
    manager_notes: Optional[str] = None
    agent_notes: Optional[str] = None
    communication_preference: Optional[str] = None
    communication_notes: Optional[str] = None


class InternalTagAdd(BaseModel):
    style_number: str
    tag: str


class InternalTagBulk(BaseModel):
    style_numbers: list[str]
    action: str  # "add" or "remove"
    tag: str


class CustomerCustomField(BaseModel):
    """One free-form fact about a customer — a website, a second Instagram, a
    buyer's direct line. The fixed link fields cover the common cases; this
    covers everything nobody anticipated."""

    label: str
    value: str = ""


class CustomerLinksUpdate(BaseModel):
    customer_name: str
    customer_ids: Optional[list[int]] = None
    second_email: Optional[str] = None
    second_phone: Optional[str] = None
    instagram_link: Optional[str] = None
    # One box per platform, rather than everything sharing "other_link". A shop
    # commonly has three or four of these, and a single slot meant the second
    # one had nowhere to go — so they were being read off an enrichment pill
    # instead of being held on the record.
    website_link: Optional[str] = None
    facebook_link: Optional[str] = None
    tiktok_link: Optional[str] = None
    other_link: Optional[str] = None
    other_address: Optional[str] = None
    notes: Optional[str] = None
    # None means "leave whatever is stored alone". The Link tab does not send
    # this field, and its save must not wipe fields added from Customer Info.
    custom_fields: Optional[list[CustomerCustomField]] = None
    # ── Extra Customer Details ────────────────────────────────────────────
    # The sub-section inside Customer Info. Its boxes are seeded from the Faire
    # enrichment sheet and may then be corrected by hand; only the CORRECTIONS
    # live here, keyed by the sheet's own column name (`place_phone`,
    # `facebook_url`, …). A key absent from this map means "no correction —
    # show what the sheet says", which is what keeps a re-sync able to improve
    # a value nobody has touched.
    #
    # Same None contract as `custom_fields`: the Link section does not send it,
    # and its save must not wipe corrections made from Customer Info.
    extra_details: Optional[dict[str, str]] = None
