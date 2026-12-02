import json
import logging
import sqlite3
from datetime import datetime
from typing import Any, Optional

from config import settings
from database import get_db

log = logging.getLogger(__name__)

_openai_client = None

def _get_openai():
    global _openai_client
    if _openai_client is None:
        from openai import OpenAI
        _openai_client = OpenAI(api_key=settings.OPENAI_API_KEY)
    return _openai_client

def audit_product_images_vision(
    style: str, 
    force_refresh: bool = False, 
    detail: str = "low"
) -> dict[str, Any]:
    """
    Runs an OpenAI Vision audit on the product's primary image.
    Caches the result in vendor_audit_data.
    """
    with get_db() as conn:
        row = conn.execute("""
            SELECT title, images_json, image_quality_json, image_quality_last_audited 
            FROM vendor_audit_data WHERE style=?
        """, (style,)).fetchone()
        
    if not row:
        return {"error": f"Style {style} not found in database."}

    # Use cache if available and not forced refresh
    if not force_refresh and row["image_quality_json"]:
        try:
            return json.loads(row["image_quality_json"])
        except Exception:
            pass

    images_raw = row["images_json"] or "[]"
    try:
        images_list = json.loads(images_raw)
    except Exception:
        images_list = []

    if not images_list:
        return {
            "is_white_bg": False,
            "has_model_shot": False,
            "is_high_quality": False,
            "is_consistent": False,
            "reasons": ["No images available for audit."]
        }

    # Find the primary image (usually the first one)
    primary_image = images_list[0]
    primary_url = primary_image.get("url")
    if not primary_url:
        return {
            "is_white_bg": False,
            "has_model_shot": False,
            "is_high_quality": False,
            "is_consistent": False,
            "reasons": ["Primary image has no URL."]
        }

    try:
        client = _get_openai()
        
        system_prompt = (
            "You are an expert e-commerce visual quality inspector for a premium fashion retailer.\n"
            "Analyze the provided image URL and return a JSON object evaluating quality standards.\n"
            "The JSON object must match exactly this schema:\n"
            "{\n"
            "  \"is_white_bg\": boolean (true if background is pure studio white or transparent),\n"
            "  \"has_model_shot\": boolean (true if a human model is wearing/styling the garment),\n"
            "  \"is_high_quality\": boolean (true if sharpness, resolution, and exposure are premium),\n"
            "  \"is_consistent\": boolean (true if catalog layout and margins are professional),\n"
            "  \"reasons\": [list of string detailing specific visual findings or defects]\n"
            "}"
        )
        
        user_prompt = f"Product Title: {row['title']}\nAnalyze this garment image."

        response = client.chat.completions.create(
            model=settings.OPENAI_MODEL,  # e.g. gpt-4o-mini
            messages=[
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_prompt},
                        {
                            "type": "image_url",
                            "image_url": {
                                "url": primary_url,
                                "detail": detail
                            }
                        }
                    ]
                }
            ],
            temperature=0.2,
            response_format={"type": "json_object"},
            max_tokens=500
        )
        
        raw_content = response.choices[0].message.content or "{}"
        result = json.loads(raw_content)
        
        # Save cache back to database
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with get_db() as conn:
            conn.execute("""
                UPDATE vendor_audit_data 
                SET image_quality_json=?, image_quality_last_audited=? 
                WHERE style=?
            """, (json.dumps(result), now_str, style))
            conn.commit()
            
        log.info("[AI Vision] Audited and cached style: %s", style)
        return result

    except Exception as e:
        log.error("[AI Vision] Error auditing style %s: %s", style, e)
        return {
            "error": str(e),
            "is_white_bg": False,
            "has_model_shot": False,
            "is_high_quality": False,
            "is_consistent": False,
            "reasons": [f"AI Vision service error: {e}"]
        }

def run_batch_vision_audit(
    limit: int = 50, 
    vendor: Optional[str] = None, 
    force_refresh: bool = False,
    detail: str = "low"
) -> dict[str, Any]:
    """
    Audits a batch of high-traffic listings using OpenAI Vision.
    Priority: sorted by units_sold_30d * (100 - score) falling back to pageviews.
    """
    where_clause = "WHERE images_json IS NOT NULL AND images_json != '[]' AND images_json != ''"
    params = []
    if vendor:
        where_clause += " AND vendor=?"
        params.append(vendor)
        
    query = f"""
        SELECT style FROM vendor_audit_data 
        {where_clause}
        ORDER BY (COALESCE(pageviews_30d, 0) * (100 - COALESCE(price, 0))) DESC
        LIMIT ?
    """
    params.append(limit)

    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()

    styles = [r["style"] for r in rows]
    log.info("[AI Vision Batch] Starting batch of %d styles (vendor: %s)", len(styles), vendor)

    success = 0
    failed = 0
    results = {}
    
    import time
    for style in styles:
        res = audit_product_images_vision(style, force_refresh=force_refresh, detail=detail)
        if "error" in res:
            failed += 1
        else:
            success += 1
        results[style] = res
        time.sleep(0.2)  # Avoid TDO server/API spike

    return {
        "styles_scheduled": len(styles),
        "success": success,
        "failed": failed,
        "results": results
    }
