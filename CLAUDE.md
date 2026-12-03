## Project environment: MacBook and Windows (read first in every session)
The same project is used on two computers. Only the local folder path differs.
- **MacBook (macOS):** `~/Desktop/Product_Management_dashboard_db`
- **Windows PC:** `C:\Product_Management_dashboard_db`

Rules:
1. Identify the current operating system first.
2. Use the matching path above. Verify that the directory exists and contains the expected project files (for example `backend/`, `frontend/`, `.git`), then confirm the active directory before running any command.
3. Never assume a path from one computer exists on the other, and never assume knowing a path means you can access it. If the folder is not connected to Claude, ask the user to connect it with **Add folder** in the Claude Desktop app.
4. Never create a new project directory when the existing one is unavailable, and never work in a different or temporary directory without the user's permission. Do not start the application or run commands until the directory is verified.
5. Both computers use the GitHub repository `dushant0012/Project_Management_Dashboard`. Before changes: check the current branch, the git remote, and the working tree for uncommitted changes. Never overwrite or discard local changes. Synchronise with GitHub carefully. Do not assume changes made on one computer are on the other.
6. Maintain conversation context when switching computers. The project is the same; only the local folder changes. If the folder is unavailable, ask rather than guess.

Testing for every task:
- Check TypeScript errors and run the relevant tests.
- Verify frontend and backend functionality, and check that existing features still work.
- Do not push untested code.

Starting the app for testing: when the project folder is connected on the user's computer, start the backend and frontend there for testing and report the local URL.

## Mandatory: local verification and approval before any push (overrides the deploy lines below)
- Before pushing any code to Git, run the project locally and verify that all changes work correctly.
- After local development and testing are complete, always ask the user for confirmation before pushing to Git. Do not push any code or create a Git commit without explicit approval from the user.
- The "deploy after each task" and "push to main" lines below only apply after this approval is given.

- Once you complete a task, you must deploy the updated code to the server.
- Before deployment, always check for and resolve all TypeScript errors.
- Never push or deploy code without thoroughly testing it first.
- You are responsible for testing everything yourself and ensuring all functionality works as expected.
- After deployment, log in to the live application and verify that everything is working correctly, including all updated features and existing functionality.
- Do not consider a task complete until post-deployment verification is successfully completed.

These are the details below
https://tdowebappv2.dtlamarketing.com
email: felyasof@thedressoutlet.com
password: manager123

## Deployment target (important)
- The live site https://tdowebappv2.dtlamarketing.com is served from `/root/Product_Management_Farzan/frontend/dist` (backend service `product-management-farzan`, port 8001) on the server `root@177.7.59.175` (SSH works with the local key).
- That folder is a clone of a DIFFERENT repo: `github.com/dushant0012/Project_Management_Dashboard` (not `careersdtlamarketing-bit/Product_Management_dashboard_db`). Pushing to this repo's `main` runs a workflow that only deploys `/root/Product_Management` and does NOT change the live site. A green run proves nothing.
- Check existing commits in that repo first (`git log origin/main`); someone may have already made the change.
- Verify: the `/assets/index-*.js` hash in the live `index.html` must change and contain the new text; then check the signed-in app.
- ALWAYS deploy through git. Auto deployment runs on push to `main` of the `dushant0012/Project_Management_Dashboard` repo (its `.github/workflows/deploy.yml`). Commit, push to that repo's `main`, wait for the workflow run to finish successfully, then verify on the live site. Do NOT hand-edit, pull or build on the server over SSH to deploy; use SSH only to investigate or diagnose a failed deploy, and ask the user first before any manual server change.
- Before pushing, check that repo's remote/branch (`git remote -v`) and `git log origin/main` for existing commits. A push to `careersdtlamarketing-bit/Product_Management_dashboard_db` does NOT update the live site.

## At the start of every session
- Before making any change, pull the latest code: `git fetch` then `git pull` on the deploy repo (`dushant0012/Project_Management_Dashboard`, branch `main`). Check `git remote -v` to confirm you are on the right remote, and do not start work on stale code.

## Branching
- Work on the `main` branch directly. Do not create a new branch.
