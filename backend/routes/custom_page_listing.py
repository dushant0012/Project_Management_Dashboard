"""Normalized Listing workspace and read-only Viktor batch runs."""

from __future__ import annotations

import hashlib
import csv
import io
import json
import re
import uuid
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

import authz
from auth import check_section_access
from config import settings
from database import get_db
from routes.listing import _require_listing_feature
from services.custom_page_connections import _public_http_url
from services.freshdesk_service import download_ticket_attachment, fetch_ticket_attachments
from services.listing_inventory_parser import is_inventory_file, parse_inventory_file
from services.vendor_official_sites import official_vendor_website
from services.viktor.listing_queue.agent import (
    BATCH_WORKFLOW_VERSION,
    TERMINAL_PROVIDER_STATUSES,
    get_result,
    get_run,
    continue_batch_listing_request,
    normalize_batch_result,
    provider_status,
    result_available,
    start_batch_listing_request,
    validate_batch_task,
)
from services.viktor.listing_queue.client import ViktorPublicAPIError
from services.viktor.vendor_coverage.vendor_coverage_intake import _upload_viktor_workspace_file


router = APIRouter(
    prefix="/api/custom-pages/{page_id}/listing",
    tags=["custom_page_listing"],
    dependencies=[Depends(authz.require_permission(authz.TOOLS_USE))],
)

_listing_read = _require_listing_feature("can_feature_pe_listing_overview")
_listing_write = _require_listing_feature("can_feature_pe_listing_sync", need_edit=True)

