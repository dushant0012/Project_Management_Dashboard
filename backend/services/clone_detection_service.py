"""
Clone Detection Service — detects phishing sites, copied stores, and typosquatting domains.
Implements all 8 detection methods from the spec:
  1. Text Similarity Detection (homepage, products, collections, about)
  2. Product Description Theft Detection
  3. Product Image Theft Detection (perceptual hashing)
  4. Logo Copy Detection
  5. Phishing Domain Detection (typosquatting + DNS)
  6. Website Structure Similarity
  7. Screenshot Similarity Detection (Playwright)
  8. Brand Name Monitoring (SerpAPI)
"""
import re
import socket
import json
import io
import hashlib
import httpx
from difflib import SequenceMatcher
from bs4 import BeautifulSoup
from PIL import Image
from imagehash import phash
from urllib.parse import urljoin, urlparse
from database import get_db
from config import settings

STORE_DOMAIN = "thedressoutlet.com"
STORE_LABELS = {"tdo": "thedressoutlet.com", "wdo": "wholesaledressoutlet.com", "kos": "discountdresses.com", "im": "immediateapparel.com"}

# Weights from the spec
WEIGHTS = {
    "logo": 40,
    "image": 30,
    "screenshot": 25,
    "text": 20,
    "domain": 20,
    "structure": 15,
}
# Brand keywords per store for phishing domain detection
BRAND_KEYWORD_PATTERNS = {
    "tdo": ["the", "dress", "outlet"],
    "wdo": ["wholesale", "dress", "outlet"],
    "kos": ["discount", "dress"],
    "im": ["immediate", "apparel"],
}


def store_domain_brand(domain: str) -> str:
    """Return the store brand key for a given domain."""
    reverse = {v: k for k, v in STORE_LABELS.items()}
    return reverse.get(domain, "tdo")


def _split_domain_words(domain_part: str) -> list[str]:
    """Split concatenated domain words heuristically (e.g. 'thedressoutlet' -> ['the','dress','outlet'])."""
    known = ["the", "dress", "outlet", "wholesale", "discount", "immediate", "apparel", "shop", "store", "online", "official"]
    remaining = domain_part.lower()
    found = []
    while remaining:
        matched = False
        for kw in sorted(known, key=len, reverse=True):
            if remaining.startswith(kw):
                found.append(kw)
                remaining = remaining[len(kw):]
                matched = True
                break
        if not matched:
            found.append(remaining)
            break
    return found


WEIGHT_TOTAL = sum(WEIGHTS.values())

# ── HELPERS ────────────────────────────────────────────────

_FETCH_TIMEOUT = 20
_SCAN_FETCH_TIMEOUT = 8

