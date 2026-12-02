# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations

import json
import os
import re
import sqlite3
from datetime import date, timedelta
from typing import Any
from urllib.parse import urlparse, urlencode

import requests

try:
    from redis_cache import cache_get, cache_set
    _REDIS = True
except Exception:
    _REDIS = False

from config import settings

GRAPH_URL = "https://graph.facebook.com/{version}/{account_id}/insights"
GRAPH_BASE_URL = "https://graph.facebook.com/{version}"
ACCESS_TOKEN = settings.META_ADS_ACCESS_TOKEN
ACCOUNT_ID = settings.META_ADS_ACCOUNT_ID
API_VERSION = settings.META_ADS_API_VERSION

CACHE_PREFIX = "meta_ads:"


def _account_id() -> str:
    account_id = (ACCOUNT_ID or "").strip()
    if account_id and not account_id.startswith("act_"):
        return f"act_{account_id}"
    return account_id


def _call_meta(
    endpoint: str,
    fields: str,
    params: dict | None = None,
    timeout: int = 30,
) -> list[dict]:
    url = GRAPH_URL.format(
        version=API_VERSION, account_id=_account_id()
    )
    p: dict[str, Any] = {
        "access_token": ACCESS_TOKEN,
        "fields": fields,
        "limit": 500,
    }
    if params:
        p.update(params)

    all_data = []
    while url:
        r = requests.get(url, params=p if "?" not in url else {}, timeout=timeout)
        body = r.json()
        if "error" in body:
            raise RuntimeError(f"Meta API: {body['error'].get('message', 'unknown')}")
        all_data.extend(body.get("data", []))
        url = body.get("paging", {}).get("next")
        p = {}
    return all_data


def _call_graph(path: str, params: dict | None = None) -> dict:
    url = f"{GRAPH_BASE_URL.format(version=API_VERSION)}/{path.lstrip('/')}"
    p: dict[str, Any] = {"access_token": ACCESS_TOKEN}
    if params:
        p.update(params)
    r = requests.get(url, params=p, timeout=30)
    body = r.json()
    if "error" in body:
        raise RuntimeError(f"Meta API: {body['error'].get('message', 'unknown')}")
    return body


def _post_graph(path: str, data: dict | None = None, files: dict | None = None, timeout: int = 60) -> dict:
    url = f"{GRAPH_BASE_URL.format(version=API_VERSION)}/{path.lstrip('/')}"
    payload: dict[str, Any] = {"access_token": ACCESS_TOKEN}
    if data:
        payload.update(data)
    r = requests.post(url, data=payload, files=files, timeout=timeout)
    body = r.json()
    if "error" in body:
        raise RuntimeError(f"Meta API: {body['error'].get('message', 'unknown')}")
    return body


def _read_graph_objects(object_ids: list[str], fields: str) -> dict[str, dict]:
    """Read objects through GET batch operations (root ids lookup was removed)."""
    result = {}
    for offset in range(0, len(object_ids), 50):
        chunk = object_ids[offset:offset + 50]
        batch = [{"method": "GET", "relative_url": f"{object_id}?{urlencode({'fields': fields})}"}
                 for object_id in chunk]
        response = requests.post(
            GRAPH_BASE_URL.format(version=API_VERSION),
            data={"access_token": ACCESS_TOKEN, "batch": json.dumps(batch)},
            timeout=60,
        )
        body = response.json()
        if not isinstance(body, list):
            raise RuntimeError("Meta object batch request failed")
        for object_id, item in zip(chunk, body):
            if not isinstance(item, dict) or item.get("code") != 200:
                continue
            try:
                payload = json.loads(item.get("body") or "{}")
            except (TypeError, ValueError):
                continue
            if isinstance(payload, dict) and "error" not in payload:
                result[object_id] = payload
    return result


def get_meta_ad_preview(ad_id: str, ad_format: str = "DESKTOP_FEED_STANDARD") -> dict:
    """
    Return Meta's rendered ad preview HTML for a single ad.

    This is the reliable view for dynamic/catalog creatives where the static
    creative image URL can be a valid but generic placeholder.
    """
    clean_ad_id = str(ad_id or "").strip()
    if not clean_ad_id:
        raise ValueError("ad_id is required")

    clean_format = str(ad_format or "DESKTOP_FEED_STANDARD").strip().upper()
    ck = f"meta_ad_preview:{clean_ad_id}:{clean_format}"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    body = _call_graph(
        f"{clean_ad_id}/previews",
        {
            "ad_format": clean_format,
        },
    )
    rows = body.get("data") or []
    html = ""
    if rows and isinstance(rows[0], dict):
        html = rows[0].get("body") or ""

    result = {
        "ad_id": clean_ad_id,
        "ad_format": clean_format,
        "html": html,
        "available": bool(html),
    }
    _cache_set(ck, result, 300)
    return result


def _connected_page_id() -> str:
    pages_res = _call_graph("me/accounts")
    pages = pages_res.get("data", [])
    if not pages:
        raise RuntimeError("No connected Facebook Pages found.")
    page_id = pages[0].get("id")
    if not page_id:
        raise RuntimeError("Connected Facebook Page is missing an id.")
    return str(page_id)