LISTING_UPLOAD_ROOT = Path(__file__).resolve().parents[1] / "uploads" / "listing"
MAX_LISTING_UPLOAD_BYTES = 25 * 1024 * 1024
LISTING_UPLOAD_TYPES = {
    ".csv": {"text/csv", "application/csv", "application/vnd.ms-excel", "text/plain"},
    ".xls": {"application/vnd.ms-excel"},
    ".xlsx": {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
    ".pdf": {"application/pdf"},
    ".png": {"image/png"},
    ".jpg": {"image/jpeg"},
    ".jpeg": {"image/jpeg"},
    ".webp": {"image/webp"},
}

INCOMING_STATUSES = {
    "received", "collecting_sources", "sources_collected", "extracting",
    "line_sheet_ready", "comparing_shopify", "discovering_inventory", "inventory_discovered",
}
ATTENTION_STATUSES = {
    "needs_attention", "requires_information", "ambiguous_match", "stage_failed",
    "partial", "failed", "timed_out", "cancelled", "verification_failed",
}
READY_STATUSES = {
    "audit_complete", "ready_for_review", "awaiting_approval", "approved", "executing", "verifying",
    "live_verified",
}
ACTIVE_BATCH_STATUS = {
    "collect_sources": "collecting_sources",
    "extract_line_sheet": "extracting",
    "inventory_discovery": "discovering_inventory",
    "shopify_preflight": "comparing_shopify",
    "resolve_missing_information": "needs_attention",
    "prepare_listing_plan": "ready_for_review",
    "execute_listing": "executing",
    "verify_live": "verifying",
}
COMPLETED_BATCH_STATUS = {
    "collect_sources": "sources_collected",
    "extract_line_sheet": "line_sheet_ready",
    "inventory_discovery": "inventory_discovered",
    "shopify_preflight": "audit_complete",
    "resolve_missing_information": "needs_attention",
    "prepare_listing_plan": "awaiting_approval",
    "execute_listing": "verifying",
    "verify_live": "live_verified",
}


class ListingSourceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_type: Literal["freshdesk", "upload", "url", "image", "inventory"]
    name: str = Field(default="", max_length=500)
    url: str | None = Field(default=None, max_length=4000)
    external_id: str | None = Field(default=None, max_length=500)
    content_hash: str | None = Field(default=None, pattern=r"^[a-fA-F0-9]{64}$")
    revision: int = Field(default=1, ge=1)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def usable_reference(self):
        if not any((self.name.strip(), self.url, self.external_id, self.content_hash)):
            raise ValueError("a source name, URL, external id, or content hash is required")
        if self.url:
            self.url = _public_http_url(self.url)
        if len(json.dumps(self.metadata, ensure_ascii=False, default=str)) > 100_000:
            raise ValueError("source metadata is too large")
        return self


class ListingBatchCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    vendor: str = Field(..., min_length=1, max_length=300)
    target_stores: list[str] = Field(..., min_length=1, max_length=5)
    owner: str | None = Field(default=None, max_length=300)
    next_action: str = Field(default="", max_length=2000)
    sources: list[ListingSourceCreate] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def normalize_stores(self):
        stores = [store.strip().lower() for store in self.target_stores]
        if any(not store for store in stores) or len(stores) != len(set(stores)):
            raise ValueError("target stores must be non-empty and unique")
        self.target_stores = stores
        return self


class ListingBatchUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner: str = Field(default="", max_length=300)


class ListingRunCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage: Literal[
        "collect_sources",
        "extract_line_sheet",
        "inventory_discovery",
        "shopify_preflight",
        "resolve_missing_information",
        "prepare_listing_plan",
        "execute_listing",
        "verify_live",
    ]
    style_ids: list[str] | None = Field(default=None, max_length=500)
    retry_run_id: str | None = None
    plan_hash: str | None = Field(default=None, min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")


class InventoryCandidatePromotion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    candidate_ids: list[str] = Field(..., min_length=1, max_length=500)


class ListingStyleEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(..., ge=1)
    brand: str | None = Field(default=None, max_length=300)
    style_number: str | None = Field(default=None, max_length=300)
    title: str | None = Field(default=None, max_length=1000)
    materials: str | None = Field(default=None, max_length=5000)
    description: str | None = Field(default=None, max_length=50_000)
    measurements: str | None = Field(default=None, max_length=10_000)
    unit_cost: str | None = None
    vendor_retail: str | None = None
    approved_price: str | None = None
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    target_store: str | None = Field(default=None, max_length=30)
    variant_id: str | None = Field(default=None, max_length=100)
    color: str | None = Field(default=None, max_length=300)
    size: str | None = Field(default=None, max_length=300)
    image_urls: list[str] | None = Field(default=None, max_length=50)

    @model_validator(mode="after")
    def validate_prices(self):
        for field in ("unit_cost", "vendor_retail", "approved_price"):
            value = getattr(self, field)
            if value is None:
                continue
            try:
                amount = Decimal(value)
            except InvalidOperation as exc:
                raise ValueError(f"{field} must be a decimal string") from exc
            if not amount.is_finite() or amount < 0 or "e" in value.lower():
                raise ValueError(f"{field} must be a non-negative decimal string")
        if self.target_store:
            self.target_store = self.target_store.strip().lower()
        if self.image_urls is not None:
            self.image_urls = list(dict.fromkeys(_public_http_url(url) for url in self.image_urls))
        return self


_REQUIRED_LISTING_FIELDS = {
    "style_number", "title", "materials", "description", "measurements",
    "unit_cost", "vendor_retail", "approved_price", "currency", "color", "size", "images",
}


def _jovani_sku_details(vendor: str | None, sku: str | None) -> dict[str, str]:
    if str(vendor or "").strip().casefold() != "jovani":
        return {}
    match = re.fullmatch(r"(JVN\d+)-(.+)-([^-]+)", str(sku or "").strip(), re.IGNORECASE)
    if not match:
        return {}
    return {"style_number": match.group(1).upper(), "color": match.group(2), "size": match.group(3)}


def _missing_after_style_edit(missing: list[str], supplied: dict[str, Any]) -> list[str]:
    remaining = list(dict.fromkeys(str(field) for field in missing if field))
    for field, value in supplied.items():
        required_field = "images" if field == "image_urls" else field
        if required_field not in _REQUIRED_LISTING_FIELDS:
            continue
        has_value = bool(value) if isinstance(value, list) else value is not None and bool(str(value).strip())
        if has_value:
            remaining = [item for item in remaining if item != required_field]
        elif required_field not in remaining:
            remaining.append(required_field)
    return remaining


class ListingPlanReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]
    style_ids: list[str] | None = Field(default=None, max_length=500)
    reason: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def rejection_reason(self):
        if self.decision == "reject" and not str(self.reason or "").strip():
            raise ValueError("reason is required when rejecting a plan")
        return self


def _json(value: str | None, fallback):
    try:
        parsed = json.loads(value or "")
    except (TypeError, ValueError):
        return fallback
    return parsed


def _page_access(page_id: str, user: dict, *, need_edit: bool = False) -> None:
    if not check_section_access(user, "custom_pages", need_edit=need_edit):
        raise HTTPException(status_code=403, detail="Custom Pages access required")
    with get_db() as conn:
        page = conn.execute(
            "SELECT template_type,data_source_id FROM custom_pages WHERE id=?", (page_id,)
        ).fetchone()
    if not page:
        raise HTTPException(status_code=404, detail="Custom page not found")
    source = str(page["data_source_id"] or page["template_type"] or "").strip().lower()
    if source != "listing":
        raise HTTPException(status_code=400, detail="This endpoint requires the Listing data source")


def _batch_row(row) -> dict:
    item = dict(row)
    item["target_stores"] = _json(item.pop("target_stores_json", "[]"), [])
    item["owner"] = item.get("owner") or "Unassigned"
    for key in (
        "style_count", "variant_count", "source_count", "missing_count", "ready_count",
        "inventory_count", "inventory_opportunities", "inventory_attention",
    ):
        item[key] = int(item.get(key) or 0)
    return item


def _batch_select(where: str = "") -> str:
    return f"""
        SELECT b.*,
          (SELECT COUNT(*) FROM listing_styles s WHERE s.batch_id=b.id) AS style_count,
          (SELECT COUNT(*) FROM listing_variants v JOIN listing_styles s ON s.id=v.style_id
             WHERE s.batch_id=b.id) AS variant_count,
          (SELECT COUNT(*) FROM listing_batch_sources x WHERE x.batch_id=b.id) AS source_count,
          (SELECT COUNT(*) FROM listing_styles s WHERE s.batch_id=b.id
             AND COALESCE(NULLIF(s.missing_fields_json,''),'[]') NOT IN ('[]','{{}}')) AS missing_count
          ,(SELECT COUNT(*) FROM listing_styles s WHERE s.batch_id=b.id
             AND s.status IN ('line_sheet_ready','ready_for_review','awaiting_approval','approved',
                              'executing','verifying','live_verified')) AS ready_count
          ,(SELECT COUNT(*) FROM listing_inventory_candidates c WHERE c.batch_id=b.id) AS inventory_count
          ,(SELECT COUNT(*) FROM listing_inventory_candidates c WHERE c.batch_id=b.id
             AND c.match_status='listing_opportunity') AS inventory_opportunities
          ,(SELECT COUNT(*) FROM listing_inventory_candidates c WHERE c.batch_id=b.id
             AND c.match_status IN ('ambiguous_match','lookup_failed')) AS inventory_attention
        FROM listing_intake_batches b {where}
    """


def _load_batch(page_id: str, batch_id: str):
    with get_db() as conn:
        return conn.execute(
            _batch_select("WHERE b.page_id=? AND b.id=?"), (page_id, batch_id)
        ).fetchone()


def _run_out(row) -> dict:
    item = dict(row)
    item["request"] = _json(item.pop("request_json", "{}"), {})
    item["result"] = _json(item.pop("result_json", None), None)
    item["approved_scope"] = _json(item.pop("approved_scope_json", None), [])
    return item


def _source_references(value: Any) -> set[str]:
    found: set[str] = set()
    if isinstance(value, dict):
        for key, child in value.items():
            if key == "source_id":
                found.add(str(child))
            elif key == "source_ids" and isinstance(child, list):
                found.update(str(item) for item in child)
            found.update(_source_references(child))
    elif isinstance(value, list):
        for child in value:
            found.update(_source_references(child))
    return found


def _style_facts(style: dict[str, Any]) -> dict[str, Any]:
    return {
        key: style.get(key) for key in (
            "id", "vendor", "brand", "style_number", "title", "materials", "description",
            "measurements", "unit_cost", "vendor_retail", "approved_price", "currency",
            "target_store", "missing_fields", "provenance",
        )
    } | {
        "variants": sorted(style.get("variants", []), key=lambda item: item["id"]),
        "images": sorted(style.get("images", []), key=lambda item: item["id"]),
    }


def _stored_extraction(conn, batch_id: str, style_ids: list[str] | None) -> list[dict[str, Any]]:
    params: list[Any] = [batch_id]
    where = "batch_id=?"
    if style_ids is not None:
        if not style_ids:
            return []
        where += f" AND id IN ({','.join('?' for _ in style_ids)})"
        params.extend(style_ids)
    styles = []
    for row in conn.execute(f"SELECT * FROM listing_styles WHERE {where}", params).fetchall():
        item = dict(row)
        style = {
            **item,
            "missing_fields": _json(item["missing_fields_json"], []),
            "provenance": _json(item["provenance_json"], {}),
            "variants": [],
            "images": [],
        }
        for variant in conn.execute(
            "SELECT * FROM listing_variants WHERE style_id=?", (item["id"],)
        ).fetchall():
            value = dict(variant)
            style["variants"].append({
                "id": value["id"], "sku": value["sku"], "color": value["color"],
                "size": value["size"], "provenance": _json(value["provenance_json"], {}),
            })
        for image in conn.execute(
            "SELECT * FROM listing_images WHERE style_id=?", (item["id"],)
        ).fetchall():
            value = dict(image)
            style["images"].append({
                "id": value["id"], "source_id": value["source_id"],
                "variant_id": value["variant_id"], "color": value["color"],
                "url": value["url"], "thumbnail_url": value["thumbnail_url"],
                "sort_order": value["sort_order"],
            })
        styles.append(_style_facts(style))
    return sorted(styles, key=lambda item: item["id"])


def _task_line_sheet(conn, batch_id: str, style_ids: list[str]) -> list[dict[str, Any]]:
    """Serialize the reviewed DB facts in Viktor's stable batch-task shape."""
    line_sheet = []
    for stored in _stored_extraction(conn, batch_id, style_ids):
        style = {**stored, "style_id": stored["id"]}
        style.pop("id")
        style["variants"] = [
            {**variant, "variant_id": variant["id"]} for variant in style["variants"]
        ]
        style["images"] = [
            {**image, "image_id": image["id"]} for image in style["images"]
        ]
        for variant in style["variants"]:
            variant.pop("id")
        for image in style["images"]:
            image.pop("id")
        line_sheet.append(style)
    return line_sheet


def _project_extraction(conn, run: dict[str, Any], normalized: dict[str, Any]) -> bool:
    result = normalized["result_json"]
    task = run["request"]
    batch = conn.execute(
        "SELECT vendor,revision FROM listing_intake_batches WHERE id=?", (run["batch_id"],)
    ).fetchone()
    if not batch:
        raise ValueError("listing batch no longer exists")
    source_ids = {
        str(row[0]) for row in conn.execute(
            "SELECT id FROM listing_batch_sources WHERE batch_id=?", (run["batch_id"],)
        ).fetchall()
    }
    incoming = []
    for raw in result["styles"]:
        provenance = raw["provenance"]
        if not _source_references(provenance).issubset(source_ids):
            raise ValueError("style provenance references a source outside the batch")
        variants = []
        for raw_variant in raw["variants"]:
            if not _source_references(raw_variant["provenance"]).issubset(source_ids):
                raise ValueError("variant provenance references a source outside the batch")
            variants.append({
                "id": raw_variant["variant_id"], "sku": raw_variant["sku"],
                "color": raw_variant["color"], "size": raw_variant["size"],
                "provenance": raw_variant["provenance"],
            })
        images = []
        for raw_image in raw["images"]:
            if raw_image["source_id"] not in source_ids:
                raise ValueError("image references a source outside the batch")
            images.append({
                "id": raw_image["image_id"], "source_id": raw_image["source_id"],
                "variant_id": raw_image["variant_id"], "color": raw_image["color"],
                "url": raw_image["url"], "thumbnail_url": raw_image["thumbnail_url"],
                "sort_order": raw_image["sort_order"],
            })
        incoming.append(_style_facts({
            "id": raw["style_id"], "vendor": batch["vendor"],
            **{key: raw[key] for key in (
                "brand", "style_number", "title", "materials", "description", "measurements",
                "unit_cost", "vendor_retail", "approved_price", "currency", "target_store",
                "missing_fields", "provenance",
            )},
            "variants": variants, "images": images,
        }))
    incoming.sort(key=lambda item: item["id"])
    scoped_ids = [str(value) for value in task.get("style_ids", [])]
    current = _stored_extraction(conn, run["batch_id"], scoped_ids or None)
    if current == incoming:
        return False
    if int(batch["revision"]) != int(run["batch_revision"]):
        raise ValueError("batch revision changed while extraction was running")
    for style in incoming:
        owner = conn.execute(
            "SELECT batch_id FROM listing_styles WHERE id=?", (style["id"],)
        ).fetchone()
        if owner and str(owner["batch_id"]) != str(run["batch_id"]):
            raise ValueError("style_id already belongs to another batch")
        for variant in style["variants"]:
            owner = conn.execute(
                "SELECT style_id FROM listing_variants WHERE id=?", (variant["id"],)
            ).fetchone()
            if owner and str(owner["style_id"]) != style["id"]:
                raise ValueError("variant_id already belongs to another style")
        for image in style["images"]:
            owner = conn.execute(
                "SELECT style_id FROM listing_images WHERE id=?", (image["id"],)
            ).fetchone()
            if owner and str(owner["style_id"]) != style["id"]:
                raise ValueError("image_id already belongs to another style")

    incoming_ids = {style["id"] for style in incoming}
    if not scoped_ids:
        for row in conn.execute(
            "SELECT id FROM listing_styles WHERE batch_id=?", (run["batch_id"],)
        ).fetchall():
            if str(row[0]) not in incoming_ids:
                conn.execute("DELETE FROM listing_styles WHERE id=?", (row[0],))
    for style in incoming:
        previous = _stored_extraction(conn, run["batch_id"], [style["id"]])
        if previous == [style]:
            continue
        status = "needs_attention" if style["missing_fields"] else "line_sheet_ready"
        conn.execute(
            """INSERT INTO listing_styles
               (id,batch_id,vendor,brand,style_number,title,materials,description,measurements,
                unit_cost,vendor_retail,approved_price,currency,target_store,status,
                missing_fields_json,provenance_json)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET vendor=excluded.vendor,brand=excluded.brand,
                style_number=excluded.style_number,title=excluded.title,materials=excluded.materials,
                description=excluded.description,measurements=excluded.measurements,
                unit_cost=excluded.unit_cost,vendor_retail=excluded.vendor_retail,
                approved_price=excluded.approved_price,currency=excluded.currency,
                target_store=excluded.target_store,status=excluded.status,
                missing_fields_json=excluded.missing_fields_json,
                provenance_json=excluded.provenance_json,version=listing_styles.version+1,
                updated_at=CURRENT_TIMESTAMP""",
            (
                style["id"], run["batch_id"], style["vendor"], style["brand"],
                style["style_number"], style["title"], style["materials"], style["description"],
                style["measurements"], style["unit_cost"], style["vendor_retail"],
                style["approved_price"], style["currency"], style["target_store"], status,
                json.dumps(style["missing_fields"], ensure_ascii=False),
                json.dumps(style["provenance"], ensure_ascii=False),
            ),
        )
        variant_ids = {variant["id"] for variant in style["variants"]}
        conn.execute(
            f"DELETE FROM listing_variants WHERE style_id=?{(' AND id NOT IN (' + ','.join('?' for _ in variant_ids) + ')') if variant_ids else ''}",
            (style["id"], *sorted(variant_ids)),
        )
        for variant in style["variants"]:
            conn.execute(
                """INSERT INTO listing_variants (id,style_id,sku,color,size,provenance_json)
                   VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,
                   color=excluded.color,size=excluded.size,provenance_json=excluded.provenance_json,
                   updated_at=CURRENT_TIMESTAMP""",
                (variant["id"], style["id"], variant["sku"], variant["color"], variant["size"],
                 json.dumps(variant["provenance"], ensure_ascii=False)),
            )
        image_ids = {image["id"] for image in style["images"]}
        conn.execute(
            f"DELETE FROM listing_images WHERE style_id=?{(' AND id NOT IN (' + ','.join('?' for _ in image_ids) + ')') if image_ids else ''}",
            (style["id"], *sorted(image_ids)),
        )
        for image in style["images"]:
            conn.execute(
                """INSERT INTO listing_images
                   (id,style_id,variant_id,source_id,color,url,thumbnail_url,sort_order)
                   VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                   variant_id=excluded.variant_id,source_id=excluded.source_id,color=excluded.color,
                   url=excluded.url,thumbnail_url=excluded.thumbnail_url,sort_order=excluded.sort_order""",
                (image["id"], style["id"], image["variant_id"], image["source_id"],
                 image["color"], image["url"], image["thumbnail_url"], image["sort_order"]),
            )
    conn.execute(
        "UPDATE listing_intake_batches SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        (run["batch_id"],),
    )
    return True


@router.get("")
def get_listing_workspace(page_id: str, user: dict = Depends(_listing_read)):
    _page_access(page_id, user)
    with get_db() as conn:
        batches = [
            _batch_row(row) for row in conn.execute(
                _batch_select("WHERE b.page_id=? ORDER BY b.received_at DESC,b.id DESC"),
                (page_id,),
            ).fetchall()
        ]
        totals = conn.execute(
            """SELECT COUNT(*) AS styles,
                SUM(CASE WHEN classification='new_style' THEN 1 ELSE 0 END) AS new_styles,
                SUM(CASE WHEN status IN ('blocked','needs_attention','requires_information','ambiguous_match')
                          OR COALESCE(NULLIF(missing_fields_json,''),'[]') NOT IN ('[]','{}') THEN 1 ELSE 0 END) AS blocked_styles,
                SUM(CASE WHEN status='awaiting_approval' THEN 1 ELSE 0 END) AS awaiting_approval,
                SUM(CASE WHEN status IN ('ready_for_review','live_verified') THEN 1 ELSE 0 END) AS published
               FROM listing_styles WHERE batch_id IN
                 (SELECT id FROM listing_intake_batches WHERE page_id=?)""",
            (page_id,),
        ).fetchone()
        variants = conn.execute(
            """SELECT COUNT(*) FROM listing_variants WHERE style_id IN
                 (SELECT id FROM listing_styles WHERE batch_id IN
                   (SELECT id FROM listing_intake_batches WHERE page_id=?))""",
            (page_id,),
        ).fetchone()[0]
        updated_at = conn.execute(
            "SELECT MAX(updated_at) FROM listing_intake_batches WHERE page_id=?", (page_id,)
        ).fetchone()[0]

    summary = {
        "new_styles": int(totals["new_styles"] or 0),
        "blocked_styles": int(totals["blocked_styles"] or 0),
        "awaiting_approval": int(totals["awaiting_approval"] or 0),
        "published": int(totals["published"] or 0),
        "batches": len(batches),
        "styles": int(totals["styles"] or 0),
        "variants": int(variants or 0),
    }
    return {
        "summary": summary,
        "views": {
            "all": batches,
            "incoming": [batch for batch in batches if batch["status"] in INCOMING_STATUSES],
            "needs_attention": [
                batch for batch in batches
                if batch["status"] in ATTENTION_STATUSES or batch["missing_count"] > 0
            ],
            "ready_published": [
                batch for batch in batches
                if batch["status"] in READY_STATUSES or batch["ready_count"] > 0
            ],
        },
        "updated_at": updated_at,
    }


@router.get("/batches/{batch_id}")
def get_listing_batch(page_id: str, batch_id: str, user: dict = Depends(_listing_read)):
    _page_access(page_id, user)
    row = _load_batch(page_id, batch_id)
    if not row:
        raise HTTPException(status_code=404, detail="Listing batch not found")
    batch = _batch_row(row)
    with get_db() as conn:
        batch["sources"] = [
            {**dict(source), "metadata": _json(source["metadata_json"], {})}
            for source in conn.execute(
                "SELECT * FROM listing_batch_sources WHERE batch_id=? ORDER BY received_at,id",
                (batch_id,),
            ).fetchall()
        ]
        for source in batch["sources"]:
            source.pop("metadata_json", None)
        styles = [dict(style) for style in conn.execute(
            "SELECT * FROM listing_styles WHERE batch_id=? ORDER BY style_number COLLATE NOCASE,id",
            (batch_id,),
        ).fetchall()]
        for style in styles:
            style["missing_fields"] = _json(style.pop("missing_fields_json", "[]"), [])
            style["provenance"] = _json(style.pop("provenance_json", "{}"), {})
            style["proposed_actions"] = _json(style.pop("proposed_actions_json", "[]"), [])
            style["verification_evidence"] = _json(
                style.pop("verification_evidence_json", "[]"), []
            )
            style["variants"] = [
                {**dict(variant), "provenance": _json(variant["provenance_json"], {})}
                for variant in conn.execute(
                    "SELECT * FROM listing_variants WHERE style_id=? ORDER BY color,size,sku,id",
                    (style["id"],),
                ).fetchall()
            ]
            for variant in style["variants"]:
                variant.pop("provenance_json", None)
            style["variant_count"] = len(style["variants"])
            style["images"] = [dict(image) for image in conn.execute(
                "SELECT * FROM listing_images WHERE style_id=? ORDER BY sort_order,id", (style["id"],)
            ).fetchall()]
        batch["styles"] = styles
        candidate_rows = []
        for match_status in (
            "listing_opportunity", "already_listed", "ambiguous_match",
            "lookup_failed", "pending",
        ):
            candidate_rows.extend(conn.execute(
                "SELECT * FROM listing_inventory_candidates "
                "WHERE batch_id=? AND match_status=? ORDER BY sku COLLATE NOCASE,id LIMIT 500",
                (batch_id, match_status),
            ).fetchall())
        batch["inventory_candidates"] = [
            {
                **dict(candidate),
                "inventory": _json(candidate["inventory_json"], {}),
                "source_ids": _json(candidate["source_ids_json"], []),
                "matches": _json(candidate["matches_json"], []),
            }
            for candidate in candidate_rows
        ]
        for candidate in batch["inventory_candidates"]:
            candidate.pop("inventory_json", None)
            candidate.pop("source_ids_json", None)
            candidate.pop("matches_json", None)
        inventory_counts = conn.execute(
            """SELECT COUNT(*) AS total,
                 SUM(CASE WHEN match_status='pending' THEN 1 ELSE 0 END) AS pending,
                 SUM(CASE WHEN match_status='already_listed' THEN 1 ELSE 0 END) AS already_listed,
                 SUM(CASE WHEN match_status='listing_opportunity' THEN 1 ELSE 0 END) AS listing_opportunity,
                 SUM(CASE WHEN match_status='ambiguous_match' THEN 1 ELSE 0 END) AS ambiguous_match,
                 SUM(CASE WHEN match_status='lookup_failed' THEN 1 ELSE 0 END) AS lookup_failed,
                 MAX(verified_at) AS verified_at
               FROM listing_inventory_candidates WHERE batch_id=?""", (batch_id,),
        ).fetchone()
        batch["inventory_summary"] = {
            key: int(inventory_counts[key] or 0) for key in (
                "total", "pending", "already_listed", "listing_opportunity",
                "ambiguous_match", "lookup_failed",
            )
        } | {"verified_at": inventory_counts["verified_at"]}
        batch["inventory_summary"]["processed"] = (
            batch["inventory_summary"]["total"] - batch["inventory_summary"]["pending"]
        )
        batch["inventory_candidates_truncated"] = (
            batch["inventory_summary"]["total"] > len(batch["inventory_candidates"])
        )
        batch["runs"] = [_run_out(run) for run in conn.execute(
            "SELECT * FROM listing_batch_runs WHERE batch_id=? ORDER BY started_at DESC,id DESC", (batch_id,)
        ).fetchall()]
    return {"batch": batch}


def _csv_cell(value: Any) -> Any:
    if value is None:
        return ""
    text = str(value)
    return f"'{text}" if text.startswith(("=", "+", "-", "@")) else text


@router.get("/batches/{batch_id}/line-sheet.csv")
def export_listing_line_sheet(
    page_id: str, batch_id: str, user: dict = Depends(_listing_read),
):
    _page_access(page_id, user)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    headers = [
        "vendor", "brand", "style_number", "title", "sku", "color", "size",
        "unit_cost", "vendor_retail", "approved_price", "currency", "target_store",
        "classification", "status", "materials", "description", "measurements",
        "image_urls", "image_details", "missing_fields", "shopify_product_id",
        "live_url", "verification_evidence", "source_provenance",
    ]
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(headers)
    with get_db() as conn:
        styles = conn.execute(
            "SELECT * FROM listing_styles WHERE batch_id=? ORDER BY style_number COLLATE NOCASE,id",
            (batch_id,),
        ).fetchall()
        for style in styles:
            variants = conn.execute(
                "SELECT sku,color,size FROM listing_variants WHERE style_id=? ORDER BY color,size,sku,id",
                (style["id"],),
            ).fetchall() or [None]
            images = [dict(row) for row in conn.execute(
                "SELECT source_id,variant_id,color,url,thumbnail_url FROM listing_images "
                "WHERE style_id=? ORDER BY sort_order,id", (style["id"],),
            ).fetchall()]
            image_urls = " | ".join(str(image["url"]) for image in images)
            image_details = json.dumps(images, ensure_ascii=False, separators=(",", ":"))
            for variant in variants:
                values = {
                    "vendor": style["vendor"], "brand": style["brand"],
                    "style_number": style["style_number"], "title": style["title"],
                    "sku": variant["sku"] if variant else None,
                    "color": variant["color"] if variant else None,
                    "size": variant["size"] if variant else None,
                    "unit_cost": style["unit_cost"], "vendor_retail": style["vendor_retail"],
                    "approved_price": style["approved_price"], "currency": style["currency"],
                    "target_store": style["target_store"], "classification": style["classification"],
                    "status": style["status"], "materials": style["materials"],
                    "description": style["description"], "measurements": style["measurements"],
                    "image_urls": image_urls, "image_details": image_details,
                    "missing_fields": " | ".join(_json(style["missing_fields_json"], [])),
                    "shopify_product_id": style["shopify_product_id"],
                    "live_url": style["live_url"],
                    "verification_evidence": style["verification_evidence_json"],
                    "source_provenance": style["provenance_json"],
                }
                writer.writerow([_csv_cell(values[column]) for column in headers])
    return Response(
        content="\ufeff" + output.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="listing-line-sheet.csv"'},
    )


@router.get("/batches/{batch_id}/inventory-discovery.csv")
def export_inventory_discovery(
    page_id: str, batch_id: str, user: dict = Depends(_listing_read),
):
    _page_access(page_id, user)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    headers = [
        "vendor_sku", "available", "match_status", "target_stores", "shopify_matches",
        "source_ids", "verified_at", "error", "promoted_style_id",
    ]
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(headers)
    with get_db() as conn:
        batch = _batch_row(conn.execute(_batch_select("WHERE b.id=?"), (batch_id,)).fetchone())
        for row in conn.execute(
            "SELECT * FROM listing_inventory_candidates WHERE batch_id=? ORDER BY sku COLLATE NOCASE,id",
            (batch_id,),
        ).fetchall():
            values = [
                row["sku"], row["available"], row["match_status"],
                " | ".join(batch["target_stores"]), row["matches_json"], row["source_ids_json"],
                row["verified_at"], row["error_message"], row["promoted_style_id"],
            ]
            writer.writerow([_csv_cell(value) for value in values])
    return Response(
        content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="inventory-discovery.csv"'},
    )


@router.post("/batches/{batch_id}/inventory-candidates/promote")
def promote_inventory_candidates(
    page_id: str, batch_id: str, payload: InventoryCandidatePromotion,
    user: dict = Depends(_listing_write),
):
    _page_access(page_id, user, need_edit=True)
    batch_row = _load_batch(page_id, batch_id)
    if not batch_row:
        raise HTTPException(status_code=404, detail="Listing batch not found")
    if len(payload.candidate_ids) != len(set(payload.candidate_ids)):
        raise HTTPException(status_code=400, detail="candidate_ids must be unique")
    batch = _batch_row(batch_row)
    placeholders = ",".join("?" for _ in payload.candidate_ids)
    with get_db(write=True) as conn:
        candidates = conn.execute(
            f"SELECT * FROM listing_inventory_candidates WHERE batch_id=? AND id IN ({placeholders})",
            (batch_id, *payload.candidate_ids),
        ).fetchall()
        if len(candidates) != len(payload.candidate_ids) or any(
            row["match_status"] != "listing_opportunity" or row["promoted_style_id"]
            for row in candidates
        ):
            raise HTTPException(
                status_code=400, detail="Only this batch's listing opportunities can be promoted",
            )
        style_ids = []
        missing = [
            "style_number", "title", "materials", "description", "measurements",
            "unit_cost", "vendor_retail", "approved_price", "currency", "color", "size", "images",
        ]
        for candidate in candidates:
            sku_details = _jovani_sku_details(batch["vendor"], candidate["sku"])
            candidate_missing = [field for field in missing if field not in sku_details]
            style_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"listing-style:{candidate['id']}"))
            variant_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"listing-variant:{candidate['id']}"))
            provenance = {
                "inventory_candidate_id": str(candidate["id"]),
                "source_ids": _json(candidate["source_ids_json"], []),
            }
            conn.execute(
                """INSERT OR IGNORE INTO listing_styles
                   (id,batch_id,vendor,brand,style_number,target_store,classification,status,
                    missing_fields_json,provenance_json)
                   VALUES (?,?,?,?,?,?,'needs_checking','needs_attention',?,?)""",
                (style_id, batch_id, batch["vendor"], batch["vendor"],
                 sku_details.get("style_number"),
                 batch["target_stores"][0] if len(batch["target_stores"]) == 1 else None,
                 json.dumps(candidate_missing), json.dumps(provenance, ensure_ascii=False)),
            )
            conn.execute(
                """INSERT OR IGNORE INTO listing_variants
                   (id,style_id,sku,color,size,provenance_json) VALUES (?,?,?,?,?,?)""",
                (variant_id, style_id, candidate["sku"], sku_details.get("color"),
                 sku_details.get("size"), json.dumps(provenance, ensure_ascii=False)),
            )
            conn.execute(
                "UPDATE listing_inventory_candidates SET promoted_style_id=?,updated_at=CURRENT_TIMESTAMP "
                "WHERE id=? AND batch_id=?",
                (style_id, candidate["id"], batch_id),
            )
            style_ids.append(style_id)
        conn.execute(
            "UPDATE listing_intake_batches SET revision=revision+1,status='needs_attention',"
            "next_action='Resolve missing information for promoted inventory opportunities.',"
            "updated_at=CURRENT_TIMESTAMP WHERE id=?", (batch_id,),
        )
    return {"promoted": len(style_ids), "style_ids": style_ids}