def _fetch(url: str, timeout: int = 20) -> httpx.Response | None:
    try:
        return httpx.get(url, timeout=timeout, follow_redirects=True,
                         headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"})
    except Exception:
        return None

def _fetch_scan(url: str) -> httpx.Response | None:
    """Short timeout for bulk scan fetches."""
    return _fetch(url, timeout=_SCAN_FETCH_TIMEOUT)

def _strip_html(html: str) -> str:
    text = re.sub(r"<script[^>]*>.*?</script>", "", html, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"<style[^>]*>.*?</style>", "", text, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text

def _fix_url(src: str, base_domain: str) -> str:
    """Fix protocol-relative URLs (//example.com/...) and relative paths."""
    if not src:
        return ""
    if src.startswith("//"):
        return "https:" + src
    return urljoin(f"https://{base_domain}", src)

def _soup(url: str) -> BeautifulSoup | None:
    resp = _fetch(url)
    if resp and resp.status_code == 200:
        # Suppress XMLParsedAsHTMLWarning for sitemap/xml responses
        import warnings
        from bs4 import XMLParsedAsHTMLWarning
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)
            return BeautifulSoup(resp.text, "html.parser")
    return None

def dns_resolves(domain: str) -> bool:
    try:
        socket.getaddrinfo(domain, 80, socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
        return True
    except socket.gaierror:
        return False


def _resolved_ip(domain_or_url: str) -> str:
    try:
        parsed = urlparse(domain_or_url if domain_or_url.startswith("http") else f"https://{domain_or_url}")
        host = parsed.hostname or domain_or_url
        return socket.gethostbyname(host)
    except Exception:
        return ""


def _phishing_evidence(url_or_domain: str, discovery_source: str, extra: dict | None = None) -> dict:
    """Collect page-level evidence shown in clone/phishing expanded rows."""
    extra = extra or {}
    target_url = url_or_domain if url_or_domain.startswith("http") else f"https://{url_or_domain}"
    try:
        from services.captcha_check_service import fetch_page_security_details
        page_details = fetch_page_security_details(target_url, use_browser=False, timeout=8)
    except Exception as exc:
        page_details = {"fetch_error": str(exc), "final_url": target_url, "status_code": None}

    evidence = {
        "discovery_source": discovery_source,
        "final_url": page_details.get("final_url") or target_url,
        "status_code": page_details.get("status_code"),
        "resolved_ip": _resolved_ip(page_details.get("final_url") or target_url),
        "page_title": page_details.get("page_title", ""),
        "meta_description": page_details.get("meta_description", ""),
        "captcha_present": bool(page_details.get("captcha_present")),
        "captcha_provider": page_details.get("captcha_provider", ""),
        "captcha_evidence": page_details.get("captcha_evidence", ""),
        "login_form_found": bool(page_details.get("login_form_found")),
        "email_field_found": bool(page_details.get("email_field_found")),
        "payment_form_found": bool(page_details.get("payment_form_found")),
        "fetch_error": page_details.get("fetch_error", ""),
    }
    evidence.update(extra)
    return evidence


def _matched_reasons(text_match: int = 0, image_match: int = 0, logo_match: int = 0,
                     screenshot_similarity: int = 0, domain_similarity: int = 0,
                     structure_similarity: int = 0, evidence: dict | None = None) -> list[str]:
    evidence = evidence or {}
    reasons = []
    if domain_similarity >= 75:
        reasons.append(f"Domain similarity {domain_similarity}%")
    elif domain_similarity >= 50:
        reasons.append(f"Similar domain {domain_similarity}%")
    if logo_match >= 80:
        reasons.append(f"Logo match {logo_match}%")
    if image_match >= 80:
        reasons.append(f"Product image match {image_match}%")
    if text_match >= 50:
        reasons.append(f"Text/content match {text_match}%")
    elif text_match >= 30:
        reasons.append(f"Meaningful content match {text_match}%")
    if screenshot_similarity >= 70:
        reasons.append(f"Screenshot similarity {screenshot_similarity}%")
    if structure_similarity >= 60:
        reasons.append(f"Site structure similarity {structure_similarity}%")
    if evidence.get("login_form_found"):
        reasons.append("Login form found")
    if evidence.get("payment_form_found"):
        reasons.append("Payment/checkout indicators found")
    if evidence.get("captcha_present"):
        provider = evidence.get("captcha_provider") or "bot protection"
        reasons.append(f"CAPTCHA/bot protection found: {provider}")
    brand_use = evidence.get("brand_use")
    if brand_use:
        reasons.append(f"Brand use classified as {brand_use.replace('_', ' ')}")
    return reasons

# ── 1. TEXT SIMILARITY DETECTION ──────────────────────────

def _resolve_domain(domain: str) -> str:
    """Try www-prefixed domain if base domain fails."""
    if "." not in domain:
        return domain  # can't resolve without TLD
    base = f"https://{domain}"
    if _fetch(base, timeout=5):
        return domain
    www = f"www.{domain}"
    if _fetch(f"https://{www}", timeout=5):
        return www
    return domain

def _get_product_urls_from_sitemap(base_url: str, max_urls: int = 20) -> list[str]:
    """Extract product URLs from sitemap, handling sitemap indexes."""
    soup = _soup(f"{base_url}/sitemap.xml")
    if not soup:
        return []

    # Check if it's a sitemap index
    if soup.find("sitemapindex"):
        urls = []
        for sm in soup.find_all("sitemap"):
            loc_tag = sm.find("loc")
            if loc_tag:
                child_soup = _soup(loc_tag.text)
                if child_soup:
                    for url_tag in child_soup.find_all("url"):
                        loc = url_tag.find("loc")
                        if loc and "/products/" in loc.text:
                            urls.append(loc.text)
                            if len(urls) >= max_urls:
                                return urls
        return urls
    else:
        return [loc.text for loc in soup.find_all("loc") if "/products/" in loc.text][:max_urls]

def _crawl_merchant_text(domain: str) -> dict:
    """Extract text from homepage, product pages, collections, about us."""
    texts = {}
    base = f"https://{_resolve_domain(domain)}"

    # Homepage
    soup = _soup(base)
    if soup:
        texts["homepage"] = _strip_html(str(soup))

    # Collection / category pages (Shopify uses /collections)
    soup_c = _soup(f"{base}/collections")
    if soup_c:
        texts["collections"] = _strip_html(str(soup_c))

    # About Us
    for path in ["/pages/about-us", "/pages/about", "/about"]:
        soup_a = _soup(f"{base}{path}")
        if soup_a:
            texts["about"] = _strip_html(str(soup_a))
            break

    # Product descriptions — get from sitemap
    product_texts = []
    product_urls = _get_product_urls_from_sitemap(base, max_urls=10)
    for pu in product_urls:
        soup_p = _soup(pu)
        if soup_p:
            product_texts.append(_strip_html(str(soup_p)))
    texts["products"] = " ".join(product_texts)

    return texts

def _compare_texts(real: dict, candidate_text: str) -> int:
    """Compare real site texts against candidate using multi-strategy matching.

    Strategy 1: Exact sentence matching (finds copied content)
    Strategy 2: Fuzzy partial-ratio matching (finds near-identical paragraphs)
    Strategy 3: Brand keyword + product-term overlap (catches same-niche stores)
    Returns best score across all strategies.
    """
    from difflib import SequenceMatcher
    best = 0
    cand_lower = candidate_text.lower()

    for key in ["homepage", "products", "collections", "about"]:
        rt = real.get(key, "")
        if not rt:
            continue
        rt_lower = rt.lower()

        # Strategy 1: Exact sentence matching
        real_sentences = set()
        for s in rt.replace("!", ".").replace("?", ".").split("."):
            s = s.strip()
            if 20 <= len(s) <= 200:
                real_sentences.add(s.lower())

        if real_sentences:
            exact_matches = sum(1 for s in real_sentences if s in cand_lower)
            if exact_matches:
                score = int((exact_matches / len(real_sentences)) * 100)
                best = max(best, score)

            # Strategy 2: Fuzzy matching on samples (max 30 sentences for speed)
            fuzzy_matches = 0
            sample = list(real_sentences)[:30]
            for s in sample:
                if len(s) < 30:
                    continue
                # Check if any 80-char window in candidate is similar
                ratio = SequenceMatcher(None, s, cand_lower[:len(s)+20]).ratio()
                if ratio >= 0.80:
                    fuzzy_matches += 1
            if fuzzy_matches:
                score = int((fuzzy_matches / max(len(sample), 1)) * 80)  # cap at 80 for fuzzy
                best = max(best, score)

    # Strategy 3: Important product/brand keyword overlap
    # Checks if candidate is in the same product niche (dress/formal/prom etc.)
    brand_keywords = [
        "formal dress", "prom dress", "evening gown", "bridesmaid",
        "plus size dress", "cocktail dress", "homecoming", "quinceanera",
        "the dress outlet", "thedressoutlet", "dress outlet",
    ]
    kw_hits = sum(1 for kw in brand_keywords if kw in cand_lower)
    if kw_hits >= 5:
        # High overlap — same niche or copying brand
        kw_score = min(60, kw_hits * 8)
        best = max(best, kw_score)
    elif kw_hits >= 2:
        kw_score = min(30, kw_hits * 8)
        best = max(best, kw_score)

    return min(100, best)

# ── 2. PRODUCT DESCRIPTION THEFT DETECTION ────────────────

def _crawl_product_data(domain: str) -> dict:
    """Extract product titles, descriptions, and metadata from the store."""
    data = {"titles": [], "descriptions": [], "metadata": []}
    base = f"https://{_resolve_domain(domain)}"
    urls = _get_product_urls_from_sitemap(base, max_urls=30)
    for pu in urls:
        soup_p = _soup(pu)
        if not soup_p:
            continue

        # Product title
        title_tag = soup_p.find("title")
        if title_tag:
            data["titles"].append(title_tag.get_text(strip=True))

        h1 = soup_p.find("h1")
        if h1:
            txt = h1.get_text(strip=True)
            if txt and len(txt) > 5:
                data["titles"].append(txt)

        # Product description (meta description)
        for meta in soup_p.find_all("meta", attrs={"name": "description"}):
            if meta.get("content"):
                data["descriptions"].append(meta["content"])

        # Product description (div content)
        for div in soup_p.find_all(["div", "p"], class_=re.compile(r"desc|product|info", re.I)):
            txt = div.get_text(strip=True)
            if len(txt) > 50:
                data["descriptions"].append(txt)

        # Product metadata (price, SKU)
        for el in soup_p.find_all(["span", "div", "meta"], class_=re.compile(r"price|sku|meta", re.I)):
            txt = el.get("content") or el.get_text(strip=True)
            if txt and len(txt) > 3:
                data["metadata"].append(txt)

        for el in soup_p.find_all("meta", attrs={"property": re.compile(r"price|sku", re.I)}):
            if el.get("content"):
                data["metadata"].append(el["content"])

    return data

def _compare_product_theft(real_data: dict, candidate_html: str) -> dict:
    """Compare product titles, descriptions, metadata. Returns match scores and theft type."""
    result = {
        "title_match": 0,
        "description_match": 0,
        "metadata_match": 0,
        "overall_score": 0,
        "theft_type": "none",
    }

    if not real_data["titles"] and not real_data["descriptions"]:
        return result

    # Compare product titles (exact + near-identical)
    title_matches = 0
    for t in real_data["titles"]:
        clean = t[:120]
        if clean in candidate_html:
            title_matches += 1
            continue
        # Near-identical check
        for sentence in clean.split(","):
            s = sentence.strip()
            if len(s) > 15 and s in candidate_html:
                title_matches += 1
                break
    result["title_match"] = int((title_matches / max(len(real_data["titles"]), 1)) * 100)

    # Compare product descriptions (exact + near-identical)
    desc_matches = 0
    near_matches = 0
    for d in real_data["descriptions"]:
        if d[:120] in candidate_html:
            desc_matches += 1
        elif d[:80] in candidate_html:
            near_matches += 1
        else:
            # SequenceMatcher for near-identical
            s = SequenceMatcher(None, d[:200], candidate_html[:200]).ratio()
            if s > 0.85:
                near_matches += 1
    total_desc = max(len(real_data["descriptions"]), 1)
    result["description_match"] = int(((desc_matches + near_matches * 0.7) / total_desc) * 100)

    # Compare metadata
    meta_matches = 0
    for m in real_data["metadata"]:
        if m in candidate_html:
            meta_matches += 1
    result["metadata_match"] = int((meta_matches / max(len(real_data["metadata"]), 1)) * 100)

    # Overall score: weighted average of all three
    result["overall_score"] = int(
        result["title_match"] * 0.3 +
        result["description_match"] * 0.5 +
        result["metadata_match"] * 0.2
    )

    # Theft type classification per spec
    if result["overall_score"] >= 90:
        result["theft_type"] = "large_scale_duplication"
    elif result["overall_score"] >= 70:
        result["theft_type"] = "near_identical_copy"
    elif result["overall_score"] >= 40:
        result["theft_type"] = "exact_description_matches"
    else:
        result["theft_type"] = "none"

    return result

# ── 3. PRODUCT IMAGE THEFT DETECTION (perceptual hashing) ──

def _download_image(url: str) -> Image.Image | None:
    resp = _fetch(url, timeout=10)
    if resp and resp.status_code == 200:
        try:
            return Image.open(io.BytesIO(resp.content))
        except Exception:
            return None
    return None

def _prepare_image_for_hash(img: Image.Image) -> Image.Image:
    """Prepare image for perceptual hashing.

    Handles RGBA/transparent logos (e.g. white logo on transparent background).
    Composites onto a dark background so the shape is preserved and doesn't
    hash to all-zeros when the logo is light-colored on transparency.
    """
    if img.mode == 'RGBA':
        # Check if compositing on white gives a blank (all-white) image
        # which would produce a zero hash — use dark bg instead
        bg_dark = Image.new('RGB', img.size, (30, 30, 30))
        bg_dark.paste(img, mask=img.split()[3])  # use alpha as mask
        bg_white = Image.new('RGB', img.size, (255, 255, 255))
        bg_white.paste(img, mask=img.split()[3])
        # Pick whichever background gives more variance (non-blank)
        import statistics
        dark_pixels = list(bg_dark.convert('L').getdata())
        white_pixels = list(bg_white.convert('L').getdata())
        dark_var = statistics.variance(dark_pixels) if len(dark_pixels) > 1 else 0
        white_var = statistics.variance(white_pixels) if len(white_pixels) > 1 else 0
        return bg_dark if dark_var >= white_var else bg_white
    elif img.mode in ('P', 'LA', 'L'):
        return img.convert('RGB')
    elif img.mode != 'RGB':
        return img.convert('RGB')
    return img

def _crawl_product_images(domain: str) -> list[str]:
    """Get product image URLs from the store."""
    img_urls = set()
    base = f"https://{_resolve_domain(domain)}"
    urls = _get_product_urls_from_sitemap(base, max_urls=15)
    for pu in urls:
        soup_p = _soup(pu)
        if soup_p:
            for img in soup_p.find_all("img"):
                src = img.get("src") or img.get("data-src") or img.get("srcset", "").split(",")[0].split(" ")[0] or ""
                if src and ("product" in src.lower() or "/cdn/shop" in src):
                    img_urls.add(urljoin(pu, src))
    return list(img_urls)

def _image_hashes(urls: list[str]) -> list:
    """Download images and return perceptual hashes."""
    hashes = []
    for url in urls[:30]:
        img = _download_image(url)
        if img:
            try:
                img = _prepare_image_for_hash(img)
                h = str(phash(img))
                if h != '0000000000000000':
                    hashes.append(h)
            except Exception:
                pass
    return hashes

def _phash_diff(h1: str, h2: str) -> int:
    """Hamming distance between two phash hex strings."""
    from imagehash import hex_to_hash
    try:
        return hex_to_hash(h1) - hex_to_hash(h2)
    except Exception:
        return 64

def _compare_images(real_hashes: list, candidate_hashes: list) -> int:
    """Compare images using perceptual hash diff.
    
    Returns average similarity % across all real images.
    Detects identical images (diff=0), resized/cropped (diff≤5), slightly edited (diff≤15).
    
    Per spec risk levels:
      95%+  High    — identical or near-identical
      80-95% Medium — resized, cropped
      <80%  Low     — edited or different
    """
    if not real_hashes or not candidate_hashes:
        return 0
    total_similarity = 0
    for rh in real_hashes:
        best_diff = 64  # max possible diff
        for ch in candidate_hashes:
            diff = _phash_diff(rh, ch)
            best_diff = min(best_diff, diff)
        # Convert diff to similarity: 0 diff = 100%, 64 diff = 0%
        similarity = max(0, 100 - int((best_diff / 64) * 100))
        total_similarity += similarity
    return int(total_similarity / len(real_hashes))

# ── 4. LOGO COPY DETECTION ─────────────────────────────

def _extract_logo_url(domain: str) -> str | None:
    """Find logo image URL from the website.
    
    Handles:
    - Protocol-relative URLs (//cdn.shopify.com/...)
    - img[class*=logo], img[alt*=logo], img[src*=logo]
    - Open Graph og:image fallback (most reliable for Shopify stores)
    - data-src lazy-loaded logos
    - favicon as last resort
    """
    resp = _fetch(f"https://{domain}")
    if not resp or resp.status_code != 200:
        return None

    import warnings
    from bs4 import XMLParsedAsHTMLWarning
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)
        soup = BeautifulSoup(resp.text, "html.parser")

    def _resolve(src: str) -> str:
        return _fix_url(src, domain)

    # 1. Direct logo selectors (class, id, alt, src containing 'logo')
    selectors = [
        "img[class*=logo]", "img[id*=logo]", "a[class*=logo] img",
        "img[alt*=logo]", "img[alt*=Logo]", "img[src*=logo]",
        ".logo img", "#logo img",
    ]
    for sel in selectors:
        tag = soup.select_one(sel)
        if tag:
            src = tag.get("src") or tag.get("data-src") or tag.get("data-srcset", "").split(",")[0].split(" ")[0] or ""
            if src and not src.strip().startswith("data:"):
                return _resolve(src.strip())

    # 2. Header/nav area img (any image in the header section)
    header = (soup.find("header") or
              soup.find("div", class_=re.compile(r"header", re.I)) or
              soup.find("div", id=re.compile(r"header", re.I)))
    if header:
        for img in header.find_all("img"):
            src = img.get("src") or img.get("data-src") or ""
            if src and not src.strip().startswith("data:"):
                return _resolve(src.strip())

    # 3. Open Graph og:image (very reliable — set explicitly by merchants)
    og = soup.find("meta", property="og:image") or soup.find("meta", attrs={"name": "og:image"})
    if og and og.get("content"):
        return _resolve(og["content"])

    # 4. apple-touch-icon / favicon as last resort
    for link in soup.find_all("link", rel=re.compile(r"apple-touch-icon", re.I)):
        href = link.get("href", "")
        if href:
            return _resolve(href)

    return None

def _is_null_hash(h: str | None) -> bool:
    """Check if hash is all zeros (no real image found)."""
    return h is None or h == "0000000000000000"

def _logo_hash(domain: str) -> str | None:
    url = _extract_logo_url(domain)
    if url:
        img = _download_image(url)
        if img:
            try:
                img = _prepare_image_for_hash(img)
                h = str(phash(img))
                return None if _is_null_hash(h) else h
            except Exception:
                pass
    return None

def _compare_logos(real_hash: str | None, candidate_hash: str | None) -> int:
    """Compare logo hashes using perceptual hash diff.
    
    Returns similarity % using graduated scale.
    Detects exact matches (diff=0), resized (diff≤5), color-adjusted (diff≤10), modified (diff≤15).
    
    Per spec risk levels:
      95%+  High    — identical or resized logos
      80-95% Medium — color-adjusted logos
      <80%  Low     — slightly modified logos
    """
    if _is_null_hash(real_hash) or _is_null_hash(candidate_hash):
        return 0
    diff = _phash_diff(real_hash, candidate_hash)
    # Convert diff to similarity: 0 diff = 100%, 64 diff = 0%
    return max(0, 100 - int((diff / 64) * 100))

# ── 5. PHISHING DOMAIN DETECTION ──────────────────────────

def generate_typosquat_variants(domain: str) -> list[str]:
    base, tld = domain.rsplit(".", 1)
    variants = set()

    # ── TLD swaps ───────────────────────────────────────────
    for ext in ["com", "net", "org", "co", "io", "shop", "store", "online",
                "us", "info", "biz", "me", "xyz", "app", "uk", "ca", "au"]:
        if ext != tld:
            variants.add(f"{base}.{ext}")

    # ── Character substitutions (typosquatting) ─────────────
    variants.add(base.replace("e", "3") + "." + tld)
    variants.add(base.replace("o", "0") + "." + tld)
    variants.add(base.replace("s", "5") + "." + tld)
    variants.add(base.replace("i", "1") + "." + tld)
    variants.add(base.replace("a", "@").replace("@", "a") + "." + tld)  # no-op but safe

    # ── Word manipulations ──────────────────────────────────
    variants.add(base.replace("the", "the-") + "." + tld)
    variants.add(base.replace("the", "") + "." + tld)           # e.g. dressoutlet.com
    variants.add(base + "s." + tld)                              # e.g. thedressoutlets.com
    variants.add(base.replace("outlet", "outlets") + "." + tld) # e.g. thedressoutlets.com
    variants.add(base.replace("outlet", "outlet-") + "." + tld)
    variants.add(base.replace("outlet", "outlet-sale") + "." + tld)
    variants.add(base.replace("outlet", "outlet-store") + "." + tld)
    variants.add(base.replace("outlet", "outlett") + "." + tld) # double-letter typo
    variants.add(base.replace("dress", "dres") + "." + tld)     # missing letter
    variants.add(base.replace("dress", "dresss") + "." + tld)   # extra letter

    # ── Prefix/suffix additions ─────────────────────────────
    variants.add(f"{base}-{tld}.com")
    variants.add(f"shop-{base}.{tld}")
    variants.add(f"buy-{base}.{tld}")
    variants.add(f"{base}-sale.{tld}")
    variants.add(f"{base}-official.{tld}")
    variants.add(f"{base}online.{tld}")
    variants.add(f"{base}store.{tld}")
    variants.add(f"my{base}.{tld}")
    variants.add(f"{base}deals.{tld}")
    variants.add(f"{base}discount.{tld}")
    variants.add(f"{base}clearance.{tld}")
    variants.add(f"{base}reviews.{tld}")
    variants.add(f"{base}coupons.{tld}")
    variants.add(f"{base}-shop.{tld}")
    variants.add(f"{base}-store.{tld}")
    variants.add(f"www-{base}.{tld}")
    variants.add(f"{base}-us.{tld}")
    variants.add(f"{base}-uk.{tld}")

    for kw in ["shop", "store", "sale", "outlet", "online", "usa", "reviews",
               "coupon", "deals", "discount", "clearance", "official", "real", "fake"]:
        variants.add(f"{base}{kw}.{tld}")
        variants.add(f"{kw}{base}.{tld}")
        variants.add(f"{base}-{kw}.{tld}")

    # Remove the real domain itself from the list
    variants.discard(domain)
    return sorted(variants)

def domain_similarity_score(original: str, candidate: str) -> int:
    """Score domain similarity based on typosquatting, brand keywords, and TLD.
    
    Detection signals per spec:
      - Similar domain names (SequenceMatcher)
      - Brand keyword usage (brand words present in candidate)
      - Typosquatting (character substitutions, insertions, deletions)
      - Suspicious TLD usage (uncommon/risky TLDs)

    Returns 0-100 mapped to risk levels:
      >=75 Very Similar    → High
      50-74 Some Similarity → Medium
      <50  Unrelated       → Low
    """
    base_orig, tld_orig = original.rsplit(".", 1)
    base_cand, tld_cand = candidate.rsplit(".", 1) if "." in candidate else (candidate, "")

    # 1. Character-level similarity
    char_sim = int(SequenceMatcher(None, original, candidate).ratio() * 100)

    # 2. Brand keyword detection - extract meaningful words from original
    brand_words = [w for w in re.split(r"[-]", base_orig) if len(w) > 2]
    # Also split on common boundaries like "thedressoutlet" -> ["the","dress","outlet"]
    brand_parts = list(brand_words)
    for w in brand_words:
        for pat in BRAND_KEYWORD_PATTERNS.get(store_domain_brand(original), []):
            brand_parts.append(pat)
    # Fallback: split camelcase-like concatenated words
    if not brand_parts:
        splits = _split_domain_words(base_orig)
        brand_parts.extend(splits)

    brand_words_found = 0
    for bw in set(brand_parts):
        if bw.lower() in base_cand.lower():
            brand_words_found += 1

    brand_bonus = min(30, int((brand_words_found / max(len(set(brand_parts)), 1)) * 30))

    # 3. Suspicious TLD penalty
    risky_tlds = {"xyz", "top", "loan", "click", "link", "work", "date", "men", "win", "bid", "trade", "webcam", "rest", "moe", "download"}
    moderate_tlds = {"shop", "store", "online", "sale", "info", "biz", "me", "app", "io", "co", "us"}

    tld_penalty = 0
    if tld_cand and tld_cand != tld_orig:
        if tld_cand in risky_tlds:
            tld_penalty = -15
        elif tld_cand in moderate_tlds:
            tld_penalty = -5
        else:
            tld_penalty = -2

    # 4. Combined score
    score = char_sim + brand_bonus + tld_penalty
    return max(0, min(100, score))


# ── 6. WEBSITE STRUCTURE SIMILARITY ──────────────────────

def _extract_structure(domain: str) -> dict:
    """Extract HTML structure features per spec: HTML structure, nav menus, category hierarchy, product layouts."""
    soup = _soup(f"https://{domain}")
    if not soup:
        return {"nav_items": [], "headings": [], "div_count": 0, "class_names": [],
                "tag_signature": "", "cat_hierarchy": [], "theme_hints": []}

    # Navigation menus
    nav_items = []
    nav_links = []
    for nav in soup.find_all("nav"):
        for a in nav.find_all("a"):
            text = a.get_text(strip=True)
            href = a.get("href", "")
            if text:
                nav_items.append(text)
            if href and not href.startswith("#"):
                nav_links.append(href)

    # Headings (category hierarchy)
    headings = [h.get_text(strip=True) for h in soup.find_all(["h1", "h2", "h3"])]

    # Category hierarchy from breadcrumbs and nav
    cat_hierarchy = []
    breadcrumb = soup.select_one("[class*=breadcrumb]") or soup.select_one("[id*=breadcrumb]")
    if breadcrumb:
        for a in breadcrumb.find_all("a"):
            t = a.get_text(strip=True)
            if t:
                cat_hierarchy.append(t)

    # Theme implementation hints (Shopify theme indicators, CSS frameworks)
    theme_hints = []
    html_text = str(soup).lower()
    for hint in ["shopify", "theme.", "shopify.com", "cdn.shopify", "myshopify",
                 "powered by shopify", "boostrap", "tailwind", "shopify-theme"]:
        if hint in html_text:
            theme_hints.append(hint)

    # HTML structure tag signature — structural tag order
    structural_tags = ["nav", "header", "main", "section", "article", "aside", "footer",
                       "ul", "ol", "table", "form", "div.container", "div.row", "div.col"]
    tag_signature_parts = []
    for tag in structural_tags:
        count = len(soup.find_all(tag.split(".")[0]))
        if count:
            tag_signature_parts.append(f"{tag}:{count}")
    tag_signature = ",".join(tag_signature_parts)

    # CSS classes
    classes = set()
    for el in soup.find_all(class_=True):
        for cls in el.get("class", []):
            classes.add(cls)

    return {
        "nav_items": nav_items,
        "nav_links": nav_links,
        "headings": headings,
        "cat_hierarchy": cat_hierarchy,
        "div_count": len(soup.find_all("div")),
        "class_names": list(classes),
        "tag_signature": tag_signature,
        "theme_hints": theme_hints,
    }


def _compare_structure(real: dict, candidate: dict) -> int:
    """Compare structure features — nav, category hierarchy, product layout, theme per spec."""
    if not real or not candidate:
        return 0

    scores = []
    weights = []

    # Nav overlap (menu organization)
    if real.get("nav_items") and candidate.get("nav_items"):
        overlap = sum(1 for i in real["nav_items"] if i in candidate["nav_items"])
        combined = max(len(real["nav_items"]), len(candidate["nav_items"]))
        scores.append(overlap / max(combined, 1))
        weights.append(25)

    # Nav link URL patterns
    if real.get("nav_links") and candidate.get("nav_links"):
        overlap = sum(1 for l in real["nav_links"] if l in candidate["nav_links"])
        combined = max(len(real["nav_links"]), len(candidate["nav_links"]))
        scores.append(overlap / max(combined, 1))
        weights.append(10)

    # Heading overlap (category hierarchy)
    if real.get("headings") and candidate.get("headings"):
        overlap = sum(1 for h in real["headings"] if h in candidate["headings"])
        combined = max(len(real["headings"]), len(candidate["headings"]))
        scores.append(overlap / max(combined, 1))
        weights.append(20)

    # Category hierarchy from breadcrumbs
    if real.get("cat_hierarchy") and candidate.get("cat_hierarchy"):
        overlap = sum(1 for c in real["cat_hierarchy"] if c in candidate["cat_hierarchy"])
        combined = max(len(real["cat_hierarchy"]), len(candidate["cat_hierarchy"]))
        scores.append(overlap / max(combined, 1))
        weights.append(15)

    # Div count similarity (product layout)
    if real.get("div_count") and candidate.get("div_count"):
        diff = abs(real["div_count"] - candidate["div_count"])
        ratio = max(0, 1 - diff / max(real["div_count"], 1))
        scores.append(ratio)
        weights.append(10)

    # Class name overlap (theme implementation)
    if real.get("class_names") and candidate.get("class_names"):
        rs = set(real["class_names"])
        cs = set(candidate["class_names"])
        if rs:
            jaccard = len(rs & cs) / max(len(rs | cs), 1)
            scores.append(jaccard)
            weights.append(10)

    # Tag signature overlap (HTML structure)
    if real.get("tag_signature") and candidate.get("tag_signature"):
        rs = set(real["tag_signature"].split(","))
        cs = set(candidate["tag_signature"].split(","))
        if rs:
            jaccard = len(rs & cs) / max(len(rs | cs), 1)
            scores.append(jaccard)
            weights.append(5)

    # Theme hints overlap
    if real.get("theme_hints") and candidate.get("theme_hints"):
        overlap = sum(1 for t in real["theme_hints"] if t in candidate["theme_hints"])
        combined = max(len(real["theme_hints"]), len(candidate["theme_hints"]))
        scores.append(overlap / max(combined, 1))
        weights.append(5)

    if not scores:
        return 0
    weighted_sum = sum(s * w for s, w in zip(scores, weights))
    return int((weighted_sum / sum(weights)) * 100)

# ── 7. SCREENSHOT SIMILARITY DETECTION ──────────────────

def _take_screenshot(url: str) -> Image.Image | None:
    """Capture full-page screenshot using Playwright.

    Full-page captures banners, hero sections, product grids, and footer layout.
    This method can detect clones even when HTML has been modified (visual comparison).
    """
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.goto(url, timeout=20000, wait_until="domcontentloaded")
            screenshot = page.screenshot(full_page=True)
            browser.close()
            return Image.open(io.BytesIO(screenshot))
    except Exception:
        return None

def _screenshot_hash(domain: str) -> str | None:
    """Take screenshot and return perceptual hash."""
    img = _take_screenshot(f"https://{domain}")
    if img:
        try:
            return str(phash(img))
        except Exception:
            pass
    return None

def _compare_screenshots(real_hash: str | None, candidate_hash: str | None) -> int:
    """Compare full-page screenshots using perceptual hash.

    Detects visual copies including:
      - Similar homepage design
      - Similar layouts (banners, hero, product grids, footer)
      Can detect clones even when HTML has been modified.
    """
    if not real_hash or not candidate_hash:
        return 0
    from imagehash import hex_to_hash
    try:
        diff = hex_to_hash(real_hash) - hex_to_hash(candidate_hash)
        # phash difference: 0 = identical, higher = more different
        max_diff = 64
        similarity = max(0, 100 - int((diff / max_diff) * 100))
        return similarity
    except Exception:
        return 0

# ── 8. BRAND NAME MONITORING ─────────────────────────────

# ── MULTI-ENGINE WEB SEARCH (with rate-limit bypass) ────

_USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
]
_SEARCH_DELAY = (1.5, 3.5)  # random delay range between searches


