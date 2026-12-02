# Nginx for the production frontend

`tdowebapp.conf` in this folder is **reference, not live**. The serving layer
runs on the VPS and is not deployed from this repository, so editing this file
alone changes nothing in production. Someone with server access has to apply it.

## Why it matters

The `Failed to fetch dynamically imported module` incidents were caused by the
deployment deleting old hashed chunks (fixed in
`.github/workflows/deploy.yml`). Three supporting guarantees live only in nginx:

| Guarantee | Why |
| --- | --- |
| `index.html` is never cached | It maps routes to hashed chunk names. A cached copy points at chunks that may be past retention — the same failure, from a different direction. |
| `/assets/*` cached one year, `immutable` | The filename changes whenever the contents change, so this is safe, and it is what keeps old sessions fast. |
| A missing `.js` returns **404**, not `index.html` | An SPA fallback that answers a script request with HTML makes the browser report a *MIME type* error. The real cause — the file is gone — never appears in the logs. |

## Checking what production does today

Run these before changing anything; they say whether nginx is already correct.

```bash
# index.html must NOT be cacheable
curl -sI https://tdowebapp.dtlamarketing.com/ | grep -i 'cache-control'
# want: no-store (or at minimum no-cache, must-revalidate)

# a hashed asset should be immutable and served as JavaScript
curl -sI https://tdowebapp.dtlamarketing.com/assets/<real-file>.js \
  | grep -iE 'cache-control|content-type'
# want: public, max-age=31536000, immutable  +  application/javascript

# THE IMPORTANT ONE: a missing chunk must 404, not 200
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' \
  https://tdowebapp.dtlamarketing.com/assets/does-not-exist-abc123.js
# want: 404
# 200 text/html  => the SPA fallback is swallowing missing assets
```

## Applying

```bash
sudo cp deploy/nginx/tdowebapp.conf /etc/nginx/sites-available/tdowebapp
sudo ln -sf /etc/nginx/sites-available/tdowebapp /etc/nginx/sites-enabled/tdowebapp
sudo nginx -t          # must pass before reloading
sudo systemctl reload nginx
```

`nginx -t` failing means the config is rejected and the running server is
untouched — reload only after it passes.

## Before you copy it over

This file was written from the repository, not from the live server. Check
against the current config first:

- The TLS block is a placeholder. Keep the certbot-managed `ssl_certificate`
  lines the server already has.
- `root` assumes `/root/Product_Management/frontend/dist`. Confirm it.
- If the live config carries anything not represented here (rate limits, auth,
  extra proxied paths, other server blocks), merge rather than replace.