@router.post("/batches", status_code=201)
def create_listing_batch(page_id: str, payload: ListingBatchCreate, user: dict = Depends(_listing_write)):
    _page_access(page_id, user, need_edit=True)
    # The shared Viktor validator remains the single storefront allowlist.
    try:
        validate_batch_task({
            "workflow": "listing_batch", "workflow_version": BATCH_WORKFLOW_VERSION,
            "batch_id": "new", "batch_revision": 1, "stage": "collect_sources",
            "mode": "read_only", "target_stores": payload.target_stores, "style_ids": [],
        })
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    batch_id = str(uuid.uuid4())
    user_id = int(user.get("id") or 0)
    if not user_id:
        raise HTTPException(status_code=401, detail="Authenticated user id is required")
    owner = (payload.owner or user.get("name") or user.get("email") or "").strip()
    with get_db(write=True) as conn:
        conn.execute(
            """INSERT INTO listing_intake_batches
               (id,page_id,vendor,owner,target_stores_json,status,next_action,created_by)
               VALUES (?,?,?,?,?,'received',?,?)""",
            (batch_id, page_id, payload.vendor.strip(), owner,
             json.dumps(payload.target_stores), payload.next_action.strip(), user_id),
        )
        for source in payload.sources:
            conn.execute(
                """INSERT INTO listing_batch_sources
                   (id,batch_id,source_type,name,url,external_id,content_hash,revision,metadata_json)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (str(uuid.uuid4()), batch_id, source.source_type, source.name.strip(), source.url,
                 source.external_id, source.content_hash.lower() if source.content_hash else None,
                 source.revision, json.dumps(source.metadata, ensure_ascii=False, default=str)),
            )
    _sync_remote_listing_sources(page_id, batch_id)
    return {"batch": _batch_row(_load_batch(page_id, batch_id))}


@router.patch("/batches/{batch_id}")
def update_listing_batch(page_id: str, batch_id: str, payload: ListingBatchUpdate, user: dict = Depends(_listing_write)):
    _page_access(page_id, user, need_edit=True)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE listing_intake_batches SET owner=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND page_id=?",
            (payload.owner.strip() or None, batch_id, page_id),
        )
    return {"batch": _batch_row(_load_batch(page_id, batch_id))}


def _upload_signature_allowed(extension: str, head: bytes) -> bool:
    return {
        ".pdf": head.startswith(b"%PDF-"),
        ".png": head.startswith(b"\x89PNG\r\n\x1a\n"),
        ".jpg": head.startswith(b"\xff\xd8\xff"),
        ".jpeg": head.startswith(b"\xff\xd8\xff"),
        ".webp": len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP",
        ".xlsx": head.startswith(b"PK\x03\x04"),
        ".xls": head.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
        ".csv": head.startswith((b"\xff\xfe", b"\xfe\xff")) or b"\x00" not in head,
    }.get(extension, False)


def _stored_listing_source_path(batch_id: str, stored_name: str) -> Path:
    batch_dir = (LISTING_UPLOAD_ROOT / hashlib.sha256(batch_id.encode()).hexdigest()).resolve()
    path = (batch_dir / stored_name).resolve()
    if path.parent != batch_dir:
        raise ValueError("Listing source path is outside its batch")
    return path

def _sync_remote_listing_sources(page_id: str, batch_id: str) -> int:
    """Download Google Sheets or Google Drive files into local batch storage for Viktor and inventory processing."""
    with get_db() as conn:
        sources = [
            dict(row) for row in conn.execute(
                "SELECT id, source_type, name, url, metadata_json FROM listing_batch_sources "
                "WHERE batch_id=? AND url IS NOT NULL",
                (batch_id,),
            ).fetchall()
        ]
    synced = 0
    for source in sources:
        url = str(source.get("url") or "").strip()
        if not url:
            continue
        metadata = _json(source.get("metadata_json"), {})
        if metadata.get("stored_name"):
            continue

        sheet_match = re.search(r"docs\.google\.com/spreadsheets/d/([a-zA-Z0-9-_]+)", url)
        drive_match = re.search(r"drive\.google\.com/(?:file/d/|open\?id=|uc\?(?:[^#]*&)?id=)([-\w]+)", url)

        if sheet_match:
            spreadsheet_id = sheet_match.group(1)
            gid_match = re.search(r"[#?&]gid=(\d+)", url)
            gid = gid_match.group(1) if gid_match else None
            export_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/export?format=csv" + (f"&gid={gid}" if gid else "")
            try:
                import urllib.request
                req = urllib.request.Request(export_url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
                with urllib.request.urlopen(req, timeout=15) as resp:
                    content = resp.read()
                if content and not content.lstrip().startswith(b"<!DOCTYPE") and not content.lstrip().startswith(b"<html"):
                    stored_name = f"{uuid.uuid4().hex}.csv"
                    batch_dir = LISTING_UPLOAD_ROOT / hashlib.sha256(batch_id.encode()).hexdigest()
                    batch_dir.mkdir(parents=True, exist_ok=True)
                    destination = _stored_listing_source_path(batch_id, stored_name)
                    destination.write_bytes(content)
                    is_inv = False
                    try:
                        if is_inventory_file(destination):
                            is_inv = True
                    except Exception:
                        pass
                    digest = hashlib.sha256(content).hexdigest()
                    file_url = f"/api/custom-pages/{page_id}/listing/batches/{batch_id}/sources/{source['id']}/file"
                    metadata.update({
                        "original_filename": f"google_sheet_{spreadsheet_id[:8]}.csv",
                        "stored_name": stored_name,
                        "mime_type": "text/csv",
                        "byte_size": len(content),
                        "google_sheet_url": url,
                        "kind": "google_sheet",
                    })
                    source_type = "inventory" if is_inv else "upload"
                    source_name = source.get("name") or "Google Sheet"
                    with get_db(write=True) as conn:
                        conn.execute(
                            "UPDATE listing_batch_sources SET source_type=?, name=?, url=?, content_hash=?, metadata_json=? "
                            "WHERE id=? AND batch_id=?",
                            (source_type, source_name, file_url, digest, json.dumps(metadata, ensure_ascii=False), source["id"], batch_id),
                        )
                    synced += 1
            except Exception as exc:
                print(f"[Listing] Google Sheet sync failed for {url}: {exc}")
                metadata["sync_error"] = str(exc)
                with get_db(write=True) as conn:
                    conn.execute(
                        "UPDATE listing_batch_sources SET metadata_json=? WHERE id=? AND batch_id=?",
                        (json.dumps(metadata, ensure_ascii=False), source["id"], batch_id),
                    )

        elif drive_match and source.get("source_type") != "image":
            drive_id = drive_match.group(1)
            download_url = f"https://drive.google.com/uc?export=download&id={drive_id}"
            try:
                import urllib.request
                req = urllib.request.Request(download_url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    content = resp.read()
                if content and not content.lstrip().startswith(b"<!DOCTYPE") and not content.lstrip().startswith(b"<html"):
                    ext = ".csv"
                    for candidate_ext, checker in (
                        (".pdf", lambda b: b.startswith(b"%PDF-")),
                        (".xlsx", lambda b: b.startswith(b"PK\x03\x04")),
                        (".xls", lambda b: b.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")),
                        (".csv", lambda b: b"\x00" not in b[:1024]),
                    ):
                        if checker(content):
                            ext = candidate_ext
                            break
                    stored_name = f"{uuid.uuid4().hex}{ext}"
                    batch_dir = LISTING_UPLOAD_ROOT / hashlib.sha256(batch_id.encode()).hexdigest()
                    batch_dir.mkdir(parents=True, exist_ok=True)
                    destination = _stored_listing_source_path(batch_id, stored_name)
                    destination.write_bytes(content)
                    is_inv = False
                    try:
                        if is_inventory_file(destination):
                            is_inv = True
                    except Exception:
                        pass
                    digest = hashlib.sha256(content).hexdigest()
                    file_url = f"/api/custom-pages/{page_id}/listing/batches/{batch_id}/sources/{source['id']}/file"
                    metadata.update({
                        "original_filename": f"drive_file_{drive_id[:8]}{ext}",
                        "stored_name": stored_name,
                        "mime_type": "text/csv" if ext == ".csv" else "application/octet-stream",
                        "byte_size": len(content),
                        "drive_url": url,
                        "kind": "google_drive",
                    })
                    source_type = "inventory" if is_inv else "upload"
                    source_name = source.get("name") or "Google Drive file"
                    with get_db(write=True) as conn:
                        conn.execute(
                            "UPDATE listing_batch_sources SET source_type=?, name=?, url=?, content_hash=?, metadata_json=? "
                            "WHERE id=? AND batch_id=?",
                            (source_type, source_name, file_url, digest, json.dumps(metadata, ensure_ascii=False), source["id"], batch_id),
                        )
                    synced += 1
            except Exception as exc:
                print(f"[Listing] Google Drive file sync failed for {url}: {exc}")
    return synced


def _parse_inventory_sources(batch_id: str, sources: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]]:
    candidates: dict[str, dict[str, Any]] = {}
    warnings: list[str] = []
    with get_db() as conn:
        parsed = {
            str(row["source_id"]): str(row["content_hash"] or "")
            for row in conn.execute(
                "SELECT source_id,content_hash FROM listing_inventory_parsed_sources WHERE batch_id=?",
                (batch_id,),
            ).fetchall()
        }
    for source in sources:
        metadata = _json(source.get("metadata_json"), {})
        stored_name = str(metadata.get("stored_name") or "")
        if not stored_name or Path(stored_name).suffix.casefold() not in {".csv", ".xls", ".xlsx", ".pdf"}:
            continue
        source_id = str(source["source_id"])
        content_hash = str(source.get("content_hash") or "")
        if parsed.get(source_id) == content_hash:
            continue
        try:
            rows = parse_inventory_file(_stored_listing_source_path(batch_id, stored_name))
        except (OSError, ValueError) as exc:
            warnings.append(f"{source.get('name') or stored_name}: {exc}")
            continue
        for row in rows:
            key = str(row["sku"]).casefold()
            item = candidates.setdefault(key, {
                "candidate_id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"listing:{batch_id}:{key}")),
                "sku": row["sku"], "available": row.get("available"),
                "source_ids": [], "source_values": {},
            })
            item["source_ids"].append(source_id)
            item["source_values"][source_id] = {
                "inventory": row.get("inventory") or {},
                "source_rows": row.get("source_rows") or [],
            }
            if item["available"] in (None, "") and row.get("available") not in (None, ""):
                item["available"] = row["available"]
    values = sorted(candidates.values(), key=lambda item: item["sku"].casefold())
    with get_db(write=True) as conn:
        for item in values:
            current = conn.execute(
                "SELECT inventory_json,source_ids_json FROM listing_inventory_candidates "
                "WHERE batch_id=? AND sku=? COLLATE NOCASE", (batch_id, item["sku"]),
            ).fetchone()
            inventory = _json(current["inventory_json"], {}) if current else {}
            inventory.update(item["source_values"])
            source_ids = set(_json(current["source_ids_json"], [])) if current else set()
            source_ids.update(item["source_ids"])
            conn.execute(
                """INSERT INTO listing_inventory_candidates
                   (id,batch_id,sku,available,inventory_json,source_ids_json)
                   VALUES (?,?,?,?,?,?) ON CONFLICT(batch_id,sku COLLATE NOCASE) DO UPDATE SET
                   available=COALESCE(excluded.available,listing_inventory_candidates.available),
                   inventory_json=excluded.inventory_json,source_ids_json=excluded.source_ids_json,
                   updated_at=CURRENT_TIMESTAMP""",
                (item["candidate_id"], batch_id, item["sku"], item["available"],
                 json.dumps(inventory, ensure_ascii=False),
                 json.dumps(sorted(source_ids), ensure_ascii=False)),
            )
        parsed_source_ids = {source_id for item in values for source_id in item["source_ids"]}
        for source in sources:
            if str(source["source_id"]) in parsed_source_ids:
                conn.execute(
                    """INSERT INTO listing_inventory_parsed_sources
                       (batch_id,source_id,content_hash) VALUES (?,?,?)
                       ON CONFLICT(batch_id,source_id) DO UPDATE SET
                       content_hash=excluded.content_hash,parsed_at=CURRENT_TIMESTAMP""",
                    (batch_id, str(source["source_id"]), source.get("content_hash")),
                )
        total = conn.execute(
            "SELECT COUNT(*) FROM listing_inventory_candidates WHERE batch_id=?", (batch_id,)
        ).fetchone()[0]
    if not total:
        detail = "; ".join(warnings) or "No CSV, XLS, XLSX, or PDF inventory file is attached"
        raise ValueError(detail)
    return values, warnings


def _sync_freshdesk_sources(page_id: str, batch_id: str) -> int:
    with get_db() as conn:
        tickets = [dict(row) for row in conn.execute(
            "SELECT external_id FROM listing_batch_sources "
            "WHERE batch_id=? AND source_type='freshdesk' ORDER BY received_at,id",
            (batch_id,),
        ).fetchall() if str(row["external_id"] or "").isdigit()]
    added = 0
    for ticket in tickets:
        ticket_id = str(ticket["external_id"])
        for attachment in fetch_ticket_attachments(int(ticket_id)):
            attachment_id = str(attachment.get("id") or "")
            original = Path(str(attachment.get("name") or "")).name
            extension = Path(original).suffix.lower()
            if not attachment_id.isdigit() or not original or extension not in LISTING_UPLOAD_TYPES:
                continue
            external_id = f"{ticket_id}:attachment:{attachment_id}"
            with get_db() as conn:
                if conn.execute(
                    "SELECT 1 FROM listing_batch_sources WHERE batch_id=? AND external_id=?",
                    (batch_id, external_id),
                ).fetchone():
                    continue
            content = download_ticket_attachment(attachment, MAX_LISTING_UPLOAD_BYTES)
            if not _upload_signature_allowed(extension, content[:4096]):
                raise ValueError(f"Freshdesk attachment {original} does not match its extension")
            source_id = str(uuid.uuid4())
            stored_name = f"{uuid.uuid4().hex}{extension}"
            batch_dir = LISTING_UPLOAD_ROOT / hashlib.sha256(batch_id.encode()).hexdigest()
            batch_dir.mkdir(parents=True, exist_ok=True)
            destination = _stored_listing_source_path(batch_id, stored_name)
            destination.write_bytes(content)
            source_type = "freshdesk"
            if extension in {".csv", ".xls", ".xlsx", ".pdf"}:
                try:
                    if is_inventory_file(destination):
                        source_type = "inventory"
                except (OSError, ValueError):
                    pass
            metadata = {
                "original_filename": original,
                "stored_name": stored_name,
                "mime_type": str(attachment.get("content_type") or "application/octet-stream"),
                "byte_size": len(content),
                "freshdesk_ticket_id": ticket_id,
                "freshdesk_attachment_id": attachment_id,
            }
            source_url = f"/api/custom-pages/{page_id}/listing/batches/{batch_id}/sources/{source_id}/file"
            try:
                with get_db(write=True) as conn:
                    inserted = conn.execute(
                        """INSERT OR IGNORE INTO listing_batch_sources
                           (id,batch_id,source_type,name,url,external_id,content_hash,metadata_json)
                           VALUES (?,?,?,?,?,?,?,?)""",
                        (source_id, batch_id, source_type, original, source_url, external_id,
                         hashlib.sha256(content).hexdigest(), json.dumps(metadata, ensure_ascii=False)),
                    )
                    if inserted.rowcount:
                        conn.execute(
                            "UPDATE listing_intake_batches SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                            (batch_id,),
                        )
                        added += 1
                    else:
                        destination.unlink(missing_ok=True)
            except Exception:
                destination.unlink(missing_ok=True)
                raise
    return added


@router.post("/batches/{batch_id}/sources/upload", status_code=201)
async def upload_listing_source(
    page_id: str, batch_id: str, file: UploadFile = File(...),
    source_type: Literal["upload", "inventory", "image"] | None = None,
    user: dict = Depends(_listing_write),
):
    _page_access(page_id, user, need_edit=True)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    original = str(file.filename or "").strip()
    if not original or original != Path(original).name or "/" in original or "\\" in original:
        raise HTTPException(status_code=400, detail="Upload filename must not contain a path")
    extension = Path(original).suffix.lower()
    mime = str(file.content_type or "").split(";", 1)[0].strip().lower()
    if extension not in LISTING_UPLOAD_TYPES or mime not in LISTING_UPLOAD_TYPES[extension]:
        raise HTTPException(status_code=415, detail="File extension and MIME type are not allowed")

    source_id = str(uuid.uuid4())
    stored_name = f"{uuid.uuid4().hex}{extension}"
    batch_dir = LISTING_UPLOAD_ROOT / hashlib.sha256(batch_id.encode()).hexdigest()
    batch_dir.mkdir(parents=True, exist_ok=True)
    destination = _stored_listing_source_path(batch_id, stored_name)
    digest = hashlib.sha256()
    size = 0
    head = b""
    try:
        with destination.open("xb") as output:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_LISTING_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds the {MAX_LISTING_UPLOAD_BYTES // (1024 * 1024)} MB limit",
                    )
                if len(head) < 4096:
                    head += chunk[: 4096 - len(head)]
                digest.update(chunk)
                output.write(chunk)
        if not size:
            raise HTTPException(status_code=400, detail="Upload is empty")
        if not _upload_signature_allowed(extension, head):
            raise HTTPException(status_code=415, detail="File content does not match its extension")
        detected_type = "image" if mime.startswith("image/") else "upload"
        if source_type == "image" and detected_type != "image":
            raise HTTPException(status_code=400, detail="Image sources must be image files")
        if source_type == "inventory" and detected_type == "image":
            raise HTTPException(status_code=400, detail="Inventory sources must be CSV, Excel, or PDF files")
        source_type = source_type or detected_type
        if source_type == "upload" and extension in {".csv", ".xls", ".xlsx", ".pdf"}:
            try:
                if is_inventory_file(destination):
                    source_type = "inventory"
            except (OSError, ValueError):
                pass
        metadata = {
            "original_filename": original,
            "stored_name": stored_name,
            "mime_type": mime,
            "byte_size": size,
        }
        source_url = (
            f"/api/custom-pages/{page_id}/listing/batches/{batch_id}/sources/{source_id}/file"
        )
        with get_db(write=True) as conn:
            conn.execute(
                """INSERT INTO listing_batch_sources
                   (id,batch_id,source_type,name,url,content_hash,metadata_json)
                   VALUES (?,?,?,?,?,?,?)""",
                (source_id, batch_id, source_type, original, source_url, digest.hexdigest(),
                 json.dumps(metadata, ensure_ascii=False)),
            )
            conn.execute(
                "UPDATE listing_intake_batches SET revision=revision+1,status='received',"
                "updated_at=CURRENT_TIMESTAMP WHERE id=?", (batch_id,),
            )
            conn.execute(
                "UPDATE listing_batch_runs SET approval_status='stale' "
                "WHERE batch_id=? AND approval_status='approved'", (batch_id,),
            )
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    return {"source": {"id": source_id, "source_type": source_type, "name": original,
                       "url": source_url, "content_hash": digest.hexdigest(), "metadata": metadata}}


@router.get("/batches/{batch_id}/sources/{source_id}/file")
def download_listing_source(
    page_id: str, batch_id: str, source_id: str, user: dict = Depends(_listing_read),
):
    _page_access(page_id, user)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    with get_db() as conn:
        source = conn.execute(
            "SELECT name,metadata_json FROM listing_batch_sources WHERE id=? AND batch_id=?",
            (source_id, batch_id),
        ).fetchone()
    if not source:
        raise HTTPException(status_code=404, detail="Listing source not found")
    metadata = _json(source["metadata_json"], {})
    stored_name = str(metadata.get("stored_name") or "")
    if (
        stored_name != Path(stored_name).name
        or Path(stored_name).suffix.lower() not in LISTING_UPLOAD_TYPES
        or len(Path(stored_name).stem) != 32
        or any(char not in "0123456789abcdef" for char in Path(stored_name).stem.lower())
    ):
        raise HTTPException(status_code=404, detail="Listing source file is unavailable")
    try:
        path = _stored_listing_source_path(batch_id, stored_name)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Listing source file is unavailable") from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Listing source file is unavailable")
    return FileResponse(path, filename=str(source["name"]), media_type=metadata.get("mime_type"))


@router.post("/batches/{batch_id}/sources/sync")
def sync_listing_sources(
    page_id: str, batch_id: str, user: dict = Depends(_listing_write),
):
    _page_access(page_id, user, need_edit=True)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    try:
        added = _sync_freshdesk_sources(page_id, batch_id)
        added += _sync_remote_listing_sources(page_id, batch_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Freshdesk attachments could not be collected: {exc}") from exc
    return {"sources_added": added}


@router.patch("/batches/{batch_id}/styles/{style_id}")
def edit_listing_style(
    page_id: str, batch_id: str, style_id: str, payload: ListingStyleEdit,
    user: dict = Depends(_listing_write),
):
    _page_access(page_id, user, need_edit=True)
    batch = _load_batch(page_id, batch_id)
    if not batch:
        raise HTTPException(status_code=404, detail="Listing batch not found")
    fields = payload.model_fields_set - {"version"}
    if not fields:
        raise HTTPException(status_code=400, detail="At least one style field is required")
    if "target_store" in fields and (
        payload.target_store is None or payload.target_store not in _batch_row(batch)["target_stores"]
    ):
        raise HTTPException(status_code=400, detail="target_store must be a store from this batch")
    values = {field: getattr(payload, field) for field in fields}
    related_fields = {"variant_id", "color", "size", "image_urls"}
    style_fields = fields - related_fields
    with get_db(write=True) as conn:
        current = conn.execute(
            "SELECT * FROM listing_styles WHERE id=? AND batch_id=?", (style_id, batch_id)
        ).fetchone()
        if not current:
            raise HTTPException(status_code=404, detail="Listing style not found")
        if int(current["version"]) != payload.version:
            raise HTTPException(status_code=409, detail="Listing style changed; refresh before saving")
        variant = None
        if fields & {"variant_id", "color", "size"}:
            if not payload.variant_id:
                raise HTTPException(status_code=400, detail="variant_id is required for color or size")
            variant = conn.execute(
                "SELECT id FROM listing_variants WHERE id=? AND style_id=?",
                (payload.variant_id, style_id),
            ).fetchone()
            if not variant:
                raise HTTPException(status_code=400, detail="Variant does not belong to this style")
        missing = _json(current["missing_fields_json"], [])
        missing = _missing_after_style_edit(missing, values)
        values["missing_fields_json"] = json.dumps(missing, ensure_ascii=False)
        style_fields.add("missing_fields_json")
        next_status = "needs_attention" if missing else "line_sheet_ready"
        assignments = ",".join(f"{field}=?" for field in sorted(style_fields))
        cursor = conn.execute(
            f"UPDATE listing_styles SET {assignments},version=version+1,status=?,"
            "updated_at=CURRENT_TIMESTAMP WHERE id=? AND batch_id=? AND version=?",
            (*[values[field] for field in sorted(style_fields)], next_status,
             style_id, batch_id, payload.version),
        )
        if cursor.rowcount != 1:
            raise HTTPException(status_code=409, detail="Listing style changed; refresh before saving")
        if variant and fields & {"color", "size"}:
            variant_updates = sorted(fields & {"color", "size"})
            conn.execute(
                f"UPDATE listing_variants SET {','.join(f'{field}=?' for field in variant_updates)},"
                "updated_at=CURRENT_TIMESTAMP WHERE id=? AND style_id=?",
                (*[values[field] for field in variant_updates], payload.variant_id, style_id),
            )
        if "image_urls" in fields:
            image_urls = payload.image_urls or []
            if image_urls:
                placeholders = ",".join("?" for _ in image_urls)
                conn.execute(
                    f"DELETE FROM listing_images WHERE style_id=? AND url NOT IN ({placeholders})",
                    (style_id, *image_urls),
                )
            else:
                conn.execute("DELETE FROM listing_images WHERE style_id=?", (style_id,))
            existing_urls = {
                row["url"] for row in conn.execute(
                    "SELECT url FROM listing_images WHERE style_id=?", (style_id,)
                ).fetchall()
            }
            for sort_order, url in enumerate(image_urls):
                if url not in existing_urls:
                    conn.execute(
                        "INSERT INTO listing_images (id,style_id,url,usage_approved,sort_order) VALUES (?,?,?,1,?)",
                        (str(uuid.uuid4()), style_id, url, sort_order),
                    )
        conn.execute(
            "UPDATE listing_intake_batches SET revision=revision+1,status=?,"
            "updated_at=CURRENT_TIMESTAMP WHERE id=?", (next_status, batch_id),
        )
        conn.execute(
            "UPDATE listing_batch_runs SET approval_status='stale' "
            "WHERE batch_id=? AND approval_status='approved'", (batch_id,),
        )
        saved = conn.execute("SELECT * FROM listing_styles WHERE id=?", (style_id,)).fetchone()
    item = dict(saved)
    item["missing_fields"] = _json(item.pop("missing_fields_json", "[]"), [])
    item["provenance"] = _json(item.pop("provenance_json", "{}"), {})
    item["proposed_actions"] = _json(item.pop("proposed_actions_json", "[]"), [])
    item["verification_evidence"] = _json(item.pop("verification_evidence_json", "[]"), [])
    return {"style": item}


def _action_scope(styles: list[dict[str, Any]]) -> list[dict[str, str]]:
    return sorted(
        [
            {"style_id": str(style["style_id"]), "store": str(action["store"]),
             "action": str(action["action"])}
            for style in styles for action in style.get("proposed_actions", [])
        ],
        key=lambda item: (item["style_id"], item["store"], item["action"]),
    )


def _result_action_keys(result: dict[str, Any], statuses: set[str]) -> set[tuple[str, str, str]]:
    return {
        (str(style.get("style_id")), str(item.get("store")), str(item.get("action")))
        for style in result.get("styles", []) if isinstance(style, dict)
        for item in style.get("stores", []) if isinstance(item, dict)
        and str(item.get("status")) in statuses
    }


def _plan_hash(batch_revision: int, style_versions: dict[str, int], styles: list[dict]) -> str:
    body = {"batch_revision": batch_revision, "style_versions": style_versions, "styles": styles}
    return hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


@router.post("/batches/{batch_id}/plans/{plan_hash}/review")
def review_listing_plan(
    page_id: str, batch_id: str, plan_hash: str, payload: ListingPlanReview,
    user: dict = Depends(_listing_write),
):
    _page_access(page_id, user, need_edit=True)
    with get_db(write=True) as conn:
        run = conn.execute(
            "SELECT * FROM listing_batch_runs WHERE batch_id=? AND stage='prepare_listing_plan' "
            "AND plan_hash=?", (batch_id, plan_hash),
        ).fetchone()
        if not run:
            raise HTTPException(status_code=404, detail="Listing plan not found")
        if conn.execute(
            "SELECT 1 FROM listing_batch_runs WHERE parent_run_id=? AND stage='execute_listing' LIMIT 1",
            (run["id"],),
        ).fetchone():
            raise HTTPException(status_code=409, detail="A plan cannot be reviewed after execution starts")
        result = _json(run["result_json"], {}).get("result_json", {})
        style_versions = result.get("style_versions", {})
        batch = conn.execute(
            "SELECT revision FROM listing_intake_batches WHERE id=?", (batch_id,)
        ).fetchone()
        if not batch or int(batch["revision"]) != int(run["batch_revision"]):
            raise HTTPException(status_code=409, detail="Listing plan is stale; prepare it again")
        rows = conn.execute(
            f"SELECT id,version FROM listing_styles WHERE batch_id=? AND id IN ({','.join('?' for _ in style_versions)})",
            (batch_id, *style_versions),
        ).fetchall() if style_versions else []
        if {str(row["id"]): int(row["version"]) for row in rows} != style_versions:
            raise HTTPException(status_code=409, detail="Listing plan is stale; prepare it again")
        all_scope = _action_scope(result.get("styles", []))
        selected = set(style_versions if payload.style_ids is None else payload.style_ids)
        if not selected or not selected.issubset(style_versions):
            raise HTTPException(status_code=400, detail="style_ids must belong to this plan")
        scope = [item for item in all_scope if item["style_id"] in selected]
        if payload.decision == "approve" and not scope:
            raise HTTPException(status_code=400, detail="Approved plan must contain an action")
        conn.execute(
            "UPDATE listing_batch_runs SET approval_status=?,approved_scope_json=?,reviewed_by=?,"
            "reviewed_at=CURRENT_TIMESTAMP,rejection_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            ("approved" if payload.decision == "approve" else "rejected",
             json.dumps(scope if payload.decision == "approve" else []), int(user["id"]),
             str(payload.reason or "").strip() or None, run["id"]),
        )
        status = "approved" if payload.decision == "approve" else "needs_attention"
        conn.execute(
            f"UPDATE listing_styles SET status=? WHERE batch_id=? AND id IN ({','.join('?' for _ in selected)})",
            (status, batch_id, *selected),
        )
        conn.execute(
            "UPDATE listing_intake_batches SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (status, batch_id),
        )
        saved = conn.execute("SELECT * FROM listing_batch_runs WHERE id=?", (run["id"],)).fetchone()
    return {"plan": _run_out(saved)}


def _run_task(
    batch: dict, stage: str, style_ids: list[str], sources: list[dict], **extra: Any
) -> dict:
    return validate_batch_task({
        "workflow": "listing_batch",
        "workflow_version": BATCH_WORKFLOW_VERSION,
        "batch_id": batch["id"],
        "batch_revision": int(batch["revision"]),
        "stage": stage,
        "mode": "execute" if stage == "execute_listing" else "read_only",
        "vendor": {"name": batch["vendor"]},
        "sources": sources,
        "target_stores": batch["target_stores"],
        "style_ids": style_ids,
        **extra,
    })


def _resolution_retry_scope(run: dict[str, Any], requested: list[str] | None) -> list[str]:
    original = [str(style_id) for style_id in run["request"].get("style_ids", [])]
    if not original or (requested is not None and not set(requested).issubset(original)):
        raise ValueError("Resolution retry exceeds its original style scope")
    return original


def _attach_verified_vendor_website(
    conn, batch_id: str, vendor: str, url: str
) -> bool:
    if conn.execute(
        "SELECT 1 FROM listing_batch_sources WHERE batch_id=? AND LOWER(url)=LOWER(?)",
        (batch_id, url),
    ).fetchone():
        return False
    source_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"listing-vendor-website:{batch_id}:{url.casefold()}"))
    inserted = conn.execute(
        """INSERT OR IGNORE INTO listing_batch_sources
           (id,batch_id,source_type,name,url,external_id,metadata_json)
           VALUES (?,?, 'url', ?,?,?,?)""",
        (
            source_id, batch_id, f"{vendor} official vendor website", url,
            f"verified-vendor-website:{hashlib.sha256(url.casefold().encode()).hexdigest()[:16]}",
            json.dumps({"kind": "verified_vendor_website", "registry": "official_vendor_websites"}),
        ),
    )
    return inserted.rowcount == 1


def _prepare_viktor_sources(
    batch_id: str, stage: str, sources: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    prepared = []
    for source in sources:
        item = dict(source)
        metadata = _json(item.pop("metadata_json", None), {})
        stored_name = str(metadata.get("stored_name") or "")
        workspace_path = str(metadata.get("viktor_workspace_path") or "")
        if stored_name:
            path = _stored_listing_source_path(batch_id, stored_name)
            if not path.is_file():
                raise ValueError(f"Uploaded source {item['source_id']} is unavailable")
            expected_workspace_path = (
                f"/work/vendor-coverage/listing/{hashlib.sha256(batch_id.encode()).hexdigest()}/"
                f"{item['source_id']}/{stored_name}"
            )
            if workspace_path != expected_workspace_path:
                workspace_path = expected_workspace_path
                _upload_viktor_workspace_file(
                    workspace_path, path.read_bytes(),
                    idempotency_key=(
                        f"listing-source-{item['source_id']}-{item.get('content_hash') or 'file'}-{stage}"
                    ),
                )
                metadata["viktor_workspace_path"] = workspace_path
                with get_db(write=True) as conn:
                    conn.execute(
                        "UPDATE listing_batch_sources SET metadata_json=? WHERE id=? AND batch_id=?",
                        (json.dumps(metadata, ensure_ascii=False), item["source_id"], batch_id),
                    )
        if workspace_path:
            item["workspace_path"] = workspace_path
        prepared.append(item)
    return prepared


@router.post("/batches/{batch_id}/runs", status_code=202)
def start_listing_run(
    page_id: str, batch_id: str, payload: ListingRunCreate,
    user: dict = Depends(_listing_write),
):
    _page_access(page_id, user, need_edit=True)
    row = _load_batch(page_id, batch_id)
    if not row:
        raise HTTPException(status_code=404, detail="Listing batch not found")
    if payload.stage == "collect_sources":
        try:
            _sync_freshdesk_sources(page_id, batch_id)
            _sync_remote_listing_sources(page_id, batch_id)
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Freshdesk attachments could not be collected: {exc}",
            ) from exc
        row = _load_batch(page_id, batch_id)
    if payload.stage == "resolve_missing_information":
        vendor = str(row["vendor"])
        vendor_website = official_vendor_website(vendor)
        attached = False
        if vendor_website:
            with get_db(write=True) as conn:
                attached = _attach_verified_vendor_website(
                    conn, batch_id, vendor, vendor_website
                )
                if attached:
                    conn.execute(
                        "UPDATE listing_intake_batches SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                        (batch_id,),
                    )
                    conn.execute(
                        "UPDATE listing_batch_runs SET approval_status='stale' "
                        "WHERE batch_id=? AND approval_status='approved'",
                        (batch_id,),
                    )
        if attached:
            row = _load_batch(page_id, batch_id)
    batch = _batch_row(row)
    if payload.stage == "inventory_discovery":
        with get_db() as conn:
            inventory_sources = [dict(source) for source in conn.execute(
                """SELECT id AS source_id,source_type AS type,name,url,external_id,content_hash,
                          revision,received_at,metadata_json
                   FROM listing_batch_sources WHERE batch_id=? ORDER BY received_at,id""",
                (batch_id,),
            ).fetchall()]
        try:
            _parse_inventory_sources(batch_id, inventory_sources)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"Inventory source is invalid: {exc}") from exc
    with get_db() as conn:
        saved_styles = conn.execute(
            "SELECT id,status,missing_fields_json FROM listing_styles WHERE batch_id=? ORDER BY id",
            (batch_id,),
        ).fetchall()
        saved_style_ids = [str(row["id"]) for row in saved_styles]
        sources = [dict(source) for source in conn.execute(
            """SELECT id AS source_id,source_type AS type,name,url,external_id,content_hash,
                      revision,received_at,metadata_json
               FROM listing_batch_sources WHERE batch_id=? ORDER BY received_at,id""", (batch_id,)
        ).fetchall()]
        parent_run = None
        extra: dict[str, Any] = {}
        retry_style_ids: list[str] | None = None
        if payload.stage == "inventory_discovery":
            candidate_rows = conn.execute(
                """SELECT id,sku,available,source_ids_json,verified_at FROM listing_inventory_candidates
                   WHERE batch_id=? AND match_status IN ('pending','lookup_failed')
                   ORDER BY CASE match_status WHEN 'lookup_failed' THEN 1 ELSE 0 END,sku COLLATE NOCASE
                   LIMIT ?""",
                (batch_id, settings.LISTING_INVENTORY_BATCH_SIZE),
            ).fetchall()
            if candidate_rows:
                extra["inventory_candidates"] = [
                    {
                        "candidate_id": str(item["id"]), "sku": str(item["sku"]),
                        "available": item["available"],
                        "source_ids": _json(item["source_ids_json"], []),
                    }
                    for item in candidate_rows
                ]
                extra["inventory_candidate_count"] = conn.execute(
                    "SELECT COUNT(*) FROM listing_inventory_candidates WHERE batch_id=?", (batch_id,)
                ).fetchone()[0]
                attempt_values = [(str(item["id"]), item["verified_at"]) for item in candidate_rows]
            else:
                raise HTTPException(status_code=409, detail="Inventory discovery has no pending SKUs")
            extra["inventory_attempt"] = hashlib.sha256(
                json.dumps(attempt_values, separators=(",", ":")).encode()
            ).hexdigest()[:16]
        if payload.retry_run_id and payload.stage not in {
            "resolve_missing_information", "execute_listing", "verify_live",
        }:
            raise HTTPException(
                status_code=400,
                detail="retry_run_id is supported only for resolution, execution, or verification",
            )
        if payload.stage == "resolve_missing_information" and payload.retry_run_id:
            retry = conn.execute(
                "SELECT * FROM listing_batch_runs WHERE id=? AND batch_id=? AND stage='resolve_missing_information'",
                (payload.retry_run_id, batch_id),
            ).fetchone()
            if not retry or retry["status"] not in {"partial", "failed", "needs_review"}:
                raise HTTPException(status_code=400, detail="retry_run_id is not retryable")
            try:
                retry_style_ids = _resolution_retry_scope(_run_out(retry), payload.style_ids)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            if retry["viktor_thread_id"]:
                parent_run = retry
        if payload.stage == "execute_listing":
            if payload.retry_run_id:
                retry = conn.execute(
                    "SELECT * FROM listing_batch_runs WHERE id=? AND batch_id=? AND stage='execute_listing'",
                    (payload.retry_run_id, batch_id),
                ).fetchone()
                if not retry or retry["status"] not in {"partial", "failed", "needs_review"}:
                    raise HTTPException(status_code=400, detail="retry_run_id is not retryable")
                retry_out = _run_out(retry)
                failures = retry_out.get("result", {}).get("result_json", {}).get("retryable_failures", [])
                result_json = retry_out.get("result", {}).get("result_json", {})
                retry_keys = {
                    (str(item.get("style_id")), str(item.get("store")), str(item.get("action")))
                    for item in failures if isinstance(item, dict)
                }
                approved = retry_out["request"].get("action_scopes", [])
                extra["action_scopes"] = [
                    item for item in approved
                    if (item["style_id"], item["store"], item["action"]) in retry_keys
                ]
                if not extra["action_scopes"]:
                    raise HTTPException(status_code=400, detail="Retry has no failed approved actions")
                failed_keys = {
                    (item["style_id"], item["store"], item["action"])
                    for item in extra["action_scopes"]
                }
                extra["approved_plan"] = [
                    {**style, "proposed_actions": [
                        action for action in style.get("proposed_actions", [])
                        if (str(style["style_id"]), str(action["store"]), str(action["action"])) in failed_keys
                    ]}
                    for style in retry_out["request"].get("approved_plan", [])
                    if any(key[0] == str(style.get("style_id")) for key in failed_keys)
                ]
                parent_run = retry
                extra.update({
                    key: retry_out["request"][key]
                    for key in ("approved_plan_hash", "approved_by", "approved_at")
                })
            else:
                query = (
                    "SELECT * FROM listing_batch_runs WHERE batch_id=? AND stage='prepare_listing_plan' "
                    "AND approval_status='approved'"
                )
                params: tuple[Any, ...] = (batch_id,)
                if payload.plan_hash:
                    query += " AND plan_hash=?"
                    params += (payload.plan_hash,)
                query += " ORDER BY reviewed_at DESC,id DESC LIMIT 1"
                plan = conn.execute(query, params).fetchone()
                if not plan or int(plan["batch_revision"]) != int(batch["revision"]):
                    raise HTTPException(status_code=409, detail="An approved current plan is required")
                plan_out = _run_out(plan)
                expected_versions = plan_out.get("result", {}).get("result_json", {}).get(
                    "style_versions", {}
                )
                version_rows = conn.execute(
                    f"SELECT id,version FROM listing_styles WHERE batch_id=? AND id IN ({','.join('?' for _ in expected_versions)})",
                    (batch_id, *expected_versions),
                ).fetchall() if expected_versions else []
                if {str(item["id"]): int(item["version"]) for item in version_rows} != expected_versions:
                    raise HTTPException(status_code=409, detail="Approved plan is stale")
                scope = plan_out["approved_scope"]
                selected = set(payload.style_ids or [item["style_id"] for item in scope])
                extra["action_scopes"] = [item for item in scope if item["style_id"] in selected]
                if not extra["action_scopes"]:
                    raise HTTPException(status_code=400, detail="Approved scope is empty")
                scope_keys = {
                    (item["style_id"], item["store"], item["action"])
                    for item in extra["action_scopes"]
                }
                plan_styles = plan_out.get("result", {}).get("result_json", {}).get("styles", [])
                extra["approved_plan"] = [
                    {**style, "proposed_actions": [
                        action for action in style.get("proposed_actions", [])
                        if (str(style["style_id"]), str(action["store"]), str(action["action"])) in scope_keys
                    ]}
                    for style in plan_styles if str(style.get("style_id")) in selected
                ]
                extra.update({
                    "approved_plan_hash": plan["plan_hash"],
                    "approved_by": plan["reviewed_by"],
                    "approved_at": plan["reviewed_at"],
                })
                parent_run = plan
        elif payload.stage == "verify_live":
            if payload.retry_run_id:
                retry = conn.execute(
                    "SELECT * FROM listing_batch_runs WHERE id=? AND batch_id=? AND stage='verify_live'",
                    (payload.retry_run_id, batch_id),
                ).fetchone()
                if not retry or retry["status"] not in {"partial", "failed", "needs_review"}:
                    raise HTTPException(status_code=400, detail="retry_run_id is not retryable")
                retry_out = _run_out(retry)
                retry_keys = {
                    (str(item.get("style_id")), str(item.get("store")), str(item.get("action")))
                    for item in retry_out.get("result", {}).get("result_json", {}).get(
                        "retryable_failures", []
                    ) if isinstance(item, dict)
                }
                extra["action_scopes"] = [
                    item for item in retry_out["request"].get("action_scopes", [])
                    if (item["style_id"], item["store"], item["action"]) in retry_keys
                ]
                if not extra["action_scopes"]:
                    raise HTTPException(status_code=400, detail="Retry has no failed verification actions")
                parent_run = retry
            else:
                executions = conn.execute(
                    "SELECT * FROM listing_batch_runs WHERE batch_id=? AND stage='execute_listing' "
                    "AND status IN ('completed','partial') ORDER BY finished_at,id",
                    (batch_id,),
                ).fetchall()
                if not executions:
                    raise HTTPException(status_code=409, detail="A completed execution is required")
                executed = executions[-1]
                executed_out = _run_out(executed)
                approved_hash = executed_out["request"].get("approved_plan_hash")
                action_status: dict[tuple[str, str, str], str] = {}
                action_items: dict[tuple[str, str, str], dict[str, str]] = {}
                for execution in executions:
                    item = _run_out(execution)
                    if item["request"].get("approved_plan_hash") != approved_hash:
                        continue
                    for scope in item["request"].get("action_scopes", []):
                        key = (scope["style_id"], scope["store"], scope["action"])
                        action_items[key] = scope
                    result = item.get("result", {}).get("result_json", {})
                    for style in result.get("styles", []):
                        for action in style.get("stores", []):
                            key = (str(style.get("style_id")), str(action.get("store")), str(action.get("action")))
                            action_status[key] = str(action.get("status"))
                extra["action_scopes"] = [
                    action_items[key] for key in sorted(action_items) if action_status.get(key) == "completed"
                ]
                if not extra["action_scopes"]:
                    raise HTTPException(status_code=400, detail="Execution has no successful actions to verify")
                parent_run = executed
    if payload.stage in {"execute_listing", "verify_live"}:
        if payload.style_ids is not None:
            requested = set(payload.style_ids)
            extra["action_scopes"] = [
                item for item in extra["action_scopes"] if item["style_id"] in requested
            ]
            if "approved_plan" in extra:
                extra["approved_plan"] = [
                    style for style in extra["approved_plan"]
                    if str(style.get("style_id")) in requested
                ]
        scoped_style_ids = {item["style_id"] for item in extra["action_scopes"]}
        if payload.style_ids is not None and set(payload.style_ids) != scoped_style_ids:
            raise HTTPException(status_code=400, detail="style_ids exceed the approved action scope")
        style_ids = sorted(scoped_style_ids)
    elif payload.stage == "resolve_missing_information":
        incomplete_ids = {
            str(row["id"]) for row in saved_styles
            if row["status"] in {"needs_attention", "requires_information", "ambiguous_match"}
            or bool(_json(row["missing_fields_json"], []))
        }
        style_ids = (
            payload.style_ids
            if payload.style_ids is not None
            else retry_style_ids or sorted(incomplete_ids)
        )
        if not style_ids or any(style_id not in incomplete_ids for style_id in style_ids):
            raise HTTPException(
                status_code=400,
                detail="resolve_missing_information requires incomplete styles from this batch",
            )
    elif payload.style_ids is not None:
        style_ids = payload.style_ids
    elif payload.stage in {"shopify_preflight", "prepare_listing_plan"}:
        eligible = {"line_sheet_ready"} if payload.stage == "shopify_preflight" else {
            "line_sheet_ready", "ready_for_review"
        }
        style_ids = [str(row["id"]) for row in saved_styles if row["status"] in eligible]
    else:
        style_ids = saved_style_ids
    if len(style_ids) != len(set(style_ids)) or any(style_id not in saved_style_ids for style_id in style_ids):
        raise HTTPException(status_code=400, detail="style_ids must be unique styles from this batch")
    if style_ids:
        with get_db() as conn:
            extra["line_sheet"] = _task_line_sheet(conn, batch_id, style_ids)
    if payload.stage in {"collect_sources", "extract_line_sheet", "resolve_missing_information"}:
        try:
            sources = _prepare_viktor_sources(batch_id, payload.stage, sources)
        except (OSError, ValueError, ViktorPublicAPIError) as exc:
            raise HTTPException(
                status_code=502, detail=f"Uploaded source could not be sent to Viktor: {exc}"
            ) from exc
    else:
        sources = [{key: value for key, value in source.items() if key != "metadata_json"} for source in sources]
    try:
        task = _run_task(batch, payload.stage, style_ids, sources, **extra)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    scope = hashlib.sha256(json.dumps({
        "stage": payload.stage, "styles": sorted(style_ids), "stores": sorted(batch["target_stores"]),
        "actions": task.get("action_scopes", []), "parent": payload.retry_run_id or task.get("approved_plan_hash"),
        "inventory_candidates": [item["candidate_id"] for item in task.get("inventory_candidates", [])],
        "inventory_attempt": task.get("inventory_attempt"),
    }, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]
    idempotency_key = f"listing:{batch_id}:{batch['revision']}:{payload.stage}:{scope}"
    run_id = str(uuid.uuid4())
    created = True
    with get_db(write=True) as conn:
        existing = conn.execute(
            "SELECT * FROM listing_batch_runs WHERE idempotency_key=?", (idempotency_key,)
        ).fetchone()
        if existing:
            if existing["viktor_run_id"] or existing["status"] != "starting":
                return {"run": _run_out(existing), "created": False}
            # Recover a process crash between reserving the key and saving Viktor's ids.
            # Reusing the same provider idempotency key cannot create a second run.
            run_id = str(existing["id"])
            created = False
        else:
            active = conn.execute(
                """SELECT stage FROM listing_batch_runs
                   WHERE batch_id=? AND status IN ('starting','running') LIMIT 1""", (batch_id,)
            ).fetchone()
            if active:
                raise HTTPException(
                    status_code=409,
                    detail=f"The {active['stage']} stage is already running for this batch",
                )
            conn.execute(
                """INSERT INTO listing_batch_runs
                   (id,batch_id,stage,batch_revision,idempotency_key,request_json,parent_run_id,created_by)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (run_id, batch_id, payload.stage, batch["revision"], idempotency_key,
                 json.dumps(task, ensure_ascii=False, default=str),
                 str(parent_run["id"]) if parent_run else None, int(user["id"])),
            )
        conn.execute(
            "UPDATE listing_intake_batches SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (ACTIVE_BATCH_STATUS[payload.stage], batch_id),
        )

    try:
        started = (
            continue_batch_listing_request(
                str(parent_run["viktor_thread_id"]), task, idempotency_key=idempotency_key
            )
            if parent_run else start_batch_listing_request(task, idempotency_key=idempotency_key)
        )
    except (ViktorPublicAPIError, ValueError) as exc:
        with get_db(write=True) as conn:
            conn.execute(
                """UPDATE listing_batch_runs SET status='failed',provider_status='submit_failed',
                   error_message=?,finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?""",
                (str(exc), run_id),
            )
            conn.execute(
                "UPDATE listing_intake_batches SET status='stage_failed',updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (batch_id,),
            )
        raise HTTPException(status_code=502, detail="Viktor could not start this Listing stage") from exc

    with get_db(write=True) as conn:
        conn.execute(
            """UPDATE listing_batch_runs SET status='running',provider_status=?,viktor_thread_id=?,
               viktor_run_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?""",
            (started["provider_status"], started["thread_id"], started["run_id"], run_id),
        )
        saved = conn.execute("SELECT * FROM listing_batch_runs WHERE id=?", (run_id,)).fetchone()
    return {"run": _run_out(saved), "created": created}


