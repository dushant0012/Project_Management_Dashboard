"""
ai_listing_rewrite.py

Finds products with thin descriptions (< 50 words) that are selling,
generates a structured HTML description via OpenAI, and saves it as a draft
for human review.
"""

import json
import logging
from typing import Any

from config import settings
from database import get_db
from services.llm_fallback import chat_completion_with_fallback, is_llm_configured

log = logging.getLogger(__name__)

try:
    import openai
    OPENAI_AVAILABLE = True
except ImportError:
    OPENAI_AVAILABLE = False


def generate_drafts(limit: int = 10) -> list[dict]:
    """Find products with thin descriptions and generate AI drafts."""
    if not OPENAI_AVAILABLE or not is_llm_configured():
        log.error("[AIListingRewrite] OpenAI/DeepSeek not available or missing API key.")
        return []

    with get_db() as conn:
        # Get products that need a rewrite and don't have a pending draft
        rows = conn.execute("""
            SELECT v.style, v.title, v.vendor, v.tags, v.price, 
                   v.tdo_description, v.category_normalized, v.product_type
            FROM vendor_audit_data v
            LEFT JOIN ai_description_drafts d ON v.style = d.style AND d.status = 'pending'
            WHERE v.description_word_count < 50 
              AND v.units_sold_30d > 0
              AND d.id IS NULL
            LIMIT ?
        """, (limit,)).fetchall()

    if not rows:
        log.info("[AIListingRewrite] No products need description drafts.")
        return []

    results = []
    
    for row in rows:
        style = row["style"]
        title = row["title"] or ""
        tags = row["tags"] or ""
        vendor = row["vendor"] or ""
        old_desc = row["tdo_description"] or ""
        price = row["price"] or 0
        product_type = row["product_type"] or row["category_normalized"] or "apparel"

        log.info(f"[AIListingRewrite] Generating draft for {style}: {title}")

        system_prompt = f"""You are an expert fashion e-commerce copywriter for a premium dress brand.
Your task is to write a high-converting, SEO-friendly product description.

CRITICAL RULES:
1. Output MUST be plain HTML (no ```html blocks, no markdown wrappers, just the raw HTML).
2. The description MUST be at least 100 words.
3. Start with an engaging 2-3 sentence paragraph describing the dress.
4. Follow with an unordered list (<ul>) of 4-6 bullet points covering key features, fabric, fit, and care details.
5. Infer reasonable fabric/care details if not provided, based on the product type (e.g., formal dresses are usually dry clean only, sequin dresses need gentle care).
6. Tone: Elegant, sophisticated, yet persuasive.

PRODUCT DETAILS:
Title: {title}
Tags: {tags}
Vendor: {vendor}
Category: {product_type}
Price: ${price}
Current (Thin) Description: {old_desc}
"""

        try:
            response = chat_completion_with_fallback(
                model=getattr(settings, "OPENAI_MODEL_REWRITE", "gpt-4o"),
                operation="ai_listing_rewrite.generate_drafts",
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": "Write the HTML product description now."}
                ],
                temperature=0.7,
                max_tokens=800,
            )
            draft_html = response.choices[0].message.content.strip()
            
            # Clean up markdown formatting if the AI ignores instructions
            if draft_html.startswith("```html"):
                draft_html = draft_html[7:]
            if draft_html.endswith("```"):
                draft_html = draft_html[:-3]
            draft_html = draft_html.strip()

            with get_db() as conn:
                conn.execute("""
                    INSERT INTO ai_description_drafts (style, original_description, ai_generated_description, status)
                    VALUES (?, ?, ?, 'pending')
                    ON CONFLICT(style) DO UPDATE SET 
                        original_description=excluded.original_description,
                        ai_generated_description=excluded.ai_generated_description,
                        status='pending',
                        created_at=datetime('now')
                """, (style, old_desc, draft_html))
                conn.commit()
            
            results.append({
                "style": style,
                "title": title,
                "status": "success",
                "draft": draft_html
            })

        except Exception as e:
            log.error(f"[AIListingRewrite] Error generating draft for {style}: {e}")
            results.append({"style": style, "status": "error", "error": str(e)})

    return results

def get_pending_drafts() -> list[dict]:
    with get_db() as conn:
        rows = conn.execute("""
            SELECT d.id, d.style, v.title, d.original_description, d.ai_generated_description, d.created_at
            FROM ai_description_drafts d
            JOIN vendor_audit_data v ON d.style = v.style
            WHERE d.status = 'pending'
            ORDER BY d.created_at DESC
        """).fetchall()
    return [dict(r) for r in rows]

def approve_draft(draft_id: int) -> dict:
    """Mark draft as approved. Pushing to Shopify would be done here or in another service."""
    with get_db() as conn:
        conn.execute("UPDATE ai_description_drafts SET status = 'approved' WHERE id = ?", (draft_id,))
        conn.commit()
    return {"status": "success", "message": "Draft approved"}

def push_draft_to_shopify(draft_id: int) -> dict:
    """Push an approved draft to Shopify TDO store and update status to 'pushed'."""
    with get_db() as conn:
        row = conn.execute("""
            SELECT d.style, d.ai_generated_description, v.tdo_product_id 
            FROM ai_description_drafts d
            JOIN vendor_audit_data v ON d.style = v.style
            WHERE d.id = ?
        """, (draft_id,)).fetchone()
        
    if not row:
        return {"status": "error", "message": "Draft not found"}
        
    style = row["style"]
    new_desc = row["ai_generated_description"]
    product_id = row["tdo_product_id"]
    
    if not product_id:
        return {"status": "error", "message": f"No Shopify product ID for {style}"}

    try:
        from services.shopify_service import get_creds_with_valid_token
        creds = get_creds_with_valid_token("tdo")
        domain = creds["shop_domain"]
        version = creds.get("api_version", "2024-04")
        token = creds["access_token"]
        
        url = f"https://{domain}/admin/api/{version}/products/{product_id}.json"
        payload = {
            "product": {
                "id": product_id,
                "body_html": new_desc
            }
        }
        
        import requests
        resp = requests.put(url, json=payload, headers={"X-Shopify-Access-Token": token}, timeout=15)
        resp.raise_for_status()
        
        with get_db() as conn:
            conn.execute("UPDATE ai_description_drafts SET status = 'pushed' WHERE id = ?", (draft_id,))
            conn.commit()
            
        return {"status": "success", "message": "Description updated on Shopify"}
        
    except Exception as e:
        log.error(f"[AIListingRewrite] Error pushing to Shopify for {style}: {e}")
        return {"status": "error", "message": str(e)}

def reject_draft(draft_id: int) -> dict:
    with get_db() as conn:
        conn.execute("UPDATE ai_description_drafts SET status = 'rejected' WHERE id = ?", (draft_id,))
        conn.commit()
    return {"status": "success", "message": "Draft rejected"}