def get_meta_campaign_adset_options() -> dict:
    account_id = _account_id()
    campaigns_body = _call_graph(
        f"{account_id}/campaigns",
        {
            "fields": "id,name,effective_status,status,objective",
            "limit": 500,
        },
    )
    adsets_body = _call_graph(
        f"{account_id}/adsets",
        {
            "fields": "id,name,campaign_id,effective_status,status,daily_budget,lifetime_budget,targeting,promoted_object",
            "limit": 500,
        },
    )

    campaigns = []
    for campaign in campaigns_body.get("data", []) or []:
        campaigns.append({
            "id": str(campaign.get("id") or ""),
            "name": campaign.get("name") or "Untitled Campaign",
            "effective_status": campaign.get("effective_status") or campaign.get("status") or "UNKNOWN",
            "objective": campaign.get("objective") or "",
        })

    adsets = []
    for adset in adsets_body.get("data", []) or []:
        targeting = adset.get("targeting") or {}
        publisher_platforms = targeting.get("publisher_platforms") or []
        adsets.append({
            "id": str(adset.get("id") or ""),
            "name": adset.get("name") or "Untitled Ad Set",
            "campaign_id": str(adset.get("campaign_id") or ""),
            "effective_status": adset.get("effective_status") or adset.get("status") or "UNKNOWN",
            "daily_budget": adset.get("daily_budget") or "",
            "lifetime_budget": adset.get("lifetime_budget") or "",
            "publisher_platforms": publisher_platforms,
            "promoted_object": adset.get("promoted_object") or {},
        })

    return {"campaigns": campaigns, "adsets": adsets}


def create_paid_ad_in_existing_adset(
    *,
    adset_id: str,
    ad_name: str,
    file_path: str,
    media_type: str,
    destination_url: str,
    caption: str,
) -> dict:
    filename = os.path.basename(file_path)
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    full_local_path = os.path.join(base_dir, "uploads", filename)
    if not os.path.exists(full_local_path):
        raise FileNotFoundError(f"Local file not found: {full_local_path}")

    account_id = _account_id()
    page_id = _connected_page_id()
    creative_name = f"{ad_name} Creative"
    media_type_lc = str(media_type or "").lower()

    if media_type_lc == "video":
        with open(full_local_path, "rb") as media_file:
            video_body = _post_graph(
                f"{account_id}/advideos",
                files={"source": media_file},
                timeout=180,
            )
        video_id = video_body.get("id")
        if not video_id:
            raise RuntimeError("Meta video upload did not return a video id.")
        object_story_spec = {
            "page_id": page_id,
            "video_data": {
                "video_id": video_id,
                "message": caption,
                "title": ad_name,
                "call_to_action": {
                    "type": "SHOP_NOW",
                    "value": {"link": destination_url},
                },
            },
        }
        upload_result = {"video_id": video_id}
    else:
        with open(full_local_path, "rb") as media_file:
            image_body = _post_graph(
                f"{account_id}/adimages",
                files={"filename": media_file},
                timeout=90,
            )
        images = image_body.get("images") or {}
        image_payload = next(iter(images.values()), {}) if images else {}
        image_hash = image_payload.get("hash")
        if not image_hash:
            raise RuntimeError("Meta image upload did not return an image hash.")
        object_story_spec = {
            "page_id": page_id,
            "link_data": {
                "image_hash": image_hash,
                "link": destination_url,
                "message": caption,
                "call_to_action": {
                    "type": "SHOP_NOW",
                    "value": {"link": destination_url},
                },
            },
        }
        upload_result = {"image_hash": image_hash}

    creative_body = _post_graph(
        f"{account_id}/adcreatives",
        data={
            "name": creative_name,
            "object_story_spec": json.dumps(object_story_spec),
        },
    )
    creative_id = creative_body.get("id")
    if not creative_id:
        raise RuntimeError("Meta creative creation did not return a creative id.")

    ad_body = _post_graph(
        f"{account_id}/ads",
        data={
            "name": ad_name,
            "adset_id": adset_id,
            "creative": json.dumps({"creative_id": creative_id}),
            "status": "PAUSED",
        },
    )
    ad_id = ad_body.get("id")
    if not ad_id:
        raise RuntimeError("Meta ad creation did not return an ad id.")

    return {
        "status": "success",
        "ad_id": ad_id,
        "creative_id": creative_id,
        "adset_id": adset_id,
        "delivery_status": "PAUSED",
        "media_type": media_type_lc or "image",
        **upload_result,
    }


def activate_meta_ad(ad_id: str) -> dict:
    clean_ad_id = str(ad_id or "").strip()
    if not clean_ad_id:
        raise ValueError("Ad ID is required")
    body = _post_graph(clean_ad_id, data={"status": "ACTIVE"})
    return {
        "status": "success",
        "ad_id": clean_ad_id,
        "delivery_status": "ACTIVE",
        "meta_response": body,
    }


def _get_action(action_list: list[dict] | None, action_type: str) -> float:
    if not action_list:
        return 0.0
    for a in action_list:
        if a.get("action_type") == action_type:
            return float(a.get("value", 0))
    return 0.0


def _get_action_value(action_list: list[dict] | None, action_type: str) -> float:
    if not action_list:
        return 0.0
    for a in action_list:
        if a.get("action_type") == action_type:
            return float(a.get("value", 0))
    return 0.0