def _project_preflight(conn, run: dict[str, Any], normalized: dict[str, Any]) -> None:
    for style in normalized["result_json"]["styles"]:
        status = "needs_attention" if style["classification"] == "needs_checking" else "ready_for_review"
        updated = conn.execute(
            "UPDATE listing_styles SET classification=?,proposed_actions_json=?,status=?,"
            "updated_at=CURRENT_TIMESTAMP WHERE id=? AND batch_id=?",
            (style["classification"], json.dumps(style["proposed_actions"], ensure_ascii=False),
             status, style["style_id"], run["batch_id"]),
        )
        if updated.rowcount != 1:
            raise ValueError("preflight style no longer belongs to this batch")
    conn.execute(
        "UPDATE listing_batch_runs SET approval_status='stale' "
        "WHERE batch_id=? AND approval_status='approved'", (run["batch_id"],),
    )


def _project_plan(conn, run: dict[str, Any], normalized: dict[str, Any]) -> str:
    result = normalized["result_json"]
    style_ids = [str(style["style_id"]) for style in result["styles"]]
    rows = conn.execute(
        f"SELECT id,version FROM listing_styles WHERE batch_id=? AND id IN ({','.join('?' for _ in style_ids)})",
        (run["batch_id"], *style_ids),
    ).fetchall()
    versions = {str(row["id"]): int(row["version"]) for row in rows}
    if set(versions) != set(style_ids) or int(run["batch_revision"]) != int(
        conn.execute("SELECT revision FROM listing_intake_batches WHERE id=?", (run["batch_id"],)).fetchone()[0]
    ):
        raise ValueError("listing plan is stale")
    plan_hash = _plan_hash(int(run["batch_revision"]), versions, result["styles"])
    result["style_versions"] = versions
    result["plan_hash"] = plan_hash
    conn.execute(
        "UPDATE listing_batch_runs SET approval_status='stale' "
        "WHERE batch_id=? AND approval_status='approved'", (run["batch_id"],),
    )
    for style in result["styles"]:
        conn.execute(
            "UPDATE listing_styles SET classification=?,proposed_actions_json=?,status='awaiting_approval',"
            "updated_at=CURRENT_TIMESTAMP WHERE id=? AND batch_id=?",
            (style["classification"], json.dumps(style["proposed_actions"], ensure_ascii=False),
             style["style_id"], run["batch_id"]),
        )
    return plan_hash


