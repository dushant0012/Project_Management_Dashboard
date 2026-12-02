"""Step 11 - content quality on ALL live products: near-duplicate descriptions (MinHash) and
spelling & grammar (AI, provider set in config.SPELL_PROVIDER). Spelling is resumable."""
import hashlib, html, json, os, re, time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import requests
import config as C
from common import live, load_products, log, replace_tab

text = lambda h: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", h or ""))).strip()


# ---------- near duplicates
def shingles(t, k=5):
    w = re.findall(r"[a-z0-9]+", t.lower())
    return {" ".join(w[i:i + k]) for i in range(max(1, len(w) - k + 1))} if len(w) >= k else set()


_PR = (1 << 61) - 1
_AB = [(int(hashlib.md5(f"a{i}".encode()).hexdigest()[:12], 16) | 1, int(hashlib.md5(f"b{i}".encode()).hexdigest()[:12], 16)) for i in range(64)]


def minhash(sh):
    hs = [int(hashlib.md5(s.encode()).hexdigest()[:15], 16) for s in sh]   # hash each shingle once
    return [min((a * x + b) % _PR for x in hs) for a, b in _AB]


def near_duplicates(P):
    items = [(h, p, shingles(text(p.get("descriptionHtml")))) for h, p in P.items() if live(p)]
    items = [x for x in items if len(x[2]) >= 20]
    log(f"  near-duplicate: {len(items)} descriptions")
    sigs = {h: minhash(s) for h, _, s in items}
    buckets = defaultdict(list)
    for h, sig in sigs.items():
        for b in range(16): buckets[(b, tuple(sig[b * 4:(b + 1) * 4]))].append(h)
    sh = {h: s for h, _, s in items}; best = {}
    for hs in buckets.values():
        if len(hs) < 2 or len(hs) > 200: continue
        for i, a in enumerate(hs):
            for b in hs[i + 1:]:
                if (a, b) in best: continue
                j = len(sh[a] & sh[b]) / len(sh[a] | sh[b])
                if j >= C.NEAR_DUP_SIMILARITY: best[(a, b)] = j
    rows = []
    for (a, b), j in sorted(best.items(), key=lambda x: -x[1]):
        rows.append([f"{C.BASE}/products/{a}", P[a]["title"], f"{C.BASE}/products/{b}", round(j * 100)])
    return rows


# ---------- spelling & grammar
PROMPT = ("You proofread e-commerce product copy for a US dress store. For each item, list only real spelling or "
          "grammar mistakes (ignore brand names, style numbers, sizes, colour names, fashion terms, missing commas). "
          'Return JSON: {"items":[{"id":"<id>","field":"title|description","error":"<wrong text>","fix":"<corrected>"}]}. '
          "Return {\"items\":[]} if none.")


def llm(batch):
    prov = C.SPELL_PROVIDER
    url, key = {"openai": ("https://api.openai.com/v1/chat/completions", C.env("OPENAI_API_KEY")),
                "groq": ("https://api.groq.com/openai/v1/chat/completions", C.env("GROQ_API_KEY")),
                "viktor": ("https://api.viktor.com/api/public/v1/chat/completions", C.env("VIKTOR_API_KEY"))}[prov]
    body = {"model": C.SPELL_MODEL[prov], "temperature": 0, "response_format": {"type": "json_object"},
            "messages": [{"role": "system", "content": PROMPT},
                         {"role": "user", "content": json.dumps([{"id": h, "title": t, "description": d[:1500]} for h, t, d in batch])}]}
    for a in range(6):
        r = requests.post(url, headers={"Authorization": f"Bearer {key}"}, json=body, timeout=180)
        if r.status_code == 429: time.sleep(20 * (a + 1)); continue
        if r.status_code in (401, 403): raise SystemExit(f"Spelling AI key rejected by {prov} ({r.status_code}). Set a working key / SPELL_PROVIDER in config.py")
        if not r.ok: time.sleep(10); continue
        try: return json.loads(r.json()["choices"][0]["message"]["content"]).get("items", [])
        except Exception: return []
    return []


def spelling(P, limit):
    done_file = os.path.join(C.DATA, "spelling.jsonl")
    done = set()
    if os.path.exists(done_file):
        for line in open(done_file, encoding="utf-8"): done.add(json.loads(line)["batch"])
    todo = [(h, p["title"], text(p.get("descriptionHtml"))) for h, p in P.items() if live(p)][: limit or None]
    batches = [todo[i:i + C.SPELL_BATCH] for i in range(0, len(todo), C.SPELL_BATCH)]
    log(f"  spelling: {len(todo)} products in {len(batches)} AI requests ({len(done)} done before)")

    def one(ib):
        i, b = ib
        if i in done: return
        res = llm(b)
        with open(done_file, "a", encoding="utf-8") as f: f.write(json.dumps({"batch": i, "items": res}) + "\n")
    with ThreadPoolExecutor(4) as ex:
        for n, _ in enumerate(ex.map(one, enumerate(batches)), 1):
            if n % 200 == 0: log(f"  spelling {n}/{len(batches)}")
    rows = []
    for line in open(done_file, encoding="utf-8"):
        for it in json.loads(line)["items"]:
            h = it.get("id")
            if h in P and it.get("error") and it.get("error") != it.get("fix"):
                rows.append([f"{C.BASE}/products/{h}", P[h]["title"], it.get("field", ""), it["error"][:200], (it.get("fix") or "")[:200]])
    return rows


def run(args):
    P = load_products()
    replace_tab("Near-Duplicate Content", near_duplicates(P))
    if C.SPELL_ENABLED: replace_tab("Spelling & Grammar", spelling(P, args.limit))
    else: log("  spelling & grammar is switched off (config.SPELL_ENABLED)")
