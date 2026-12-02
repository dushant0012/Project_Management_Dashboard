r"""TDO full SEO / Merchant Center audit. Results: backend/seo_audit_output/<date>/<Tab>.csv (+ latest/).

Run from the backend folder with the backend venv:
  .venv\Scripts\python.exe scripts\run_seo_audit.py              run every step (continues where it stopped)
  ... run_seo_audit.py --status                      steps done + output folder
  ... run_seo_audit.py --step 9                      run one step again (or --step 5,6,13)
  ... run_seo_audit.py --from 6                      step 6 to the end
  ... run_seo_audit.py --fresh                       new run (new dated folder, all steps)
  ... run_seo_audit.py --test 100                    quick test, 100 items per step -> seo_audit_output/test/
  ... run_seo_audit.py --upload seo_audit_output/latest   push CSVs to the Google Sheet
"""
import argparse, datetime, importlib, os, sys, time, traceback
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "seo_audit"))
import config as C
sys.path.insert(0, os.path.join(C.ROOT, "steps"))
import common
from common import log, save_state, state

STEPS = {1: ("s01_export", "Shopify export (products, collections, redirects, wholesale)"),
         2: ("s02_sitemap", "Sitemap + Missing from Sitemap"),
         3: ("s03_pages", "Product page checks (~14-16 h, resumable)"),
         4: ("s04_images", "Every image file (Broken Images)"),
         5: ("s05_old_urls", "Old URLs: Search Console 404s + Shopify redirects"),
         6: ("s06_sitewide", "Site-wide checks"),
         7: ("s07_collections", "Collections + pagination"),
         8: ("s08_crawl", "Orphans + crawl depth"),
         9: ("s09_merchant", "Merchant Center via Viktor + landing pages"),
         10: ("s10_speed_a11y", "Accessibility (page speed: off)"),
         11: ("s11_content", "Near-duplicate content (spelling: off)"),
         12: ("s12_wholesale", "Retail vs wholesale duplicates"),
         13: ("s13_finalize", "Remove repeats, Summary.csv, output/latest (+ sheet upload)")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--step"); ap.add_argument("--from", dest="start", type=int, default=1)
    ap.add_argument("--status", action="store_true"); ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--test", type=int, default=0); ap.add_argument("--skip-download", action="store_true")
    ap.add_argument("--upload")
    a = ap.parse_args()
    a.limit = a.test
    if a.upload:
        import upload; upload.upload(a.upload); return
    if a.test:   # separate state, local folder AND sheet - a test never writes to the master sheet
        common.STATE_FILE = os.path.join(C.DATA, "state_test.json")
        common.SHEET_ID = C.TEST_SHEET_ID
        st = {}; save_state({"run_date": "test"})
    st = state()
    if a.status:
        print("Google Sheet:", f"https://docs.google.com/spreadsheets/d/{common.SHEET_ID}", f"(output: {C.OUTPUT_MODE})")
        print("local copy  :", os.path.join(C.OUTPUT, st.get("run_date", "(not started)")))
        for n, (_, desc) in STEPS.items(): print(f"{n:>2}. {desc:<62} {st.get('steps', {}).get(str(n), '-')}")
        return
    if a.fresh: st = {}; save_state(st)
    todo = [int(x) for x in a.step.split(",")] if a.step else [n for n in STEPS if n >= a.start]
    for n in todo:
        mod, desc = STEPS[n]
        if not a.step and not a.test and st.get("steps", {}).get(str(n), "").startswith("done"):
            log(f"step {n} already done - skip ({desc})"); continue
        log(f"===== STEP {n}: {desc}")
        t0 = time.time()
        try:
            importlib.import_module(mod).run(a)
        except SystemExit as e:
            log(f"step {n} stopped: {e}")
            if a.step: raise
            continue
        except Exception:
            log(f"step {n} FAILED:\n{traceback.format_exc()}"); continue
        st = state(); st.setdefault("steps", {})[str(n)] = f"done {datetime.datetime.now():%Y-%m-%d %H:%M} ({round((time.time() - t0) / 60)} min)"
        save_state(st)
    log(f"finished. Sheet: https://docs.google.com/spreadsheets/d/{common.SHEET_ID}")


if __name__ == "__main__":
    main()