def _action_int(action_list: list[dict] | None, *action_types: str) -> int:
    for action_type in action_types:
        value = _get_action(action_list, action_type)
        if value:
            return int(value)
    return 0


def _first_landing_url(creative: dict) -> str:
    spec = creative.get("object_story_spec") or {}
    asset_spec = creative.get("asset_feed_spec") or {}

    candidates = [
        spec.get("link_data", {}).get("link"),
        spec.get("link_data", {}).get("call_to_action", {}).get("value", {}).get("link"),
        spec.get("video_data", {}).get("call_to_action", {}).get("value", {}).get("link"),
        spec.get("template_data", {}).get("link"),
    ]
    for item in asset_spec.get("link_urls", []) or []:
        candidates.extend([item.get("website_url"), item.get("url")])
    for url in candidates:
        if url:
            return str(url)
    return ""


def _creative_cta(creative: dict) -> str:
    spec = creative.get("object_story_spec") or {}
    candidates = [
        creative.get("call_to_action_type"),
        spec.get("link_data", {}).get("call_to_action", {}).get("type"),
        spec.get("video_data", {}).get("call_to_action", {}).get("type"),
    ]
    for cta in candidates:
        if cta:
            return str(cta)
    return ""


def _creative_format(creative: dict) -> str:
    spec = creative.get("object_story_spec") or {}
    link_data = spec.get("link_data") or {}
    asset_feed = creative.get("asset_feed_spec") or {}
    object_type = str(creative.get("object_type") or "").upper()

    child_attachments = link_data.get("child_attachments") or []
    asset_images = asset_feed.get("images") or []
    asset_videos = asset_feed.get("videos") or []

    if creative.get("video_id") or spec.get("video_data") or asset_videos:
        return "video"
    if object_type == "SHARE" and len(child_attachments) > 1:
        return "carousel"
    if len(child_attachments) > 1 or len(asset_images) > 1:
        return "carousel"
    if creative.get("image_url") or creative.get("thumbnail_url") or link_data.get("picture") or spec.get("photo_data") or asset_images:
        return "image"
    return "unknown"


def _unique_media_urls(urls: list[str]) -> list[str]:
    clean_urls: list[str] = []
    seen: set[str] = set()
    for url in urls:
        value = str(url or "").strip()
        if not value or value in seen or _is_meta_placeholder_image(value):
            continue
        seen.add(value)
        clean_urls.append(value)
    return clean_urls


def _is_meta_placeholder_image(url: str) -> bool:
    """Meta's catalog placeholder is a valid HTTP 200 image, not ad artwork."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    return (host == "fbcdn.net" or host.endswith(".fbcdn.net")) and parsed.path.endswith(
        "/75341531_494485104475166_2751028116179648512_n.png"
    )


def _fetch_product_set_media(product_set_ids: list[str]) -> dict[str, list[str]]:
    """Representative products from each creative's own set, never a random catalog."""
    from concurrent.futures import ThreadPoolExecutor

    def fetch(product_set_id):
        key = f"{CACHE_PREFIX}product_set_media:{product_set_id}"
        cached = _cache_get(key)
        if cached is not None:
            return product_set_id, cached
        try:
            body = _call_graph(f"{product_set_id}/products", {
                "fields": "image_url,additional_image_urls", "limit": 8,
            })
            urls = _unique_media_urls([
                url for product in body.get("data", [])
                for url in [product.get("image_url"), *(product.get("additional_image_urls") or [])]
            ])
            if urls:
                _cache_set(key, urls, 300)
            return product_set_id, urls
        except Exception:
            return product_set_id, []

    ids = sorted(set(filter(None, product_set_ids)))
    with ThreadPoolExecutor(max_workers=5) as pool:
        return dict(pool.map(fetch, ids))


def _creative_media_urls(creative: dict) -> list[str]:
    spec = creative.get("object_story_spec") or {}
    link_data = spec.get("link_data") or {}
    video_data = spec.get("video_data") or {}
    photo_data = spec.get("photo_data") or {}
    asset_feed = creative.get("asset_feed_spec") or {}

    candidates: list[str] = [
        creative.get("thumbnail_url") or "",
        creative.get("image_url") or "",
        link_data.get("picture") or "",
        link_data.get("image_url") or "",
        photo_data.get("url") or "",
        video_data.get("image_url") or "",
    ]

    template_data = spec.get("template_data") or {}
    candidates.extend([
        template_data.get("picture") or "",
        template_data.get("image_url") or "",
    ])

    for attachment in link_data.get("child_attachments") or []:
        if not isinstance(attachment, dict):
            continue
        candidates.extend([
            attachment.get("picture") or "",
            attachment.get("image_url") or "",
            attachment.get("thumbnail_url") or "",
        ])

    for image in asset_feed.get("images") or []:
        if not isinstance(image, dict):
            continue
        candidates.extend([
            image.get("url") or "",
            image.get("url_128") or "",
            image.get("thumbnail_url") or "",
        ])

    return _unique_media_urls(candidates)


def _first_nested_media_url(creative: dict) -> dict[str, str]:
    media_urls = _creative_media_urls(creative)
    if media_urls:
        return {"thumbnail_url": media_urls[0], "image_url": media_urls[0]}
    return {"thumbnail_url": "", "image_url": ""}