def _rate_limited_fetch(url: str, **kwargs) -> httpx.Response | None:
    """Fetch with rate-limit bypass headers and rotating user-agent."""
    import random, time
    time.sleep(random.uniform(*_SEARCH_DELAY))
    headers = {
        "User-Agent": random.choice(_USER_AGENTS),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
        "Accept-Encoding": "gzip, deflate, br",
        "DNT": "1",
        "Connection": "keep-alive",
        "Upgrade-Insecure-Requests": "1",
    }
    h = kwargs.pop("headers", {})
    headers.update(h)
    try:
        with httpx.Client(follow_redirects=True, timeout=15) as client:
            return client.get(url, headers=headers, **kwargs)
    except Exception:
        return None


def _search_web_ddg(query: str, max_results: int) -> list[dict]:
    """Search DuckDuckGo for a query."""
    results = []
    try:
        from ddgs import DDGS
        with DDGS() as ddgs:
            for r in ddgs.text(query, max_results=max_results):
                results.append({
                    "title": r.get("title", ""),
                    "link": r.get("href", ""),
                    "snippet": r.get("body", ""),
                })
    except ImportError:
        try:
            from duckduckgo_search import DDGS
            with DDGS() as ddgs:
                for r in ddgs.text(query, max_results=max_results):
                    results.append({
                        "title": r.get("title", ""),
                        "link": r.get("href", ""),
                        "snippet": r.get("body", ""),
                    })
        except Exception:
            pass
    except Exception:
        pass
    return results


