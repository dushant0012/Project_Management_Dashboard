from __future__ import annotations

import asyncio
import os
import shutil
import uuid
from datetime import date, timedelta
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel
import requests

from auth import require_dashboard_feature, require_section
from services.dashboard_features import enforce_dashboard_feature
from services.cloudinary_service import CloudinaryServiceError, delete_media as delete_cloudinary_media, upload_media as upload_cloudinary_media
from services.ads.meta_ads_service import (
    activate_meta_ad,
    create_paid_ad_in_existing_adset,
    get_overview,
    get_daily_trend,
    get_breakdowns,
    get_audit,
    get_ads_view,
    get_customer_journey,
    get_campaign_issues,
    get_meta_gallery,
    get_ad_placements,
    get_meta_organic,
    get_meta_account_insights,
    get_meta_ad_preview,
    get_meta_campaign_adset_options,
    get_meta_leadgen,
)


router = APIRouter(prefix="/api/ads/meta", tags=["meta-ads"])
MEDIA_LIBRARY_LIMIT = 40


async def _require_meta_export_feature(
    level: str = Query(..., description="Level to export: campaign, adset, or ad"),
    user: dict = Depends(require_section("ads")),
):
    features = {
        "campaign": "can_feature_ads_export_campaigns",
        "adset": "can_feature_ads_export_adsets",
        "ad": "can_feature_ads_export_ads",
    }
    if level not in features:
        raise HTTPException(status_code=400, detail="Invalid export level. Must be 'campaign', 'adset', or 'ad'.")
    enforce_dashboard_feature(user, "ads", features[level])
    return user


class AttachmentCaptionUpdate(BaseModel):
    caption: str = ""


class CreatePaidAdRequest(BaseModel):
    adset_id: str
    ad_name: str
    media_source: str
    media_id: int
    destination_url: str
    caption: str = ""
    product_style: str | None = None


def _public_upload_path(file_path: str | None) -> str:
    value = str(file_path or "")
    if value.startswith("/uploads/") or value.startswith("/api/uploads/"):
        filename = os.path.basename(value)
        return f"/api/ads/meta/media-file/{filename}"
    return value


def _media_response_row(row: dict) -> dict:
    item = dict(row)
    item["file_path"] = _public_upload_path(item.get("file_path"))
    return item


class AttachmentCaptionUpdate(BaseModel):
    caption: str = ""


class CreatePaidAdRequest(BaseModel):
    adset_id: str
    ad_name: str
    media_source: str
    media_id: int
    destination_url: str
    caption: str = ""
    product_style: str | None = None


def _daterange(
    start: str = Query(None, description="YYYY-MM-DD"),
    end: str = Query(None, description="YYYY-MM-DD"),
):
    today = date.today()
    if end:
        end_d = date.fromisoformat(end)
    else:
        end_d = today
    if start:
        start_d = date.fromisoformat(start)
    else:
        start_d = end_d - timedelta(days=7)
    if start_d > end_d:
        start_d, end_d = end_d, start_d
    return start_d.isoformat(), end_d.isoformat()


