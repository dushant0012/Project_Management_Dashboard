# Running the background jobs in a separate worker (optional)

Today one process (`uvicorn main:app`) serves the pages **and** runs about 30 scheduled syncs
(Shopify, Faire, Freshdesk, Klaviyo, inventory, audits ...). A heavy sync can slow the pages down, and a
crash takes both down. This change lets you split them. **Nothing changes until you set `BACKGROUND_JOBS`.**

## The setting

| `BACKGROUND_JOBS` | What the process does |
|---|---|
| `all` (default) | Pages + every job, exactly as before |
| `web` | Pages only, plus the small cache warmers the pages depend on |
| `worker` | Jobs only. Start it with `python worker.py` |

An unknown value falls back to `all`, so a typo never switches the jobs off.

Stays with the web process (in `all` and `web`): the 2-hourly cache reset, the Shopify/SOP/OOS cache
warmers and the Products warm-up. Pages read the caches these fill.
Moves to the worker (in `all` and `worker`): every other sync loop and scheduler (APScheduler jobs, content sync,
custom-page connections, shipping, Workfolio screenshots, Freshdesk, inventory, audits, and so on).
The full list is the `spawn_job(...)` / `start_job(...)` calls in `backend/main.py`.

## Turn it on (test on a staging copy first)

Never run the worker while the web process is still in `all` mode, or every job runs twice.

1. Deploy this code. Nothing changes (`all`).
2. Install the worker unit: copy `deploy/product-management-worker.service.example` to the server, fill in the paths.
3. Stop the web service, set `BACKGROUND_JOBS=web` in its environment, start it again.
4. Start the worker: `systemctl enable --now product-management-worker`.
5. Check: the web log shows `[BG] BACKGROUND_JOBS=web` and several `[BG] skipped job` lines; the worker log shows
   `[BG] BACKGROUND_JOBS=worker` and the sync lines. Open the dashboard and check the Sync / Inventory / Klaviyo tabs.

## Turn it off (roll back)

Stop the worker, set the web service back to `BACKGROUND_JOBS=all` (or remove the line), restart the web service.

## Things to know

- Both processes use the same SQLite files and Redis, as before. Keep one worker only; `worker.py` takes a lock file
  (`backend/worker.lock`) so a second copy refuses to start. The lock does not work on Windows.
- The web mode skips the APScheduler, so jobs that web code adds to it later would not run. Only `main.py` uses it today.
- Deploys: `deploy.yml` restarts only the web service. Restart the worker too after a deploy
  (`systemctl restart product-management-worker`), or it keeps running old code.
- This was unit-tested (`test_background_mode.py`) and the code compiles, but it was **not** run end to end against the
  real databases. Try it on staging before production.