def _search_web_searxng(query: str, max_results: int) -> list[dict]:
    """Search using public SearXNG instances (aggregates Google + Bing + others).
    
    Uses session cookies and proper headers. Tries up to 3 instances, quick timeout.
    """
    from urllib.parse import quote
    import random, time

    instances = [
        "https://searx.be",
        "https://search.sapti.me",
        "https://searx.info",
    ]

    results = []
    for base in instances:
        try:
            time.sleep(random.uniform(0.3, 0.8))
            with httpx.Client(follow_redirects=True, timeout=8) as sess:
                sess.headers.update({
                    "User-Agent": random.choice(_USER_AGENTS),
                    "Accept": "application/json,text/html",
                    "Accept-Language": "en-US,en;q=0.5",
                })
                # Search via JSON API directly (skip homepage warmup to save time)
                search_url = f"{base}/search?q={quote(query)}&format=json&language=en-US&categories=general"
                resp = sess.get(search_url, timeout=8)
                if resp.status_code == 200:
                    try:
                        data = resp.json()
                        for r in data.get("results", [])[:max_results]:
                            link = r.get("url", "")
                            if link:
                                results.append({
                                    "title": r.get("title", ""),
                                    "link": link,
                                    "snippet": r.get("content", ""),
                                })
                        if results:
                            break
                    except Exception:
                        pass
        except Exception:
            continue
    return results