@router.get("/overview")
async def meta_overview(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_meta")),
):
    start, end = daterange
    result = await asyncio.to_thread(get_overview, start, end)
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/trend")
async def meta_trend(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_meta")),
):
    start, end = daterange
    result = await asyncio.to_thread(get_daily_trend, start, end)
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/breakdowns")
async def meta_breakdowns(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_meta")),
):
    start, end = daterange
    try:
        result = await asyncio.to_thread(get_breakdowns, start, end)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Meta breakdown reports could not load. Please retry.") from exc
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/audit")
async def meta_audit(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_section("ads")),
):
    start, end = daterange
    result = await asyncio.to_thread(get_audit, start, end)
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/ads-view")
async def meta_ads_view(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_section("ads")),
):
    start, end = daterange
    result = await asyncio.to_thread(get_ads_view, start, end)
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/journey")
async def meta_journey(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_section("ads")),
):
    start, end = daterange
    result = await asyncio.to_thread(get_customer_journey, start, end)
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/campaign-issues")
async def meta_campaign_issues(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_section("ads")),
):
    """
    Returns campaign-level issue analysis with nested per-ad breakdown.
    Each campaign includes: issues[], positives[], efficiency_tag, issue_score,
    and an ads[] array where each ad has its own issues[] and positives[].
    Reuses cached overview + ads-view data; no extra Meta API calls when warm.
    Cache TTL: 300 s.
    """
    start, end = daterange
    result = await asyncio.to_thread(get_campaign_issues, start, end)
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/placements")
async def meta_placements(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_meta")),
):
    start, end = daterange
    try:
        result = await asyncio.to_thread(get_ad_placements, start, end)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Meta placements could not load. Please retry.") from exc
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/gallery")
async def meta_gallery(
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(require_section(["ads", "social_media"])),
    summary: bool = Query(False),
):
    # SocialMediaPage reads this too, under its own Social Media section.
    # Only Ads-specific
    # preview/export operations below require their dedicated feature grants.
    """
    Returns ad-level gallery with placement splits, demographic splits,
    and organic post engagement/comments.
    Cache TTL: 300 s.
    """
    start, end = daterange
    try:
        result = await asyncio.to_thread(get_meta_gallery, start, end, summary=summary)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Meta ad details could not load. Please retry.") from exc
    return {"date_range": {"start": start, "end": end}, **result}