def _creative_image_hashes(creative: dict) -> list[str]:
    spec = creative.get("object_story_spec") or {}
    link_data = spec.get("link_data") or {}
    photo_data = spec.get("photo_data") or {}
    asset_feed = creative.get("asset_feed_spec") or {}
    hashes: list[str] = []

    for candidate in (
        creative.get("image_hash"),
        link_data.get("image_hash"),
        photo_data.get("image_hash"),
    ):
        if candidate:
            hashes.append(str(candidate))

    for attachment in link_data.get("child_attachments") or []:
        if isinstance(attachment, dict) and attachment.get("image_hash"):
            hashes.append(str(attachment["image_hash"]))

    for image in asset_feed.get("images") or []:
        if not isinstance(image, dict):
            continue
        for key in ("hash", "image_hash"):
            if image.get(key):
                hashes.append(str(image[key]))

    return list(dict.fromkeys(hashes))


def _fetch_ad_creatives(ad_ids: list[str]) -> dict[str, dict]:
    if not ad_ids:
        return {}
    fields = "creative{thumbnail_url,image_url,image_hash,product_set_id,video_id,object_type,object_story_spec,asset_feed_spec,call_to_action_type,effective_object_story_id,url_tags}"
    creative_map: dict[str, dict] = {}
    # Keep batches conservative to avoid very long Graph query strings.
    for i in range(0, len(ad_ids), 50):
        chunk = ad_ids[i:i + 50]
        try:
            body = _read_graph_objects(chunk, fields)
        except Exception as e:
            print(f"[Meta/Hierarchy] Creative fetch failed: {e}")
            continue
        for ad_id, payload in body.items():
            creative = payload.get("creative") or {}
            
            # Extract video_id with multiple fallback options
            video_id = creative.get("video_id") or ""
            if not video_id:
                oss = creative.get("object_story_spec") or {}
                vd = oss.get("video_data") or {}
                video_id = vd.get("video_id") or ""
            if not video_id:
                afs = creative.get("asset_feed_spec") or {}
                videos = afs.get("videos") or []
                for v in videos:
                    if v.get("video_id"):
                        video_id = v.get("video_id")
                        break

            media_urls = _first_nested_media_url(creative)
            all_media_urls = _creative_media_urls(creative)
            image_hashes = _creative_image_hashes(creative)
            
            creative_map[ad_id] = {
                "landing_page_url": _first_landing_url(creative),
                "thumbnail_url": media_urls["thumbnail_url"],
                "image_url": media_urls["image_url"],
                "media_urls": all_media_urls,
                "image_hashes": image_hashes,
                "video_id": video_id,
                "cta_type": _creative_cta(creative),
                "creative_format": _creative_format(creative),
                "story_id": creative.get("effective_object_story_id", ""),
                "url_tags": creative.get("url_tags", ""),
                "product_set_id": str(creative.get("product_set_id") or ""),
            }

    image_hashes = list({
        image_hash
        for creative in creative_map.values()
        for image_hash in creative.get("image_hashes", [])
        if image_hash
    })
    image_url_map: dict[str, str] = {}
    if image_hashes:
        account_id = _account_id()
        for i in range(0, len(image_hashes), 50):
            chunk = image_hashes[i:i + 50]
            try:
                body = _call_graph(
                    f"{account_id}/adimages",
                    {
                        "fields": "hash,url,url_128",
                        "hashes": json.dumps(chunk),
                        "limit": 500,
                    },
                )
                for image in body.get("data", []) or []:
                    image_hash = str(image.get("hash") or "")
                    image_url = image.get("url") or image.get("url_128") or ""
                    if image_hash and image_url:
                        image_url_map[image_hash] = image_url
            except Exception as e:
                print(f"[Meta/Hierarchy] Image hash URL fetch failed: {e}")

    for creative in creative_map.values():
        if creative.get("thumbnail_url"):
            continue
        for image_hash in creative.get("image_hashes", []):
            image_url = image_url_map.get(image_hash)
            if image_url:
                creative["thumbnail_url"] = image_url
                creative["image_url"] = image_url
                creative["media_urls"] = _unique_media_urls([image_url, *(creative.get("media_urls") or [])])
                break
            
    # Batch fetch video CDN source URLs
    video_ids = list({v["video_id"] for v in creative_map.values() if v.get("video_id")})
    video_url_map = {}
    if video_ids:
        for i in range(0, len(video_ids), 50):
            chunk = video_ids[i:i + 50]
            try:
                res = _read_graph_objects(chunk, "source,thumbnails")
                for vid, payload in res.items():
                    thumbnails = payload.get("thumbnails", {}).get("data", []) or []
                    thumb_url = ""
                    if thumbnails:
                        thumb_url = thumbnails[0].get("uri") or thumbnails[0].get("url") or ""
                    video_url_map[vid] = {
                        "source": payload.get("source") or "",
                        "thumbnail_url": thumb_url,
                    }
            except Exception as e:
                print(f"[Meta/Hierarchy] Video source fetch failed: {e}")

    # Map the fetched video source URLs back to creative entries
    for ad_id, c in creative_map.items():
        vid = c.get("video_id")
        video_info = video_url_map.get(vid) if vid else {}
        c["video_url"] = video_info.get("source", "") if isinstance(video_info, dict) else ""
        if isinstance(video_info, dict) and video_info.get("thumbnail_url") and not c.get("thumbnail_url"):
            c["thumbnail_url"] = video_info["thumbnail_url"]
            c["image_url"] = video_info["thumbnail_url"]
            c["media_urls"] = _unique_media_urls([video_info["thumbnail_url"], *(c.get("media_urls") or [])])

    catalog_media = _fetch_product_set_media([
        creative["product_set_id"] for creative in creative_map.values()
        if not creative.get("thumbnail_url") and creative.get("product_set_id")
    ])
    for creative in creative_map.values():
        urls = catalog_media.get(creative.get("product_set_id"), [])
        if not creative.get("thumbnail_url") and urls:
            creative.update(thumbnail_url=urls[0], image_url=urls[0],
                            media_urls=urls, thumbnail_source="catalog")
    return creative_map


