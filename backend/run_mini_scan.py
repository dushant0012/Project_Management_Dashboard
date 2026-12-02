"""
Quick mini-scan: fingerprints merchant, analyzes known live candidates,
saves results to DB. Faster than full run_scan (skips exhaustive DNS crawl).
"""
import sys
sys.path.insert(0, '.')
from services.clone_detection_service import (
    _crawl_merchant_text, _crawl_product_data, _crawl_product_images,
    _image_hashes, _logo_hash, _extract_structure, _screenshot_hash,
    generate_typosquat_variants, dns_resolves,
    _compare_texts, _compare_product_theft, _compare_images,
    _compare_logos, _compare_structure, _compare_screenshots,
    domain_similarity_score, _calculate_risk, _status_label, _fetch_scan,
    _strip_html
)
from database import get_db
import json, time, concurrent.futures, socket

domain = 'thedressoutlet.com'
print(f'[MiniScan] Starting mini scan for {domain}')

# ── Step 1: Fingerprint merchant ────────────────────────────────────────
print('\n[1/4] Fingerprinting www.thedressoutlet.com...')
t0 = time.time()
real_texts = _crawl_merchant_text(domain)
real_product_data = _crawl_product_data(domain)
real_descs = real_product_data['descriptions']
real_images = _crawl_product_images(domain)
real_img_hashes = _image_hashes(real_images[:20])
real_logo_hash = _logo_hash(domain)
real_structure = _extract_structure(domain)
real_screenshot_hash = _screenshot_hash(domain)
print(f'    Done in {time.time()-t0:.0f}s')
print(f'    texts={sum(len(v) for v in real_texts.values())} chars, '
      f'images={len(real_img_hashes)} hashes, logo={real_logo_hash is not None}, '
      f'screenshot={real_screenshot_hash is not None}')

# ── Step 2: DNS check all typosquat variants ────────────────────────────
print('\n[2/4] Checking typosquat variants...')
variants = generate_typosquat_variants(domain)
print(f'    Generated {len(variants)} variants')