def _search_web_tavily(query: str, max_results: int) -> list[dict]:
    """Search with Tavily when TAVILY_API_KEY is configured."""
    api_key = getattr(settings, "TAVILY_API_KEY", "") or ""
    if not api_key:
        return []

    payload = {
        "query": query,
        "search_depth": "advanced",
        "max_results": max_results,
        "include_answer": False,
        "include_raw_content": False,
    }

    try:
        resp = httpx.post(
            "https://api.tavily.com/search",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=20,
        )
        if resp.status_code == 401:
            fallback_payload = dict(payload)
            fallback_payload["api_key"] = api_key
            resp = httpx.post("https://api.tavily.com/search", json=fallback_payload, timeout=20)
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:
        print(f"[CloneScan] Tavily search failed for {query!r}: {exc}")
        return []

    results = []
    for r in data.get("results", [])[:max_results]:
        link = r.get("url") or r.get("link") or ""
        if not link:
            continue
        results.append({
            "title": r.get("title", ""),
            "link": link,
            "snippet": r.get("content") or r.get("snippet") or "",
            "source": "tavily",
        })
    return results


def _search_web_google_playwright(queries: list[str], max_per_query: int = 3) -> list[dict]:
    """Search Google using Playwright with rate-limit bypass.
    
    Opens one browser, runs all queries with realistic delays,
    random viewports, and stealth settings to avoid CAPTCHA.
    """
    results = []
    import random, time
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            for i, query in enumerate(queries):
                try:
                    if i > 0:
                        time.sleep(random.uniform(2, 5))
                    ua = random.choice(_USER_AGENTS)
                    width = random.choice([1280, 1366, 1440, 1536])
                    height = random.choice([720, 768, 800, 900])
                    context = browser.new_context(
                        user_agent=ua,
                        viewport={"width": width, "height": height},
                        locale="en-US",
                    )
                    page = context.new_page()
                    # Visit google.com first to set cookies
                    page.goto("https://www.google.com", timeout=10000, wait_until="domcontentloaded")
                    time.sleep(random.uniform(0.5, 1.5))
                    # Search
                    page.goto(f"https://www.google.com/search?q={query}&num={max_per_query}", timeout=15000, wait_until="domcontentloaded")
                    # Check for CAPTCHA
                    content = page.content().lower()
                    if "unusual traffic" in content or "captcha" in content or "not a robot" in content:
                        page.close()
                        context.close()
                        continue
                    # Random scroll to look human
                    page.evaluate("window.scrollTo(0, Math.random() * 300)")
                    time.sleep(random.uniform(0.3, 0.8))
                    # Extract results
                    for div in page.query_selector_all("div.g"):
                        a = div.query_selector("a[href^='http']")
                        if a:
                            href = a.get_attribute("href")
                            title_el = div.query_selector("h3")
                            snippet_el = div.query_selector("[data-sncf], span.aCOpRe, div.VwiC3b")
                            results.append({
                                "title": title_el.inner_text() if title_el else "",
                                "link": href or "",
                                "snippet": snippet_el.inner_text() if snippet_el else "",
                            })
                    page.close()
                    context.close()
                except Exception:
                    try:
                        page.close()
                        context.close()
                    except Exception:
                        pass
                    continue
            browser.close()
    except Exception:
        pass
    return results