def _story_media_urls(story: dict) -> list[str]:
    candidates = [
        story.get("full_picture") or "",
        story.get("picture") or "",
    ]
    attachments = story.get("attachments", {}).get("data", []) or []
    for attachment in attachments:
        if not isinstance(attachment, dict):
            continue
        media = attachment.get("media") or {}
        image = media.get("image") or {}
        candidates.extend([
            image.get("src") or "",
            attachment.get("picture") or "",
        ])
        for subattachment in attachment.get("subattachments", {}).get("data", []) or []:
            if not isinstance(subattachment, dict):
                continue
            sub_media = subattachment.get("media") or {}
            sub_image = sub_media.get("image") or {}
            candidates.extend([
                sub_image.get("src") or "",
                subattachment.get("picture") or "",
            ])
    return _unique_media_urls(candidates)


def _first_story_media_url(story: dict) -> str:
    media_urls = _story_media_urls(story)
    return media_urls[0] if media_urls else ""


def _product_image_for_landing_page(landing_page_url: str) -> str:
    if not landing_page_url:
        return ""
    try:
        path = urlparse(landing_page_url).path
        if "/products/" not in path:
            return ""
        handle = path.split("/products/", 1)[1].split("/", 1)[0].strip()
        if not handle:
            return ""

        pat1 = f"%/products/{handle}"
        pat2 = f"%/products/{handle}/"
        with sqlite3.connect(settings.DATA_DB_PATH, timeout=10.0) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                """
                SELECT image_url FROM dashboard
                WHERE image_url IS NOT NULL AND TRIM(image_url) != ''
                  AND (
                    tdo_store_link LIKE ? OR tdo_store_link LIKE ?
                    OR wdo_store_link LIKE ? OR wdo_store_link LIKE ?
                    OR kos_store_link LIKE ? OR kos_store_link LIKE ?
                    OR im_store_link LIKE ? OR im_store_link LIKE ?
                  )
                LIMIT 1
                """,
                (pat1, pat2, pat1, pat2, pat1, pat2, pat1, pat2),
            ).fetchone()
            if row and row["image_url"]:
                return str(row["image_url"])
    except Exception as e:
        print(f"[Meta/Gallery] Product image fallback failed for {landing_page_url}: {e}")
    return ""


def _fetch_adset_catalog_media(adset_ids: list[str], limit_per_set: int = 8) -> dict[str, list[str]]:
    """Fetch sample product images for dynamic/catalog ad sets when Meta exposes product set IDs."""
    clean_ids = [str(item or "").strip() for item in adset_ids if str(item or "").strip()]
    if not clean_ids:
        return {}

    promoted_by_adset: dict[str, dict] = {}
    for i in range(0, len(clean_ids), 50):
        chunk = clean_ids[i:i + 50]
        try:
            body = _read_graph_objects(chunk, "id,promoted_object")
            for adset_id, payload in body.items():
                promoted_by_adset[str(adset_id)] = payload.get("promoted_object") or {}
        except Exception as e:
            print(f"[Meta/Gallery] Ad set promoted object fetch failed: {e}")

    catalog_sources: dict[str, tuple[str, str]] = {}
    for promoted in promoted_by_adset.values():
        for key, source_type in (
            ("product_set_id", "product_set"),
            ("product_catalog_id", "catalog"),
            ("catalog_id", "catalog"),
        ):
            source_id = str(promoted.get(key) or "").strip()
            if source_id:
                catalog_sources[source_id] = (source_id, source_type)

    media_by_source: dict[str, list[str]] = {}
    for source_id, source_type in catalog_sources.values():
        path = f"{source_id}/products"
        try:
            body = _call_graph(
                path,
                {
                    "fields": "id,name,image_url,url,retailer_id,additional_image_urls",
                    "limit": limit_per_set,
                },
            )
            media_urls: list[str] = []
            for product in body.get("data", []) or []:
                media_urls.append(product.get("image_url") or "")
                additional = product.get("additional_image_urls") or []
                if isinstance(additional, list):
                    media_urls.extend(str(item or "") for item in additional[:3])
            media_by_source[source_id] = _unique_media_urls(media_urls)
        except Exception as e:
            print(f"[Meta/Gallery] Catalog media fetch failed for {source_type} {source_id}: {e}")

    result: dict[str, list[str]] = {}
    for adset_id, promoted in promoted_by_adset.items():
        media_urls: list[str] = []
        for key in ("product_set_id", "product_catalog_id", "catalog_id"):
            source_id = str(promoted.get(key) or "").strip()
            if source_id:
                media_urls.extend(media_by_source.get(source_id, []))
        result[adset_id] = _unique_media_urls(media_urls)
    return result


