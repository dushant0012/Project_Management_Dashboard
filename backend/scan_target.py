import json
import sys
import httpx
from services.clone_detection_service import (
    _crawl_merchant_text,
    _crawl_product_data,
    _crawl_product_images,
    _image_hashes,
    _logo_hash,
    _extract_structure,
    _screenshot_hash,
    _compare_texts,
    _compare_product_theft,
    _compare_images,
    _compare_logos,
    _compare_structure,
    _compare_screenshots,
    _calculate_risk,
    _strip_html
)

def scan_specific_target(real_domain: str, target_domain: str):
    print(f"==================================================")
    print(f"🔍 DIRECT CLONE SCAN: {target_domain}")
    print(f"🆚 COMPARING AGAINST: {real_domain}")
    print(f"==================================================")

    # 1. Fingerprint Real Store
    print(f"\n[1] Fingerprinting original store ({real_domain})...")
    real_texts = _crawl_merchant_text(real_domain)
    real_product_data = _crawl_product_data(real_domain)
    real_img_hashes = _image_hashes(_crawl_product_images(real_domain))
    real_logo_hash = _logo_hash(real_domain)
    real_structure = _extract_structure(real_domain)
    real_screenshot_hash = _screenshot_hash(real_domain)
    
    # 2. Fingerprint Target Store
    print(f"\n[2] Fingerprinting target store ({target_domain})...")
    try:
        resp = httpx.get(f"https://{target_domain}", follow_redirects=True, timeout=15)
        cand_text = _strip_html(resp.text)
        html_content = resp.text
    except Exception as e:
        print(f"❌ Failed to load target site: {e}")
        return

    cand_img_hashes = _image_hashes(_crawl_product_images(target_domain))
    cand_logo_hash = _logo_hash(target_domain)
    cand_structure = _extract_structure(target_domain)
    cand_screenshot_hash = _screenshot_hash(target_domain)

    # 3. Compare and Score
    print("\n[3] Comparing Assets & Generating Report...")
    
    txt_match = _compare_texts(real_texts, cand_text)
    theft = _compare_product_theft(real_product_data, cand_text)
    text_combined = max(txt_match, theft["overall_score"])
    
    img_match = _compare_images(real_img_hashes, cand_img_hashes)
    logo_match = _compare_logos(real_logo_hash, cand_logo_hash)
    struct_match = _compare_structure(real_structure, cand_structure)
    screenshot_match = _compare_screenshots(real_screenshot_hash, cand_screenshot_hash)
    
    # Check for GA4 / GTM Tokens in HTML
    ga4_found = "G-" in html_content or "GTM-" in html_content
    ga4_match = "Yes (Suspicious)" if ga4_found else "No"

    risk = _calculate_risk(text_combined, img_match, logo_match, screenshot_match, 0, struct_match)

    print("\n📊 =============== RESULTS ===============")
    print(f"🎯 Overall Risk Score: {risk}/100")
    print(f"📝 Text & Product Match: {text_combined}% (Is it stealing your exact descriptions/titles?)")
    print(f"🖼️  Image Hash Match:    {img_match}% (Is it serving your exact images?)")
    print(f"🎨 Logo Hash Match:      {logo_match}% (Did they steal your logo file?)")
    print(f"🏗️  Code Structure Match: {struct_match}% (Did they rip your HTML/CSS layout?)")
    print(f"📸 Screenshot Match:     {screenshot_match}% (Does the page visually look identical?)")
    print(f"📈 GA4/GTM Token Found:  {ga4_match} (If yes, they might have copied your tracking codes!)")
    print("========================================\n")

if __name__ == "__main__":
    scan_specific_target("thedressoutlet.com", "allurelily.com")