def _dns_check(v):
    try:
        socket.getaddrinfo(v, 80, socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
        return v
    except:
        return None

with concurrent.futures.ThreadPoolExecutor(max_workers=20) as ex:
    live_variants = [r for r in ex.map(_dns_check, variants) if r]

print(f'    {len(live_variants)} live: {live_variants}')

# Force-include known suspicious sites (from DDG search)
force_include = ['thedressoutlets.com', 'dressoutlet.com']
for f in force_include:
    if f not in live_variants:
        live_variants.append(f)
        print(f'    Force-added: {f}')

# ── Step 3: Deep-scan each candidate ───────────────────────────────────
print(f'\n[3/4] Deep-scanning {len(live_variants)} candidates...')
results = []

for cand in live_variants:
    print(f'  → {cand}')
    try:
        import httpx
        resp = httpx.get(f'https://{cand}', timeout=12, follow_redirects=True,
                         headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'})
        if resp.status_code != 200:
            print(f'      HTTP {resp.status_code} — skip')
            continue
        cand_html = resp.text
        cand_text_stripped = _strip_html(cand_html)
    except Exception as e:
        print(f'      Fetch error: {e}')
        # Still include domain-similarity-only entries for typosquat domains
        dom_sim = domain_similarity_score(domain, cand)
        if dom_sim >= 60:
            results.append({
                'domain': cand, 'risk_score': min(dom_sim, 50),
                'text_match': 0, 'image_match': 0, 'logo_match': 0,
                'domain_similarity': dom_sim, 'screenshot_similarity': 0,
                'structure_similarity': 0,
                'status': _status_label(min(dom_sim, 50)),
                'details': json.dumps({'error': str(e)}),
            })
        continue

    # All 8 detection methods
    text_sim = _compare_texts(real_texts, cand_text_stripped)
    theft = _compare_product_theft(real_product_data, cand_html)
    text_combined = max(text_sim, theft['overall_score'])

    cand_imgs = _crawl_product_images(cand)
    cand_img_hashes = _image_hashes(cand_imgs[:15])
    img_match = _compare_images(real_img_hashes, cand_img_hashes)

    cand_logo = _logo_hash(cand)
    logo_match = _compare_logos(real_logo_hash, cand_logo)

    cand_struct = _extract_structure(cand)
    struct_sim = _compare_structure(real_structure, cand_struct)

    dom_sim = domain_similarity_score(domain, cand)

    ss_match = 0
    if text_combined >= 20 or dom_sim >= 60:
        cand_ss_hash = _screenshot_hash(cand)
        ss_match = _compare_screenshots(real_screenshot_hash, cand_ss_hash)

    risk = _calculate_risk(text_combined, img_match, logo_match, ss_match, dom_sim, struct_sim)
    status = _status_label(risk)

    print(f'      text={text_combined}% img={img_match}% logo={logo_match}% '
          f'dom={dom_sim}% scr={ss_match}% str={struct_sim}%  → {risk}/100 [{status}]')

    results.append({
        'domain': cand, 'risk_score': risk,
        'text_match': text_combined, 'image_match': img_match,
        'logo_match': logo_match, 'domain_similarity': dom_sim,
        'screenshot_similarity': ss_match, 'structure_similarity': struct_sim,
        'status': status,
        'details': json.dumps({
            'theft_type': theft.get('theft_type', ''),
            'cand_logo_hash': cand_logo or '',
        }),
    })

# Filter low-signal results
results = [r for r in results if r['domain_similarity'] >= 50 or r['risk_score'] >= 30]
results.sort(key=lambda x: x['risk_score'], reverse=True)

# ── Step 4: Save to DB ──────────────────────────────────────────────────
print(f'\n[4/4] Saving {len(results)} results to DB...')
with get_db() as conn:
    # Load previous high-risk for alert dedup
    prev_rows = conn.execute(
        "SELECT domain FROM clone_detection_results WHERE status IN ('Likely Clone','Suspicious')"
    ).fetchall()
    prev_high = {r['domain'] for r in prev_rows}

    conn.execute('DELETE FROM clone_detection_results')

    for r in results:
        conn.execute('''
            INSERT INTO clone_detection_results
                (domain, risk_score, text_match, image_match, logo_match,
                 domain_similarity, screenshot_similarity, structure_similarity,
                 status, details)
            VALUES (?,?,?,?,?,?,?,?,?,?)
        ''', (r['domain'], r['risk_score'], r['text_match'], r['image_match'],
              r['logo_match'], r['domain_similarity'],
              r.get('screenshot_similarity', 0), r.get('structure_similarity', 0),
              r['status'], r['details']))

    # Alerts
    for r in results:
        if r['status'] in ('Likely Clone', 'Suspicious') and r['domain'] not in prev_high:
            atype = 'new_clone' if r['status'] == 'Likely Clone' else 'suspicious'
            conn.execute(
                "INSERT INTO clone_alerts (type, domain, message, risk_score) VALUES (?,?,?,?)",
                (atype, r['domain'],
                 f"New {r['status'].lower()} detected: {r['domain']} (risk: {r['risk_score']}/100)",
                 r['risk_score'])
            )
        if r['domain_similarity'] >= 75 and r['domain'] not in prev_high:
            conn.execute(
                "INSERT INTO clone_alerts (type, domain, message, risk_score) VALUES (?,?,?,?)",
                ('phishing_domain', r['domain'],
                 f"Phishing domain: {r['domain']} ({r['domain_similarity']}% domain similarity)",
                 r['risk_score'])
            )
        if r['logo_match'] >= 80 and r['domain'] not in prev_high:
            conn.execute(
                "INSERT INTO clone_alerts (type, domain, message, risk_score) VALUES (?,?,?,?)",
                ('logo_copied', r['domain'],
                 f"Logo likely copied on {r['domain']} ({r['logo_match']}% match)",
                 r['risk_score'])
            )
        if r['image_match'] >= 80 and r['domain'] not in prev_high:
            conn.execute(
                "INSERT INTO clone_alerts (type, domain, message, risk_score) VALUES (?,?,?,?)",
                ('images_copied', r['domain'],
                 f"Product images copied on {r['domain']} ({r['image_match']}% match)",
                 r['risk_score'])
            )

print('\n=== FINAL TABLE ===')
print(f"{'Domain':<35} {'Risk':>5} {'Img':>4} {'Txt':>4} {'Logo':>4} {'Dom':>4} {'Scr':>4} {'Str':>4}  Status")
print('-'*88)
for r in results:
    print(f"{r['domain']:<35} {r['risk_score']:>5} {r['image_match']:>3}% {r['text_match']:>3}% "
          f"{r['logo_match']:>3}% {r['domain_similarity']:>3}% "
          f"{r['screenshot_similarity']:>3}% {r['structure_similarity']:>3}%  {r['status']}")

print(f'\n✅ Saved {len(results)} results and alerts to DB')
print('   Refresh the Clone Detection tab in the UI to see results.')