def _fetch_account_info() -> dict:
    """Fetch the ad account's name, currency and timezone for display.
    Never raises: on failure returns the id-only dict.
    """
    key = f"{CACHE_PREFIX}account:v1:{API_VERSION}:{_account_id()}"
    cached = _cache_get(key)
    if cached is not None:
        return cached
    info = {
        "id": _account_id().replace("act_", ""),
        "name": None,
        "currency": None,
        "timezone": None,
        "api_version": API_VERSION,
    }
    try:
        data = _call_graph(_account_id(), {"fields": "name,currency,timezone_name"})
        info["name"] = data.get("name")
        info["currency"] = data.get("currency")
        info["timezone"] = data.get("timezone_name")
        _cache_set(key, info, 3600)
    except Exception as e:
        print(f"[Meta] account info failed: {e}")
    return info


def _fetch_campaign_statuses_and_budgets() -> dict[str, dict]:
    """Fetch effective_status, daily_budget, lifetime_budget per campaign.
    Returns dict keyed by lowercase campaign name.
    Budget values are in dollars (Meta returns cents).
    """
    account_id = _account_id()
    url = f"https://graph.facebook.com/{API_VERSION}/{account_id}/campaigns"
    p: dict = {
        "access_token": ACCESS_TOKEN,
        "fields": "id,name,effective_status,daily_budget,lifetime_budget,budget_remaining",
        "limit": 500,
    }
    result: dict[str, dict] = {}
    try:
        all_data: list[dict] = []
        while url:
            r = requests.get(url, params=p if "?" not in url else {}, timeout=30)
            body = r.json()
            if "error" in body:
                print(f"[Meta] Campaign status fetch failed: {body['error'].get('message')}")
                return result
            all_data.extend(body.get("data", []))
            url = body.get("paging", {}).get("next") or ""
            p = {}
        for c in all_data:
            name = (c.get("name") or "").lower()
            if not name:
                continue
            db_raw = c.get("daily_budget") or "0"
            lb_raw = c.get("lifetime_budget") or "0"
            br_raw = c.get("budget_remaining") or "0"
            result[name] = {
                "id": c.get("id", ""),
                "effective_status": c.get("effective_status", "UNKNOWN"),
                "daily_budget": round(int(db_raw) / 100, 2) if int(db_raw) else 0.0,
                "lifetime_budget": round(int(lb_raw) / 100, 2) if int(lb_raw) else 0.0,
                "budget_remaining": round(int(br_raw) / 100, 2) if int(br_raw) else 0.0,
            }
    except Exception as e:
        print(f"[Meta] _fetch_campaign_statuses_and_budgets failed: {e}")
    return result


def _fetch_ad_statuses(ad_ids: list[str]) -> dict[str, dict]:
    """Fetch effective_status for a list of ad IDs via batch Graph API call."""
    if not ad_ids:
        return {}
    result: dict[str, dict] = {}
    for i in range(0, len(ad_ids), 50):
        chunk = ad_ids[i : i + 50]
        try:
            body = _read_graph_objects(chunk, "effective_status,name")
            for ad_id, data in body.items():
                if isinstance(data, dict):
                    result[ad_id] = {
                        "effective_status": data.get("effective_status", "UNKNOWN"),
                        "name": data.get("name", ""),
                    }
        except Exception as e:
            print(f"[Meta/AdsView] Status fetch failed for chunk: {e}")
    return result


def _fetch_adset_statuses(adset_ids: list[str]) -> dict[str, dict]:
    """Fetch effective_status and targeting for a list of adset IDs via batch Graph API call."""
    if not adset_ids:
        return {}
    result: dict[str, dict] = {}
    for i in range(0, len(adset_ids), 50):
        chunk = adset_ids[i : i + 50]
        try:
            body = _read_graph_objects(chunk, "effective_status,name,targeting")
            for adset_id, data in body.items():
                if isinstance(data, dict):
                    result[adset_id] = {
                        "effective_status": data.get("effective_status", "UNKNOWN"),
                        "name": data.get("name", ""),
                        "targeting": data.get("targeting", {}),
                    }
        except Exception as e:
            print(f"[Meta/AdSet] Status fetch failed for chunk: {e}")
    return result