def _search_web_multi(query: str, max_results: int = 5) -> list[dict]:
    """Multi-engine web search with fallback chain.
    
    Tries: DuckDuckGo → SearXNG (aggregates Google+Bing).
    Google Playwright is available as _search_web_google_playwright for targeted use.
    Deduplicates results and returns up to max_results.
    """
    seen_urls = set()
    all_results = []

    # 1. DuckDuckGo (primary — fast, free, rarely blocked)
    for r in _search_web_ddg(query, max_results):
        url = r.get("link", "")
        if url and url not in seen_urls:
            seen_urls.add(url)
            r.setdefault("source", "duckduckgo")
            all_results.append(r)

    # 2. SearXNG (aggregates Google + Bing results, may be blocked on some instances)
    if len(all_results) < max_results:
        for r in _search_web_searxng(query, max_results):
            url = r.get("link", "")
            if url and url not in seen_urls:
                seen_urls.add(url)
                r.setdefault("source", "searxng")
                all_results.append(r)

    # 3. Tavily (configured API source for broader brand/content discovery).
    # Always query it, not only as a fallback, so it can expand coverage even
    # when DuckDuckGo/SearXNG already filled the first page of results.
    tavily_results = []
    for r in _search_web_tavily(query, max_results):
        url = r.get("link", "")
        if url and url not in seen_urls:
            seen_urls.add(url)
            tavily_results.append(r)
            all_results.append(r)

    cap = max_results + min(len(tavily_results), max_results)
    return all_results[:cap]


def _is_legitimate_domain(link: str) -> bool:
    """Check if the link belongs to a known legitimate platform that shouldn't be flagged as a clone."""
    try:
        from urllib.parse import urlparse
        domain = urlparse(link).netloc.lower()
        if domain.startswith("www."):
            domain = domain[4:]
    except Exception:
        return False

    ignore_list = [
        "google.com", "bing.com", "yahoo.com",
        "facebook.com", "instagram.com", "twitter.com", "x.com", "pinterest.com",
        "youtube.com", "reddit.com", "tiktok.com", "linkedin.com",
        "amazon.com", "amazon.in", "amazon.co.uk", "amazon.ca",
        "ebay.com", "ebay.co.uk", "etsy.com", "walmart.com", "target.com",
        "macys.com", "bloomingdales.com", "nordstrom.com",
        "yelp.com", "bbb.org", "trustpilot.com", "sitejabber.com", "reviews.io",
        "wikipedia.org", "medium.com", "quora.com",
        "socialblade.com", "vimeo.com"
    ]
    
    return any(domain == ig or domain.endswith(f".{ig}") for ig in ignore_list)


def _search_brand_mentions(domain: str, store_name: str) -> list[dict]:
    """Search the web for unauthorized brand name usage, impersonation, and fake promotional sites.

    Per spec detection signals:
      - Unauthorized brand usage
      - Brand impersonation  
      - Fake promotional websites

    Searches for: brand name, store name, product names, trademarked terms.
    Uses multi-engine search (DDG + SearXNG).
    """
    brand_full = STORE_LABELS.get(store_name, domain)  # e.g. thedressoutlet.com
    brand_name = brand_full.replace(".com", "")         # e.g. thedressoutlet
    brand_human = brand_name.replace("the", "The ").replace("dress", "Dress ").replace("outlet", "Outlet").strip()

    # Queries: broader search to catch more sites on the internet
    queries = [
        f'"{brand_human}"',
        f'"{brand_name}" -site:{domain}',
        f'"{brand_human}" store OR shop',
        f'"{brand_human}" fake OR scam OR copy',
        f'"{brand_human}" dresses OR gowns',
        f'"{brand_human}" prom OR formal',
        f'site:{brand_name}.com OR site:{brand_name}.net OR site:{brand_name}.shop',
        f'"{brand_human}" discount OR cheap OR outlet',
        f'buy "{brand_human}" online',
    ]

    results = []
    seen_links = set()

    for query in queries:
        for r in _search_web_multi(query, max_results=20):
            link = r.get("link", "")
            if not link or domain in link or link in seen_links or _is_legitimate_domain(link):
                continue
            seen_links.add(link)
            results.append({
                "title": r.get("title", ""),
                "link": link,
                "snippet": r.get("snippet", ""),
                "query_phrase": query,
                "source": r.get("source", "unknown"),
            })

    return results


def _classify_brand_use(title: str, snippet: str, brand_name: str) -> tuple[str, int]:
    """Classify the type of brand usage and return (label, confidence 0-100)."""
    text = (title + " " + snippet).lower()
    brand_lower = brand_name.lower()
    brand_parts = brand_lower.replace(".", " ").replace("-", " ").split()

    # Fake promotional — coupon/deals/review sites using brand
    promo_indicators = ["coupon", "discount", "promo", "deal", "review", "complaint", "scam", "legit"]
    promo_score = sum(2 for w in promo_indicators if w in text)

    if promo_score >= 4:
        return ("fake_promotional", min(80, promo_score * 20))

    # Direct impersonation — site claims to be or uses brand in domain/title
    if brand_lower in title.lower().replace(" ", ""):
        return ("brand_impersonation", 85)
    for part in brand_parts:
        if part in title.lower():
            return ("brand_impersonation", 70)

    # Unauthorized brand usage — mentions brand in content
    if brand_lower.replace(" ", "") in text.replace(" ", ""):
        return ("unauthorized_usage", 50)

    # Partial mention
    for part in brand_parts:
        if part in text and len(part) > 3:
            return ("unauthorized_mention", 30)

    return ("unrelated", 0)

def _extract_search_phrases(real_texts: dict, real_descs: list[str], max_phrases: int = 15) -> list[str]:
    """Extract unique long-enough phrases from the merchant's text to search the web for copies."""
    import random
    phrases = []
    seen = set()

    # From product descriptions (most unique/original content)
    # Shuffle the descriptions so every time you run a scan, it hunts for different stolen products!
    shuffled_descs = list(real_descs)
    random.shuffle(shuffled_descs)
    
    for desc in shuffled_descs:
        # Split into sentences
        for sentence in desc.replace("!", ".").replace("?", ".").split("."):
            s = sentence.strip()
            # Must be long enough to be unique, but short enough to search
            if 40 <= len(s) <= 100 and s not in seen:
                seen.add(s)
                phrases.append(s)

    # From homepage
    home = real_texts.get("homepage", "")
    for match in re.findall(r'[A-Z][^.!?]{40,100}[.!?]', home):
        s = match.strip()
        if s not in seen:
            seen.add(s)
            phrases.append(s)

    # From collections
    coll = real_texts.get("collections", "")
    for match in re.findall(r'[A-Z][^.!?]{40,100}[.!?]', coll):
        s = match.strip()
        if s not in seen:
            seen.add(s)
            phrases.append(s)

    # From about us
    about = real_texts.get("about", "")
    for match in re.findall(r'[A-Z][^.!?]{40,100}[.!?]', about):
        s = match.strip()
        if s not in seen:
            seen.add(s)
            phrases.append(s)

    return phrases[:max_phrases]