def _project_verification(conn, run: dict[str, Any], normalized: dict[str, Any]) -> None:
    for style in normalized["result_json"]["styles"]:
        current = conn.execute(
            "SELECT verification_evidence_json FROM listing_styles WHERE id=? AND batch_id=?",
            (style["style_id"], run["batch_id"]),
        ).fetchone()
        if not current:
            raise ValueError("verification style no longer belongs to this batch")
        merged = {
            (str(item.get("store")), str(item.get("action"))): item
            for item in _json(current[0] if current else None, []) if isinstance(item, dict)
        }
        for item in style.get("stores", []):
            merged[(str(item.get("store")), str(item.get("action")))] = item
        stores = [merged[key] for key in sorted(merged)]
        verified = bool(stores) and all(
            item.get("status") == "completed" and item.get("verified") is True for item in stores
        )
        product_id = next((item.get("product_id") for item in stores if item.get("product_id")), None)
        live_url = next((item.get("live_url") for item in stores if item.get("live_url")), None)
        updated = conn.execute(
            "UPDATE listing_styles SET status=?,shopify_product_id=COALESCE(?,shopify_product_id),"
            "live_url=COALESCE(?,live_url),verification_evidence_json=?,updated_at=CURRENT_TIMESTAMP "
            "WHERE id=? AND batch_id=?",
            ("live_verified" if verified else "verification_failed", product_id, live_url,
             json.dumps(stores, ensure_ascii=False), style["style_id"], run["batch_id"]),
        )
        if updated.rowcount != 1:
            raise ValueError("verification style no longer belongs to this batch")