@router.get("/organic")
async def meta_organic(
    platform: str = Query(..., description="Platform: facebook or instagram"),
    start: str = Query(None, description="Start date YYYY-MM-DD"),
    end: str = Query(None, description="End date YYYY-MM-DD"),
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    """
    Returns organic media/feed posts with likes, comments, shares, views.
    Cache TTL: 300 s.
    """
    result = await asyncio.to_thread(get_meta_organic, platform, start, end)
    return result


@router.get("/account-insights")
async def meta_account_insights(
    platform: str = Query(..., description="Platform: facebook or instagram"),
    user: dict = Depends(require_section("ads")),
):
    """
    Returns overall Page or Instagram Account demographics and follower info.
    Cache TTL: 3600 s.
    """
    result = await asyncio.to_thread(get_meta_account_insights, platform)
    return result


@router.get("/leadgen")
async def meta_leadgen(
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    """
    Returns Facebook Page lead generation forms and lead entries.
    Cache TTL: 300 s.
    """
    result = await asyncio.to_thread(get_meta_leadgen)
    return result


@router.get("/image-proxy")
async def meta_image_proxy(
    url: str = Query(..., description="Meta/Facebook image URL"),
):
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    allowed_hosts = (
        "fbcdn.net",
        "fbsbx.com",
        "cdninstagram.com",
        "facebook.com",
        "graph.facebook.com",
    )
    if parsed.scheme not in {"http", "https"} or not any(host == item or host.endswith(f".{item}") for item in allowed_hosts):
        raise HTTPException(status_code=400, detail="Only Meta/Facebook image URLs are allowed")

    try:
        res = await asyncio.to_thread(
            requests.get,
            url,
            headers={"User-Agent": "Mozilla/5.0"},
            timeout=20,
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Image fetch failed: {e}")
    if res.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"Image fetch failed with status {res.status_code}")

    content_type = res.headers.get("content-type") or "image/jpeg"
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=502, detail="URL did not return an image")
    return Response(content=res.content, media_type=content_type)


@router.get("/ads/{ad_id}/preview")
async def meta_ad_preview(
    ad_id: str,
    ad_format: str = Query("DESKTOP_FEED_STANDARD"),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_preview")),
):
    """
    Returns Meta-rendered ad preview HTML for dynamic/catalog creatives.
    """
    result = await asyncio.to_thread(get_meta_ad_preview, ad_id, ad_format)
    return result


@router.get("/ads/{ad_id}/preview-html")
async def meta_ad_preview_html(
    ad_id: str,
    ad_format: str = Query("DESKTOP_FEED_STANDARD"),
    user: dict = Depends(require_dashboard_feature("ads", "can_feature_ads_preview")),
):
    """
    Opens the rendered Meta ad preview HTML directly in a new browser tab.
    """
    result = await asyncio.to_thread(get_meta_ad_preview, ad_id, ad_format)
    return Response(content=result.get("html") or "", media_type="text/html")


@router.get("/campaign-adsets")
async def meta_campaign_adsets(
    user: dict = Depends(require_section("ads")),
):
    result = await asyncio.to_thread(get_meta_campaign_adset_options)
    return result


@router.get("/local-media")
def get_meta_local_media(
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db() as conn:
        library_rows = conn.execute(
            """
            SELECT id, file_path, file_name, media_type, default_text AS caption, uploaded_at,
                   storage_provider,
                   cloudinary_public_id, cloudinary_resource_type
            FROM dashboard_media_library
            WHERE storage_provider = 'cloudinary'
            ORDER BY id DESC
            LIMIT 200
            """
        ).fetchall()
        attachment_rows = conn.execute(
            """
            SELECT id, ad_id, file_path, file_name, media_type, ad_text AS caption, uploaded_at
            FROM ad_media_attachments
            ORDER BY id DESC
            LIMIT 200
            """
        ).fetchall()

    media = [
        {**_media_response_row(dict(row)), "source": "library", "source_label": "Media Library"}
        for row in library_rows
    ]
    media.extend(
        {**_media_response_row(dict(row)), "source": "attachment", "source_label": "Ad Local File"}
        for row in attachment_rows
    )
    return {"media": media}


@router.get("/product-selector")
def meta_product_selector(
    search: str = Query("", description="Style, vendor, or product URL search"),
    limit: int = Query(30, ge=1, le=100),
    user: dict = Depends(require_section("ads")),
):
    q = f"%{search.strip()}%"
    with get_db() as conn:
        cols = {
            str(row["name"])
            for row in conn.execute("PRAGMA table_info(product_cache)").fetchall()
        }
        select_cols = [
            "id",
            "style_number",
            "product_url",
            "vendor",
            "current_target_tags",
        ]
        if "first_image_url" in cols:
            select_cols.append("first_image_url")
        elif "image_url" in cols:
            select_cols.append("image_url")
        select_sql = ", ".join(select_cols)
        where_sql = """
            WHERE COALESCE(product_url, '') != ''
        """
        params: list = []
        if search.strip():
            where_sql += """
                AND (
                    style_number LIKE ?
                    OR COALESCE(vendor, '') LIKE ?
                    OR COALESCE(product_url, '') LIKE ?
                    OR COALESCE(current_target_tags, '') LIKE ?
                )
            """
            params.extend([q, q, q, q])
        params.append(limit)
        rows = conn.execute(
            f"""
            SELECT {select_sql}
            FROM product_cache
            {where_sql}
            ORDER BY cached_at DESC, id DESC
            LIMIT ?
            """,
            params,
        ).fetchall()

    products = []
    for row in rows:
        item = dict(row)
        products.append({
            "id": item.get("id"),
            "style_number": item.get("style_number") or "",
            "product_url": item.get("product_url") or "",
            "vendor": item.get("vendor") or "",
            "tags": item.get("current_target_tags") or "",
            "image_url": item.get("first_image_url") or item.get("image_url") or "",
        })
    return {"products": products}


@router.post("/create-paid-ad")
async def create_meta_paid_ad(
    payload: CreatePaidAdRequest,
    user: dict = Depends(require_section("ads")),
):
    media_source = payload.media_source.strip().lower()
    if media_source not in {"library", "attachment"}:
        raise HTTPException(status_code=400, detail="Invalid media source")
    if not payload.adset_id.strip():
        raise HTTPException(status_code=400, detail="Ad set is required")
    if not payload.ad_name.strip():
        raise HTTPException(status_code=400, detail="Ad name is required")
    if not payload.destination_url.strip().startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="Destination URL must start with http:// or https://")

    with get_db() as conn:
        if media_source == "library":
            row = conn.execute(
                "SELECT id, file_path, file_name, media_type, default_text AS caption FROM dashboard_media_library WHERE id = ?",
                (payload.media_id,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT id, file_path, file_name, media_type, ad_text AS caption FROM ad_media_attachments WHERE id = ?",
                (payload.media_id,),
            ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Selected media was not found")

    try:
        result = await asyncio.to_thread(
            create_paid_ad_in_existing_adset,
            adset_id=payload.adset_id.strip(),
            ad_name=payload.ad_name.strip(),
            file_path=row["file_path"],
            media_type=row["media_type"],
            destination_url=payload.destination_url.strip(),
            caption=payload.caption,
        )
        return {
            **result,
            "product_style": payload.product_style,
            "media": {
                "id": row["id"],
                "source": media_source,
                "file_name": row["file_name"],
                "file_path": _public_upload_path(row["file_path"]),
                "media_type": row["media_type"],
            },
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/ads/{ad_id}/activate")
async def activate_created_meta_ad(
    ad_id: str,
    user: dict = Depends(require_section("ads")),
):
    try:
        return await asyncio.to_thread(activate_meta_ad, ad_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/export")
async def export_meta_level(
    level: str = Query(..., description="Level to export: campaign, adset, or ad"),
    daterange: tuple[str, str] = Depends(_daterange),
    user: dict = Depends(_require_meta_export_feature),
):
    from services.ads.meta_ads_service import (
        _call_meta,
        _get_action,
        _get_action_value,
        ACCOUNT_ID,
        _fetch_campaign_statuses_and_budgets,
        _fetch_adset_statuses,
        _fetch_ad_statuses,
        _norm_campaign_name,
    )
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    import io
    from fastapi.responses import Response

    start, end = daterange

    # Determine fields and level parameter for Meta API call
    if level == "campaign":
        fields = "campaign_id,campaign_name,spend,impressions,clicks,ctr,cpc,cpm,frequency,actions,action_values"
        meta_level = "campaign"
        headers = ["Campaign ID", "Campaign Name", "Spend", "Impressions", "Clicks", "Purchases", "Revenue", "ROAS", "CTR (%)", "CPC", "CPM", "Frequency"]
        filename = f"Meta_Campaigns_{start}_to_{end}.xlsx"
        sheet_title = "Campaigns"
    elif level == "adset":
        fields = "campaign_name,adset_id,adset_name,spend,impressions,clicks,ctr,cpc,cpm,frequency,actions,action_values"
        meta_level = "adset"
        headers = ["Campaign Name", "Ad Set ID", "Ad Set Name", "Spend", "Impressions", "Clicks", "Purchases", "Revenue", "ROAS", "CTR (%)", "CPC", "CPM", "Frequency"]
        filename = f"Meta_AdSets_{start}_to_{end}.xlsx"
        sheet_title = "Ad Sets"
    elif level == "ad":
        fields = "campaign_name,adset_name,ad_id,ad_name,spend,impressions,clicks,ctr,cpc,cpm,frequency,actions,action_values"
        meta_level = "ad"
        headers = ["Campaign Name", "Ad Set Name", "Ad ID", "Ad Name", "Spend", "Impressions", "Clicks", "Purchases", "Revenue", "ROAS", "CTR (%)", "CPC", "CPM", "Frequency"]
        filename = f"Meta_Ads_{start}_to_{end}.xlsx"
        sheet_title = "Ads"
    else:
        raise ValueError("Invalid export level. Must be 'campaign', 'adset', or 'ad'.")

    raw = await asyncio.to_thread(
        _call_meta,
        ACCOUNT_ID,
        fields,
        {
            "level": meta_level,
            "time_range": f'{{"since":"{start}","until":"{end}"}}',
        }
    )

    allowed_statuses = {"ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW"}
    status_map = {}
    if level == "campaign":
        status_map = await asyncio.to_thread(_fetch_campaign_statuses_and_budgets)
    elif level == "adset":
        adset_ids = list(set(str(r.get("adset_id")) for r in raw if r.get("adset_id")))
        status_map = await asyncio.to_thread(_fetch_adset_statuses, adset_ids)
    elif level == "ad":
        ad_ids = list(set(str(r.get("ad_id")) for r in raw if r.get("ad_id")))
        status_map = await asyncio.to_thread(_fetch_ad_statuses, ad_ids)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_title
    ws.views.sheetView[0].showGridLines = True

    # Title rows
    ws.append([f"Meta {sheet_title} Report"])
    ws.append([f"Date Range: {start} to {end}"])
    ws.append([])
    ws.append(headers)

    for r in raw:
        if level == "campaign":
            cname = r.get("campaign_name", "")
            cname_lower = cname.lower()
            status = status_map.get(cname_lower, {}).get("effective_status")
            if not status:
                norm_name = _norm_campaign_name(cname)
                for k, v in status_map.items():
                    if _norm_campaign_name(k) == norm_name:
                        status = v.get("effective_status")
                        break
            if not status:
                status = "UNKNOWN"
        elif level == "adset":
            adset_id = str(r.get("adset_id") or "")
            status = status_map.get(adset_id, {}).get("effective_status", "UNKNOWN")
        else: # level == "ad"
            ad_id = str(r.get("ad_id") or "")
            status = status_map.get(ad_id, {}).get("effective_status", "UNKNOWN")

        if status.upper() not in allowed_statuses:
            continue

        spend = float(r.get("spend", 0))
        impressions = int(r.get("impressions", 0))
        clicks = int(r.get("clicks", 0))
        purchases = int(_get_action(r.get("actions"), "purchase"))
        revenue = _get_action_value(r.get("action_values"), "purchase")
        roas = round(revenue / spend, 2) if spend > 0 else 0.0
        ctr = float(r.get("ctr", 0))
        cpc = float(r.get("cpc", 0))
        cpm = float(r.get("cpm", 0))
        frequency = float(r.get("frequency", 0))

        if level == "campaign":
            row = [
                r.get("campaign_id"),
                r.get("campaign_name"),
                spend,
                impressions,
                clicks,
                purchases,
                revenue,
                roas,
                ctr,
                cpc,
                cpm,
                frequency
            ]
        elif level == "adset":
            row = [
                r.get("campaign_name"),
                r.get("adset_id"),
                r.get("adset_name"),
                spend,
                impressions,
                clicks,
                purchases,
                revenue,
                roas,
                ctr,
                cpc,
                cpm,
                frequency
            ]
        else: # level == "ad"
            row = [
                r.get("campaign_name"),
                r.get("adset_name"),
                r.get("ad_id"),
                r.get("ad_name"),
                spend,
                impressions,
                clicks,
                purchases,
                revenue,
                roas,
                ctr,
                cpc,
                cpm,
                frequency
            ]
        ws.append(row)

    # Styling headers
    header_fill = PatternFill(start_color="1F4E78", end_color="1F4E78", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")

    for col in range(1, len(headers) + 1):
        cell = ws.cell(row=4, column=col)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")

    for col in ws.columns:
        max_len = max(len(str(cell.value or '')) for cell in col)
        col_letter = get_column_letter(col[0].column)
        ws.column_dimensions[col_letter].width = max(max_len + 3, 10)

    out = io.BytesIO()
    wb.save(out)
    out.seek(0)

    return Response(
        content=out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


from fastapi import File, UploadFile, Form, HTTPException
from database import get_db
from services.ads.meta_ads_service import publish_organic_post

UPLOAD_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "uploads")


@router.get("/media-file/{filename}")
async def serve_meta_media_file(filename: str):
    safe_name = os.path.basename(filename)
    if safe_name != filename:
        raise HTTPException(status_code=400, detail="Invalid media filename")

    full_path = os.path.abspath(os.path.join(UPLOAD_DIR, safe_name))
    upload_root = os.path.abspath(UPLOAD_DIR)
    if not full_path.startswith(upload_root + os.sep):
        raise HTTPException(status_code=400, detail="Invalid media path")
    if not os.path.exists(full_path) or not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Media file not found")

    return FileResponse(full_path)


@router.post("/{ad_id}/attachments")
def add_ad_attachment(
    ad_id: str,
    file: UploadFile = File(...),
    caption: str = Form(""),
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    ext = os.path.splitext(file.filename)[1]
    unique_filename = f"{uuid.uuid4().hex}{ext}"
    file_path = f"/uploads/{unique_filename}"
    full_path = os.path.join(UPLOAD_DIR, unique_filename)
    
    with open(full_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)
        
    media_type = "video" if ext.lower() in [".mp4", ".mov", ".avi", ".mkv"] else "image"
    
    with get_db(write=True) as conn:
        conn.execute(
            "INSERT INTO ad_media_attachments (ad_id, file_path, file_name, media_type, ad_text) VALUES (?, ?, ?, ?, ?)",
            (ad_id, file_path, file.filename, media_type, caption)
        )
    return {"status": "success", "file_path": _public_upload_path(file_path)}

@router.get("/{ad_id}/attachments")
def get_ad_attachments(
    ad_id: str,
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db() as conn:
        cursor = conn.execute(
            "SELECT id, ad_id, file_path, file_name, media_type, ad_text, uploaded_at FROM ad_media_attachments WHERE ad_id = ? ORDER BY id DESC",
            (ad_id,)
        )
        attachments = [_media_response_row(dict(row)) for row in cursor.fetchall()]
        
        cursor_hist = conn.execute(
            "SELECT id, ad_id, platform, post_url, platform_post_id, published_at FROM publish_history WHERE ad_id = ? ORDER BY id DESC",
            (ad_id,)
        )
        history = [dict(row) for row in cursor_hist.fetchall()]
        
    return {"attachments": attachments, "history": history}

@router.patch("/attachments/{attachment_id}")
def update_ad_attachment(
    attachment_id: int,
    payload: AttachmentCaptionUpdate,
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT id FROM ad_media_attachments WHERE id = ?",
            (attachment_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Attachment not found")

        conn.execute(
            "UPDATE ad_media_attachments SET ad_text = ? WHERE id = ?",
            (payload.caption, attachment_id),
        )
    return {"status": "success"}

@router.delete("/attachments/{attachment_id}")
def delete_ad_attachment(
    attachment_id: int,
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db(write=True) as conn:
        row = conn.execute("SELECT file_path FROM ad_media_attachments WHERE id = ?", (attachment_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Attachment not found")
        
        file_path = row["file_path"]
        filename = os.path.basename(file_path)
        full_path = os.path.join(UPLOAD_DIR, filename)
        if os.path.exists(full_path):
            try:
                os.remove(full_path)
            except Exception:
                pass
            
        conn.execute("DELETE FROM ad_media_attachments WHERE id = ?", (attachment_id,))
    return {"status": "success"}

@router.post("/media-library")
async def upload_to_library(
    file: UploadFile = File(...),
    description: str = Form(""),
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    ext = os.path.splitext(file.filename)[1]
    media_type = "video" if ext.lower() in [".mp4", ".mov", ".avi", ".mkv"] else "image"

    with get_db() as conn:
        library_count = conn.execute("SELECT COUNT(*) AS c FROM dashboard_media_library").fetchone()["c"]
        if int(library_count or 0) >= MEDIA_LIBRARY_LIMIT:
            raise HTTPException(
                status_code=400,
                detail=f"Media library limit reached. Only {MEDIA_LIBRARY_LIMIT} files can be saved.",
            )

    try:
        uploaded = await asyncio.to_thread(upload_cloudinary_media, file.file, file.filename, media_type)
    except CloudinaryServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    with get_db(write=True) as conn:
        file_path = uploaded["secure_url"]
        cursor = conn.execute(
            """
            INSERT INTO dashboard_media_library
            (file_path, file_name, media_type, default_text, storage_provider, cloudinary_public_id, cloudinary_resource_type)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                file_path,
                file.filename,
                media_type,
                description,
                "cloudinary",
                uploaded["public_id"],
                uploaded["resource_type"],
            )
        )
        media_id = cursor.lastrowid
    return {
        "status": "success",
        "id": media_id,
        "file_path": file_path,
        "storage_provider": "cloudinary",
        "cloudinary_public_id": uploaded["public_id"],
    }

@router.get("/media-library")
def get_library_media(
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db() as conn:
        cursor = conn.execute(
            """
            SELECT id, file_path, file_name, media_type, default_text, uploaded_at,
                   storage_provider,
                   cloudinary_public_id, cloudinary_resource_type
            FROM dashboard_media_library
            WHERE storage_provider = 'cloudinary'
            ORDER BY id DESC
            """
        )
        media = [_media_response_row(dict(row)) for row in cursor.fetchall()]
    return {"media": media}

@router.delete("/media-library/{media_id}")
async def delete_library_media(
    media_id: int,
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT file_path,
                   storage_provider,
                   cloudinary_public_id,
                   cloudinary_resource_type
            FROM dashboard_media_library
            WHERE id = ?
            """,
            (media_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Media not found")
        if row["storage_provider"] != "cloudinary":
            raise HTTPException(status_code=400, detail="Only Cloudinary media library items are supported")
        if not row["cloudinary_public_id"]:
            raise HTTPException(status_code=400, detail="Cloudinary media ID is missing")
        try:
            await asyncio.to_thread(
                delete_cloudinary_media,
                row["cloudinary_public_id"],
                row["cloudinary_resource_type"] or "image",
            )
        except CloudinaryServiceError as exc:
            raise HTTPException(status_code=502, detail=str(exc))

        conn.execute("DELETE FROM dashboard_media_library WHERE id = ?", (media_id,))
    return {"status": "success"}

@router.post("/publish")
async def publish_meta_post(
    ad_id: str = Form(...),
    platform: str = Form(...), # "facebook" or "instagram"
    file_path: str = Form(...),
    caption: str = Form(""),
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    try:
        post_url, platform_post_id = await asyncio.to_thread(publish_organic_post, platform, file_path, caption)
        with get_db(write=True) as conn:
            conn.execute(
                "INSERT INTO publish_history (ad_id, platform, post_url, platform_post_id) VALUES (?, ?, ?, ?)",
                (ad_id, platform, post_url, platform_post_id)
            )
        return {"status": "success", "post_url": post_url}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.delete("/publish/{history_id}")
async def delete_published_post(
    history_id: int,
    user: dict = Depends(require_section(["ads", "social_media"])),
):
    with get_db() as conn:
        row = conn.execute(
            "SELECT platform, platform_post_id FROM publish_history WHERE id = ?",
            (history_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Publish record not found")
        
        platform = row["platform"]
        platform_post_id = row["platform_post_id"]
        
        # Call Meta Graph API helper to delete from Meta
        if platform_post_id:
            try:
                from services.ads.meta_ads_service import delete_organic_post
                await asyncio.to_thread(delete_organic_post, platform, platform_post_id)
            except Exception as e:
                print(f"[META DELETE ERROR] {e}")
        
        conn.execute("DELETE FROM publish_history WHERE id = ?", (history_id,))
        
    return {"status": "success"}