def _search_similar_content(domain: str, real_texts: dict, real_descs: list[str]) -> list[dict]:
    """Search the web for exact or near-exact matches of the merchant's text.
    
    Uses the multi-provider search flow for bulk content queries.
    
    Per spec: extract unique text from homepage, product descriptions,
    collection pages, about us page, then search the web for exact or
    near-exact matches.
    """
    results = []
    seen_links = set()

    phrases = _extract_search_phrases(real_texts, real_descs, max_phrases=15)
    if not phrases:
        return results

    for phrase in phrases:
        for r in _search_web_multi(f'"{phrase}"', max_results=8):
            link = r.get("link", "")
            if not link or domain in link or link in seen_links or _is_legitimate_domain(link):
                continue
            seen_links.add(link)
            results.append({
                "title": r.get("title", ""),
                "link": link,
                "snippet": r.get("snippet", ""),
                "query_phrase": phrase[:60],
                "source": r.get("source", "unknown"),
            })

    return results

# ── RISK SCORE ──────────────────────────────────────────

def _calculate_risk(text_match: int, image_match: int, logo_match: int,
                    screenshot_sim: int, domain_sim: int, structure_sim: int) -> int:
    """Weighted risk score per the spec.

    Only signals with non-zero values contribute to the score.
    This matches the spec example: Logo 98%, Image 90%, Text 85%,
    Screenshot 88% → (98*40+90*30+85*20+88*25)/(40+30+20+25) ≈ 92/100.
    """
    signals = {
        "logo": (logo_match, 40),
        "image": (image_match, 30),
        "screenshot": (screenshot_sim, 25),
        "text": (text_match, 20),
        "domain": (domain_sim, 20),
        "structure": (structure_sim, 15),
    }
    weighted_sum = 0
    total_weight = 0
    for name, (value, weight) in signals.items():
        if value > 0:
            weighted_sum += value * weight
            total_weight += weight
    if total_weight == 0:
        return 0
    return min(100, weighted_sum // total_weight)

def _status_label(risk: int) -> str:
    if risk >= 75: return "Likely Clone"
    if risk >= 50: return "Suspicious"
    return "Low Risk"


def _has_non_text_clone_signal(result: dict) -> bool:
    """Return true when evidence is stronger than text/brand mention alone."""
    return (
        result.get("domain_similarity", 0) >= 50 or
        result.get("image_match", 0) >= 40 or
        result.get("logo_match", 0) >= 40 or
        result.get("screenshot_similarity", 0) >= 40 or
        result.get("structure_similarity", 0) >= 40
    )


def _final_status_label(result: dict) -> str:
    """Avoid calling text-only/search-only findings Suspicious."""
    if not _has_non_text_clone_signal(result):
        return "Low Risk"
    risk = result.get("risk_score", 0)
    if risk >= 75:
        return "Likely Clone"
    if risk >= 50:
        return "Suspicious"
    return "Low Risk"

# ── MAIN SCAN ───────────────────────────────────────────

def scan_store_domain(store_name: str) -> list[dict]:
    raw_domain = STORE_LABELS.get(store_name, STORE_DOMAIN)
    domain = _resolve_domain(raw_domain)
    results = []

    # ── Fingerprint the real store ──
    print(f"[CloneScan] Crawling {domain}...")
    real_texts = _crawl_merchant_text(domain)
    print(f"[CloneScan] Text: {len(real_texts.get('homepage',''))}c home, {len(real_texts.get('products',''))}c products")
    real_product_data = _crawl_product_data(domain)
    print(f"[CloneScan] Product data: {len(real_product_data['titles'])} titles, {len(real_product_data['descriptions'])} descs, {len(real_product_data['metadata'])} meta")
    real_descs = real_product_data["descriptions"]  # alias for backward compat with other functions
    real_images = _crawl_product_images(domain)
    print(f"[CloneScan] Images: {len(real_images)}")
    real_img_hashes = _image_hashes(real_images)
    print(f"[CloneScan] Image hashes: {len(real_img_hashes)}")
    real_logo_hash = _logo_hash(domain)
    print(f"[CloneScan] Logo hash: {real_logo_hash}")
    real_structure = _extract_structure(domain)
    real_screenshot_hash = _screenshot_hash(domain)

    # ── 1. Typosquatting variants (Phishing Domain Detection) ──
    # Parallel quick scan: DNS + fetch in thread pool
    import concurrent.futures
    variants = generate_typosquat_variants(domain)

    def _quick_check(variant: str) -> dict | None:
        if not dns_resolves(variant):
            return None
        try:
            resp = _fetch_scan(f"https://{variant}") or _fetch_scan(f"http://{variant}")
            cand_text = _strip_html(resp.text) if resp else ""
            final_url = str(resp.url) if resp else f"https://{variant}"
            status_code = resp.status_code if resp else None
        except Exception:
            cand_text = ""
            final_url = f"https://{variant}"
            status_code = None
        if not cand_text.strip():
            return None  # skip sites that don't serve content
        txt_match = _compare_texts(real_texts, cand_text)
        theft = _compare_product_theft(real_product_data, cand_text)
        text_combined = max(txt_match, theft["overall_score"])
        domain_sim = domain_similarity_score(domain, variant)
        quick_risk = _calculate_risk(text_combined, 0, 0, 0, domain_sim, 0)
        return {
            "variant": variant, "text_combined": text_combined,
            "domain_sim": domain_sim, "quick_risk": quick_risk,
            "cand_text": cand_text,
            "final_url": final_url,
            "status_code": status_code,
        }

    quick_results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for qr in ex.map(_quick_check, variants):
            if qr is not None:
                quick_results.append(qr)

    quick_results.sort(key=lambda x: x["quick_risk"], reverse=True)
    print(f"[CloneScan] Quick scan: {len(quick_results)}/{len(variants)} variants resolved")

    # Deep scan top candidates
    deep_candidates = [qr for qr in quick_results if qr["quick_risk"] >= 20][:10]
    # Always include top 3
    for qr in quick_results[:3]:
        if qr not in deep_candidates:
            deep_candidates.append(qr)

    def _deep_scan(qr: dict) -> dict:
        variant = qr["variant"]
        cand_text = qr["cand_text"]
        text_combined = qr["text_combined"]
        domain_sim = qr["domain_sim"]

        cand_images = _crawl_product_images(variant)
        cand_img_hashes = _image_hashes(cand_images)
        img_match = _compare_images(real_img_hashes, cand_img_hashes)

        cand_logo_hash = _logo_hash(variant)
        logo_match = _compare_logos(real_logo_hash, cand_logo_hash)

        cand_structure = _extract_structure(variant)
        struct_match = _compare_structure(real_structure, cand_structure)

        screenshot_match = 0
        if text_combined >= 30 or domain_sim >= 60:
            cand_screenshot_hash = _screenshot_hash(variant)
            screenshot_match = _compare_screenshots(real_screenshot_hash, cand_screenshot_hash)

        risk = _calculate_risk(text_combined, img_match, logo_match, screenshot_match, domain_sim, struct_match)
        evidence = _phishing_evidence(variant, "typosquat_deep_scan", {
            "text_preview": cand_text[:500],
            "final_url": qr.get("final_url"),
            "status_code": qr.get("status_code"),
        })
        evidence["matched_reasons"] = _matched_reasons(
            text_match=text_combined,
            image_match=img_match,
            logo_match=logo_match,
            screenshot_similarity=screenshot_match,
            domain_similarity=domain_sim,
            structure_similarity=struct_match,
            evidence=evidence,
        )
        return {
            "domain": variant, "risk_score": risk,
            "text_match": text_combined, "image_match": img_match,
            "logo_match": logo_match, "domain_similarity": domain_sim,
            "screenshot_similarity": screenshot_match,
            "structure_similarity": struct_match,
            "status": _status_label(risk),
            "details": json.dumps(evidence),
        }

    # Deep scan in parallel (logo extraction can be slow)
    deep_results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        for r in ex.map(_deep_scan, deep_candidates):
            deep_results.append(r)
    results.extend(deep_results)

    # Include remaining variants without deep scan (only if meaningful domain similarity)
    deep_domains = {r["domain"] for r in deep_results}
    for qr in quick_results:
        if qr["variant"] not in deep_domains and qr["domain_sim"] >= 50:
            evidence = _phishing_evidence(qr["variant"], "typosquat_quick_scan", {
                "text_preview": qr["cand_text"][:500],
                "final_url": qr.get("final_url"),
                "status_code": qr.get("status_code"),
            })
            evidence["matched_reasons"] = _matched_reasons(
                text_match=qr["text_combined"],
                domain_similarity=qr["domain_sim"],
                evidence=evidence,
            )
            results.append({
                "domain": qr["variant"], "risk_score": qr["quick_risk"],
                "text_match": qr["text_combined"], "image_match": 0,
                "logo_match": 0, "domain_similarity": qr["domain_sim"],
                "screenshot_similarity": 0, "structure_similarity": 0,
                "status": _status_label(qr["quick_risk"]),
                "details": json.dumps(evidence),
            })

    # ── 2. Search web for similar content (per spec method #1) ──
    print(f"[CloneScan] Searching web for similar content...")
    similar_sites = _search_similar_content(domain, real_texts, real_descs)
    print(f"[CloneScan] Found {len(similar_sites)} potential matches on the web")
    for sr in similar_sites:
        link = sr.get("link", "")
        try:
            resp = _fetch_scan(link) or _fetch_scan("http://" + link.split("://")[-1])
            cand_text = _strip_html(resp.text) if resp else ""
        except Exception:
            cand_text = ""

        # Compare text using Text Similarity & Product Description Theft (methods #1 & #2)
        txt_match = _compare_texts(real_texts, cand_text)
        theft = _compare_product_theft(real_product_data, cand_text)
        text_similarity = max(txt_match, theft["overall_score"])

        # Per spec: only show sites with meaningful text matches
        if text_similarity < 30:
            continue

        risk = _calculate_risk(text_similarity, 0, 0, 0, 0, 0)
        evidence = _phishing_evidence(link, "copied_content_search", {
            "title": sr.get("title", ""),
            "snippet": sr.get("snippet", ""),
            "query": sr.get("query_phrase", ""),
            "search_source": sr.get("source", "unknown"),
        })
        evidence["matched_reasons"] = _matched_reasons(text_match=text_similarity, evidence=evidence)

        results.append({
            "domain": link,
            "risk_score": risk,
            "text_match": text_similarity,
            "image_match": 0,
            "logo_match": 0,
            "domain_similarity": 0,
            "screenshot_similarity": 0,
            "structure_similarity": 0,
            "status": _status_label(risk),
            "details": json.dumps(evidence),
        })

    # ── 8. Brand Name Monitoring ──
    print(f"[CloneScan] Searching web for brand name usage...")
    brand_mentions = _search_brand_mentions(domain, store_name)
    print(f"[CloneScan] Found {len(brand_mentions)} brand mentions on the web")
    for bm in brand_mentions:
        link = bm.get("link", "")
        classification, confidence = _classify_brand_use(bm.get("title", ""), bm.get("snippet", ""), domain)
        if classification == "unrelated" or confidence < 30:
            continue

        details = {
            "title": bm.get("title", ""),
            "snippet": bm.get("snippet", ""),
            "brand_use": classification,
            "query": bm.get("query_phrase", ""),
            "search_source": bm.get("source", "unknown"),
        }
        details = _phishing_evidence(link, "brand_monitoring", details)
        # Skip if same domain already in results (from text similarity search)
        existing_domains = {r["domain"] for r in results}
        if link in existing_domains:
            continue

        risk = 0
        text_match = 0
        if classification == "brand_impersonation":
            risk = 70
            text_match = 50
        elif classification == "fake_promotional":
            risk = 60
            text_match = 30
        elif classification == "unauthorized_usage":
            risk = 45
            text_match = 20
        elif classification == "unauthorized_mention":
            risk = 25
            text_match = 10
        details["matched_reasons"] = _matched_reasons(text_match=text_match, evidence=details)

        results.append({
            "domain": link,
            "risk_score": risk,
            "text_match": text_match,
            "image_match": 0,
            "logo_match": 0,
            "domain_similarity": 0,
            "screenshot_similarity": 0,
            "structure_similarity": 0,
            "status": _status_label(risk),
            "details": json.dumps(details),
        })

    for r in results:
        r["status"] = _final_status_label(r)

    # Only show actionable clone/phishing candidates. Text-only or brand-mention
    # pages stay out of the table unless they also have domain, image, logo,
    # screenshot, or structure evidence.
    filtered = [r for r in results if _has_non_text_clone_signal(r)]
    
    # Deduplicate by base domain, keeping the highest risk score
    from urllib.parse import urlparse
    unique_domains = {}
    for r in filtered:
        try:
            domain_name = urlparse(r["domain"] if r["domain"].startswith("http") else f"https://{r['domain']}").netloc.lower()
            if domain_name.startswith("www."):
                domain_name = domain_name[4:]
        except:
            domain_name = r["domain"]
            
        if domain_name not in unique_domains or r["risk_score"] > unique_domains[domain_name]["risk_score"]:
            unique_domains[domain_name] = r
            
    final_results = list(unique_domains.values())
    final_results.sort(key=lambda x: x["risk_score"], reverse=True)
    return final_results

def run_scan(store_name: str = "tdo") -> list[dict]:
    # 1. First fetch previous high-risk domains (fast)
    with get_db() as conn:
        prev_rows = conn.execute(
            "SELECT domain, status FROM clone_detection_results WHERE status IN ('Likely Clone', 'Suspicious')"
        ).fetchall()
        prev_high = {r["domain"] for r in prev_rows}

    # 2. Run the heavy scan (slow, 10-20 minutes, no DB lock held!)
    results = scan_store_domain(store_name)

    # 3. Save results and clear old ones (fast)
    with get_db() as conn:
        # DO NOT DELETE ALL PREVIOUS RESULTS! We want to accumulate clones over time.
        # Just clear stale alerts (they can be re-triggered if needed)
        conn.execute("DELETE FROM clone_alerts")  
        
        for r in results:
            domain = r["domain"]
            
            # Check if domain already exists in DB
            existing = conn.execute("SELECT risk_score FROM clone_detection_results WHERE domain = ?", (domain,)).fetchone()
            
            if existing:
                # Only update if the new scan found a HIGHER risk score
                if r["risk_score"] > existing["risk_score"]:
                    conn.execute("DELETE FROM clone_detection_results WHERE domain = ?", (domain,))
                else:
                    continue # Keep the old, higher-risk record
            
            conn.execute("""
                INSERT INTO clone_detection_results
                    (domain, risk_score, text_match, image_match, logo_match,
                     domain_similarity, screenshot_similarity, structure_similarity,
                     status, details)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (r["domain"], r["risk_score"], r["text_match"], r["image_match"],
                  r["logo_match"], r["domain_similarity"],
                  r.get("screenshot_similarity", 0), r.get("structure_similarity", 0),
                  r["status"], r["details"]))

        # ── Generate alerts for new high-risk findings ──
        for r in results:
            if r["status"] in ("Likely Clone", "Suspicious") and r["domain"] not in prev_high:
                alert_type = "new_clone" if r["status"] == "Likely Clone" else "suspicious"
                message = f"New {r['status'].lower()} detected: {r['domain']} (risk: {r['risk_score']}/100)"
                conn.execute("""
                    INSERT INTO clone_alerts (type, domain, message, risk_score)
                    VALUES (?, ?, ?, ?)
                """, (alert_type, r["domain"], message, r["risk_score"]))
            if r["domain_similarity"] >= 75 and r["domain"] not in prev_high:
                conn.execute("""
                    INSERT INTO clone_alerts (type, domain, message, risk_score)
                    VALUES ('phishing_domain', ?, ?, ?)
                """, (r["domain"], f"New phishing domain registered: {r['domain']} ({r['domain_similarity']}% domain similarity)", r["risk_score"]))
            if r["logo_match"] >= 90 and r["domain"] not in prev_high:
                conn.execute("""
                    INSERT INTO clone_alerts (type, domain, message, risk_score)
                    VALUES ('logo_copied', ?, ?, ?)
                """, (r["domain"], f"Logo likely copied on {r['domain']} ({r['logo_match']}% match)", r["risk_score"]))
            if r["image_match"] >= 80 and r["domain"] not in prev_high:
                conn.execute("""
                    INSERT INTO clone_alerts (type, domain, message, risk_score)
                    VALUES ('images_copied', ?, ?, ?)
                """, (r["domain"], f"Product images likely copied on {r['domain']} ({r['image_match']}% match)", r["risk_score"]))

    return results