def _project_inventory_discovery(conn, run: dict[str, Any], normalized: dict[str, Any]) -> tuple[int, int, int]:
    for item in normalized["result_json"]["inventory_candidates"]:
        current = conn.execute(
            "SELECT sku FROM listing_inventory_candidates WHERE id=? AND batch_id=?",
            (item["candidate_id"], run["batch_id"]),
        ).fetchone()
        if not current or str(current["sku"]) != str(item["sku"]):
            raise ValueError("inventory candidate no longer belongs to this batch")
        conn.execute(
            """UPDATE listing_inventory_candidates SET match_status=?,matches_json=?,
               error_message=?,verified_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
               WHERE id=? AND batch_id=?""",
            (item["match_status"], json.dumps(item["matches"], ensure_ascii=False),
             item.get("error"), item["candidate_id"], run["batch_id"]),
        )
    return _inventory_counts(conn, run["batch_id"])


def _inventory_counts(conn, batch_id: str) -> tuple[int, int, int]:
    counts = conn.execute(
        """SELECT
             SUM(CASE WHEN match_status='pending' THEN 1 ELSE 0 END) AS pending,
             SUM(CASE WHEN match_status IN ('ambiguous_match','lookup_failed') THEN 1 ELSE 0 END) AS attention,
             SUM(CASE WHEN match_status='listing_opportunity' THEN 1 ELSE 0 END) AS opportunities
           FROM listing_inventory_candidates WHERE batch_id=?""",
        (batch_id,),
    ).fetchone()
    return tuple(int(counts[key] or 0) for key in ("pending", "attention", "opportunities"))


