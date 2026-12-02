# TDO SEO & Merchant Center audit (backend script)

One script scrapes and audits all of thedressoutlet.com and writes **one CSV per issue**.
It uses the backend's own `.venv`, `requirements.txt`, `.env` (Viktor key), `app.db` (Shopify) and
`service_account.json` - nothing extra to install.

## Run
```
cd "d:\webvory\office work\TDO OS\tdo\Product_Management_dashboard_db\backend"
.venv\Scripts\python.exe scripts\run_seo_audit.py
```
| Add to the command | What it does |
|---|---|
| *(nothing)* | Runs all steps. Stopped (sleep, network, closed window)? Run it again - it continues, no repeated rows. |
| `--status` | Steps done + output folder |
| `--step 9` | Run one step again (e.g. refresh Merchant Center). Several: `--step 5,6,13` |
| `--from 6` | Step 6 to the end |
| `--fresh` | New run: new dated folder, all steps again |
| `--test 100` | Quick test, 100 items per step, written to the TEST sheet (not the master sheet) |
| `--upload seo_audit_output\latest` | Push a finished CSV folder to the Google Sheet |

Keep the PC awake while it runs. Full run ~22-28 h (step 3 = every product page);
faster: run `--step 4` and `--step 8` in two more windows at the same time.

## Output: Google Sheet "TDO - SEO Master Dashboard"
https://docs.google.com/spreadsheets/d/11IQDaE7-qq4cHweOLM2dv9K4TpNI3YpFkk9V84L0jII
- Results are written to the sheet **as each step finishes** (product pages: every 100 products).
- **Existing tabs are never renamed or cleared** - the script only ADDS rows under the tab's own column headers and
  skips URLs that are already in the tab. `404 - Dead Products` goes into the existing tab
  `Thedressoutlet.com-404 Error` (mapping in `config.py` → `TAB_MAP`).
- Tabs that do not exist are **created** (dark header); those tabs belong to the script and are refreshed each run.
- `Audit Summary` tab: every issue, rows found, recommended fix, status, link to the tab, date.
- `--test` runs write to the old audit sheet (`TEST_SHEET_ID`), never to the master sheet.
- A local CSV copy is also kept in `backend\seo_audit_output\<date>\` (backup). Sheet off: set env `SEO_AUDIT_OUTPUT=csv`.
- **Access:** the sheet must be shared as **Editor** with `tdo-ops@email-agent-491107.iam.gserviceaccount.com`
  (the backend service account), or "anyone with the link: Editor".

## Steps
1 Shopify export · 2 Sitemap · 3 Product pages · 4 Image files · 5 Old URLs (Search Console 404s + Shopify redirects) ·
6 Site-wide · 7 Collections · 8 Orphans + crawl depth · 9 Merchant Center (Viktor) · 10 Accessibility ·
11 Near-duplicate content · 12 Retail vs wholesale · 13 Remove repeats + `Audit Summary` tab.

Switched off for now (in `config.py`): spelling & grammar (`SPELL_ENABLED`, needs an AI key) and
page speed (`PAGESPEED_ENABLED`, needs `PAGESPEED_API_KEY` in .env).

Search Console 404 list: `seo_audit_data\gsc_404_raw.txt` (export from SEO dashboard → Pages; a newer one can be saved as `gsc_pages.json`).
Thresholds (title 30-60, meta 70-160, thin < 50 words, slow > 1.5 s, image > 1 MB, depth 3, GTIN vendor) are in `config.py`.