def _extract_targeting_fingerprint(targeting: dict) -> dict:
    if not targeting:
        return {}
    
    # 1. Custom Audiences
    custom_audience_ids = set()
    custom_audiences = targeting.get("custom_audiences") or []
    for ca in custom_audiences:
        if isinstance(ca, dict) and "id" in ca:
            custom_audience_ids.add(str(ca["id"]))
            
    # 2. Lookalike Specs
    lookalike_seeds = set()
    lookalike_spec = targeting.get("lookalike_spec") or {}
    origins = lookalike_spec.get("origin") or []
    ratio = lookalike_spec.get("ratio")
    for o in origins:
        if isinstance(o, dict) and "id" in o:
            lookalike_seeds.add(f"{o['id']}_{ratio}")

    # 3. Interests & Behaviors
    interests = set()
    flexible_spec = targeting.get("flexible_spec") or []
    for spec in flexible_spec:
        for key in ["interests", "behaviors", "life_events", "campaign_targeting_categories"]:
            items = spec.get(key) or []
            for item in items:
                if isinstance(item, dict) and "id" in item:
                    interests.add(str(item["id"]))

    # 4. Demographics (Age, Gender, Countries)
    age_min = targeting.get("age_min")
    age_max = targeting.get("age_max")
    genders = tuple(sorted(targeting.get("genders") or []))
    countries = set()
    geo = targeting.get("geo_locations") or {}
    for country in geo.get("countries") or []:
        countries.add(str(country).upper())

    return {
        "custom_audience_ids": custom_audience_ids,
        "lookalike_seeds": lookalike_seeds,
        "interests": interests,
        "age_min": age_min,
        "age_max": age_max,
        "genders": genders,
        "countries": countries,
    }


def _check_audience_overlap(adset1: dict, adset2: dict) -> dict | None:
    fp1 = _extract_targeting_fingerprint(adset1.get("targeting") or {})
    fp2 = _extract_targeting_fingerprint(adset2.get("targeting") or {})
    
    if not fp1 or not fp2:
        return None
        
    # Check Custom Audience overlap
    shared_ca = fp1["custom_audience_ids"].intersection(fp2["custom_audience_ids"])
    if shared_ca:
        return {
            "type": "custom_audience",
            "detail": f"Targeting identical Custom Audience list(s): {len(shared_ca)} shared list(s)"
        }
        
    # Check Lookalike overlap
    shared_la = fp1["lookalike_seeds"].intersection(fp2["lookalike_seeds"])
    if shared_la:
        return {
            "type": "lookalike",
            "detail": "Targeting lookalikes built from identical seed audience(s)"
        }
        
    # Check Interest Jaccard overlap
    i1 = fp1["interests"]
    i2 = fp2["interests"]
    if i1 and i2:
        intersection = len(i1.intersection(i2))
        union = len(i1.union(i2))
        jaccard = intersection / union if union > 0 else 0.0
        if jaccard >= 0.70:
            return {
                "type": "interest",
                "detail": f"High interest overlap: {jaccard*100:.0f}% shared interests"
            }
            
    # Check Broad demographic collision
    is_broad1 = not fp1["custom_audience_ids"] and not fp1["lookalike_seeds"] and not fp1["interests"]
    is_broad2 = not fp2["custom_audience_ids"] and not fp2["lookalike_seeds"] and not fp2["interests"]
    if is_broad1 and is_broad2:
        same_genders = fp1["genders"] == fp2["genders"]
        same_countries = fp1["countries"] == fp2["countries"]
        age_min1 = fp1["age_min"] or 18
        age_max1 = fp1["age_max"] or 65
        age_min2 = fp2["age_min"] or 18
        age_max2 = fp2["age_max"] or 65
        shared_age_range = min(age_max1, age_max2) - max(age_min1, age_min2)
        if same_genders and same_countries and shared_age_range > 10:
            return {
                "type": "broad_collision",
                "detail": f"Identical broad target demographics (overlapping age range: {max(age_min1, age_min2)} - {min(age_max1, age_max2)})"
            }
            
    return None


def _cache_key(suffix: str, start: str, end: str) -> str:
    return f"{CACHE_PREFIX}{suffix}:{start}:{end}"


def _cache_get(key: str):
    if not _REDIS:
        return None
    try:
        v = cache_get(key)
        return json.loads(v) if isinstance(v, str) else v
    except Exception:
        return None


def _cache_set(key: str, data: Any, ttl: int):
    if not _REDIS:
        return
    try:
        cache_set(key, json.dumps(data, default=str), ttl=ttl)
    except Exception:
        pass


def _norm_campaign_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (name or "").lower())


# ── Overview ──────────────────────────────────────────────

