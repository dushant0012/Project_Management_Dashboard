# What belongs in this repo

Keep the repo small so four people can work in it without stepping on each other.

**Belongs here:** application code (`backend/`, `frontend/`), tests, deploy files (`deploy/`, `.github/`), docs, and small seed/config JSON the app needs to start.

**Does not belong here:**
- Secrets of any kind: `.env`, service-account files, OAuth client files, tokens, private keys. They live only on the server. If one is ever committed, rotate it, do not just delete it.
- Databases and their backups (`*.db`, `backend/backups/`) and server upload copies (`backend/uploads.*`).
- Working spreadsheets and exports (`*.xlsx`, `*.csv`, one-off `*_export.py` / `redo.py` style scripts). Put reusable scripts in `backend/scripts/`; keep data in Google Sheets or on the server. (Some already in the repo are still waiting to be removed.)
- Vendored third-party projects (for example `stylehub-canva-bridge`). Give them their own repo.

**Workflow**
1. Pushing to `main` deploys (see `.github/workflows/deploy.yml`), so test locally before you push.
2. For anything risky or shared, branch from `dev` and open a pull request into `dev` (then `dev` into `main`). CI runs on pull requests into `main` and `dev`: backend syntax check and tests, frontend tests, TypeScript check and build.
3. A reviewer should look at pull requests before they merge. Branch protection on `main` is recommended but is the owner's call; until it is on, nothing stops a direct push.