def _should_project_result(stage: str, normalized: dict[str, Any]) -> bool:
    status = normalized["status"]
    if status == "completed":
        return stage in {
            "extract_line_sheet", "resolve_missing_information", "inventory_discovery",
            "shopify_preflight", "prepare_listing_plan", "verify_live",
        }
    if status == "partial":
        return stage in {"inventory_discovery", "shopify_preflight", "verify_live"}
    return (
        status == "needs_review"
        and stage == "resolve_missing_information"
        and not normalized.get("contract_error")
        and bool((normalized.get("result_json") or {}).get("styles"))
    )


def _reconcile_run(row) -> dict:
    run = _run_out(row)
    if run["status"] not in {"starting", "running"} or not run.get("viktor_run_id"):
        return run
    provider = get_run(str(run["viktor_run_id"]))
    current = provider_status(provider)
    if current not in TERMINAL_PROVIDER_STATUSES:
        with get_db(write=True) as conn:
            conn.execute(
                "UPDATE listing_batch_runs SET provider_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (current, run["id"]),
            )
            saved = conn.execute("SELECT * FROM listing_batch_runs WHERE id=?", (run["id"],)).fetchone()
        return _run_out(saved)

    result_payload = {}
    if result_available(provider) or current in {
        "completed", "complete", "succeeded", "success", "done", "requires_action",
    }:
        result_payload = get_result(str(run["viktor_run_id"]))
    normalized = normalize_batch_result(result_payload, current, run["request"])
    with get_db(write=True) as conn:
        extraction_needs_attention = False
        verification_needs_attention = False
        inventory_counts = (0, 0, 0)
        plan_hash = None
        should_project = _should_project_result(run["stage"], normalized)
        if should_project:
            try:
                if run["stage"] in {"extract_line_sheet", "resolve_missing_information"}:
                    _project_extraction(conn, run, normalized)
                    extraction_needs_attention = conn.execute(
                        "SELECT 1 FROM listing_styles WHERE batch_id=? AND status='needs_attention' LIMIT 1",
                        (run["batch_id"],),
                    ).fetchone() is not None
                elif run["stage"] == "inventory_discovery":
                    inventory_counts = _project_inventory_discovery(conn, run, normalized)
                elif run["stage"] == "shopify_preflight":
                    _project_preflight(conn, run, normalized)
                elif run["stage"] == "prepare_listing_plan":
                    plan_hash = _project_plan(conn, run, normalized)
                else:
                    _project_verification(conn, run, normalized)
                    verification_needs_attention = conn.execute(
                        "SELECT 1 FROM listing_styles WHERE batch_id=? AND status='verification_failed' LIMIT 1",
                        (run["batch_id"],),
                    ).fetchone() is not None
            except ValueError as exc:
                normalized.update(
                    status="needs_review",
                    summary=f"Viktor result rejected: {exc}",
                    requires_action_prompt="Review the invalid result before retrying.",
                    contract_error=str(exc),
                )
        if run["stage"] == "inventory_discovery" and normalized["status"] not in {"completed", "partial"}:
            for candidate in run["request"].get("inventory_candidates", []):
                conn.execute(
                    """UPDATE listing_inventory_candidates SET match_status='lookup_failed',
                       error_message=?,verified_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
                       WHERE id=? AND batch_id=? AND sku=?""",
                    (normalized.get("summary"), candidate["candidate_id"], run["batch_id"], candidate["sku"]),
                )
            inventory_counts = _inventory_counts(conn, run["batch_id"])
        local_status = normalized["status"]
        batch_status = (
            COMPLETED_BATCH_STATUS[run["stage"]]
            if local_status == "completed"
            else "needs_attention" if local_status in {"needs_review", "partial"}
            else "stage_failed"
        )
        if local_status == "completed" and run["stage"] in {"extract_line_sheet", "resolve_missing_information"}:
            batch_status = "needs_attention" if extraction_needs_attention else "line_sheet_ready"
        if local_status == "completed" and run["stage"] == "inventory_discovery":
            pending, attention, _ = inventory_counts
            batch_status = "inventory_discovered" if pending or not attention else "needs_attention"
        if run["stage"] == "verify_live" and verification_needs_attention:
            batch_status = "needs_attention"
        conn.execute(
            """UPDATE listing_batch_runs SET status=?,provider_status=?,result_json=?,error_message=?,plan_hash=?,
               finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?""",
            (local_status, current, json.dumps(normalized, ensure_ascii=False, default=str),
             normalized.get("summary") if local_status in {"failed", "timed_out", "cancelled"} else None,
             plan_hash, run["id"]),
        )
        next_action = normalized.get("requires_action_prompt") or (
            normalized.get("summary") if local_status in {"failed", "timed_out", "cancelled"} else ""
        )
        if local_status == "completed" and run["stage"] == "inventory_discovery":
            pending, attention, opportunities = inventory_counts
            next_action = (
                f"Continue Shopify discovery for {pending} remaining SKUs."
                if pending else
                f"Review {attention} ambiguous or failed inventory matches."
                if attention else
                f"Review {opportunities} listing opportunities."
                if opportunities else "All inventory SKUs are already listed."
            )
        elif local_status == "completed" and run["stage"] == "shopify_preflight":
            next_action = normalized.get("summary") or "Read-only Shopify audit completed."
        if next_action or run["stage"] == "inventory_discovery":
            conn.execute(
                "UPDATE listing_intake_batches SET status=?,next_action=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (batch_status, next_action, run["batch_id"]),
            )
        else:
            conn.execute(
                "UPDATE listing_intake_batches SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (batch_status, run["batch_id"]),
            )
        saved = conn.execute("SELECT * FROM listing_batch_runs WHERE id=?", (run["id"],)).fetchone()
    return _run_out(saved)


@router.get("/batches/{batch_id}/runs/{run_id}")
def get_listing_run(
    page_id: str, batch_id: str, run_id: str, user: dict = Depends(_listing_read),
):
    _page_access(page_id, user)
    if not _load_batch(page_id, batch_id):
        raise HTTPException(status_code=404, detail="Listing batch not found")
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM listing_batch_runs WHERE id=? AND batch_id=?", (run_id, batch_id)
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Listing run not found")
    try:
        return {"run": _reconcile_run(row)}
    except ViktorPublicAPIError as exc:
        run = _run_out(row)
        run["reconciliation_error"] = str(exc)
        return {"run": run}