def get_overview(start: str, end: str) -> dict:
    ck = _cache_key("overview", start, end)
    cached = _cache_get(ck)
    if cached:
        return cached

    from concurrent.futures import ThreadPoolExecutor

    # Run Meta overview, campaign-level gender breakdown, status/budget, and account info in parallel
    with ThreadPoolExecutor(max_workers=4) as pool:
        f_raw = pool.submit(
            _call_meta,
            ACCOUNT_ID,
            "campaign_id,campaign_name,spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,actions,action_values",
            {"level": "campaign", "time_range": f'{{"since":"{start}","until":"{end}"}}'},
        )
        f_demo = pool.submit(
            _call_meta,
            ACCOUNT_ID,
            "campaign_name,spend,actions",
            {"level": "campaign", "time_range": f'{{"since":"{start}","until":"{end}"}}', "breakdowns": "age,gender"},
        )
        f_status = pool.submit(_fetch_campaign_statuses_and_budgets)
        f_account = pool.submit(_fetch_account_info)

    raw = f_raw.result()
    demo_raw = f_demo.result()
    status_map = f_status.result()

    # Aggregate gender and age splits per campaign
    demo_map = {}
    for r in demo_raw:
        cname = r.get("campaign_name", "")
        if not cname:
            continue
        cname_lower = cname.lower()
        gender = r.get("gender", "unknown")
        age = r.get("age", "unknown")
        spend = float(r.get("spend", 0))
        purchases = int(_get_action(r.get("actions"), "purchase"))

        if cname_lower not in demo_map:
            demo_map[cname_lower] = {
                "female": {"spend": 0.0, "purchases": 0},
                "male": {"spend": 0.0, "purchases": 0},
                "other": {"spend": 0.0, "purchases": 0},
                "age_groups": {}
            }

        category = "other"
        if gender == "female":
            category = "female"
        elif gender == "male":
            category = "male"

        demo_map[cname_lower][category]["spend"] += spend
        demo_map[cname_lower][category]["purchases"] += purchases

        if age not in demo_map[cname_lower]["age_groups"]:
            demo_map[cname_lower]["age_groups"][age] = {"spend": 0.0, "purchases": 0}
        demo_map[cname_lower]["age_groups"][age]["spend"] += spend
        demo_map[cname_lower]["age_groups"][age]["purchases"] += purchases

    total_spend = 0.0
    total_impressions = 0
    total_clicks = 0
    total_reach = 0
    total_purchases = 0
    total_purchase_value = 0.0
    total_atc = 0
    total_view_content = 0

    campaigns = []
    for c in raw:
        cname = c.get("campaign_name", "")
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

        if status not in ["ACTIVE", "PAUSED", "IN_PROCESS", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]:
            continue

        spend = float(c.get("spend", 0))
        impressions = int(c.get("impressions", 0))
        clicks = int(c.get("clicks", 0))
        reach = int(c.get("reach", 0))
        purchases = int(_get_action(c.get("actions"), "purchase"))
        purchase_value = _get_action_value(c.get("action_values"), "purchase")
        atc = int(_get_action(c.get("actions"), "add_to_cart"))
        vc = int(_get_action(c.get("actions"), "view_content"))
        ctr = float(c.get("ctr", 0))
        cpc_val = float(c.get("cpc", 0))
        cpm_val = float(c.get("cpm", 0))
        freq = float(c.get("frequency", 0))

        total_spend += spend
        total_impressions += impressions
        total_clicks += clicks
        total_reach += reach
        total_purchases += purchases
        total_purchase_value += purchase_value
        total_atc += atc
        total_view_content += vc

        cname = c.get("campaign_name", "")
        cname_lower = cname.lower()
        demo_data = demo_map.get(cname_lower, {
            "female": {"spend": 0.0, "purchases": 0},
            "male": {"spend": 0.0, "purchases": 0},
            "other": {"spend": 0.0, "purchases": 0},
            "age_groups": {}
        })

        # Round spend in demo data
        for k in demo_data:
            if k == "age_groups":
                for age_grp in demo_data[k]:
                    demo_data[k][age_grp]["spend"] = round(demo_data[k][age_grp]["spend"], 2)
            else:
                demo_data[k]["spend"] = round(demo_data[k]["spend"], 2)

        campaign_id = c.get("campaign_id") or status_map.get(cname_lower, {}).get("id") or ""
        campaigns.append({
            "name": cname,
            "id": campaign_id,
            "account_id": _account_id().replace("act_", ""),
            "spend": round(spend, 2),
            "impressions": impressions,
            "clicks": clicks,
            "reach": reach,
            "ctr": round(ctr, 2),
            "cpc": round(cpc_val, 2),
            "cpm": round(cpm_val, 2),
            "frequency": round(freq, 1),
            "purchases": purchases,
            "purchase_value": round(purchase_value, 2),
            "roas": round(purchase_value / spend, 2) if spend else 0,
            "add_to_cart": atc,
            "view_content": vc,
            "demographics": demo_data,
            "effective_status": status_map.get(cname_lower, {}).get("effective_status", "UNKNOWN"),
            "daily_budget": status_map.get(cname_lower, {}).get("daily_budget", 0.0),
            "lifetime_budget": status_map.get(cname_lower, {}).get("lifetime_budget", 0.0),
            "budget_remaining": status_map.get(cname_lower, {}).get("budget_remaining", 0.0),
        })

    result = {
        "total_spend": round(total_spend, 2),
        "total_impressions": total_impressions,
        "total_clicks": total_clicks,
        "total_reach": total_reach,
        "total_purchases": total_purchases,
        "total_purchase_value": round(total_purchase_value, 2),
        "total_add_to_cart": total_atc,
        "total_view_content": total_view_content,
        "overall_ctr": round((total_clicks / total_impressions * 100) if total_impressions else 0, 2),
        "overall_cpc": round(total_spend / total_clicks, 2) if total_clicks else 0,
        "overall_cpm": round(total_spend / total_impressions * 1000, 2) if total_impressions else 0,
        "overall_cpa": round(total_spend / total_purchases, 2) if total_purchases else 0,
        "overall_roas": round(total_purchase_value / total_spend, 2) if total_spend else 0,
        "campaign_count": len(raw),
        "campaigns": campaigns,
        "account": f_account.result(),
    }

    _cache_set(ck, result, 300)
    return result
