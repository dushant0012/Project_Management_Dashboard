# New Overview: direct developer-kit import

Source: the user-supplied `dress-outlet-sop-developer-kit` under
`Downloads/dress-outlet-sop-developer-kit-updated-2026-10-09 (1)`.
`provenance.json` records the exact source path, version and SHA-256 checksums.

`import_kit.cjs <source directory>` extracts the actual
`outputs/dress-outlet-sop-library.html`. It moves the embedded JSON and five
reference-data constants into `seed.json`. All other source HTML, CSS, renderer
functions, popup tabs, guides, screenshots, assignment forms, reports, footer and
event handlers are retained. No Main resources are used as import input.

`services/sop_new_overview_store.py` imports the snapshot transactionally into
`app.db` once. The active data source is the `sop_new_overview_*` tables:

- `sops`, `steps`, `subtasks`: complete source records. `in_department=1` marks
  the 25 Retail Customer Service and 16 Wholesale procedures (174 steps and 155
  subtasks). The other 29 records are retained for linked procedure popups.
- `documents`: knowledge, screenshot metadata, guide mappings, H05/R07 reporting
  and reference-desk records.
- `assets`: deduplicated screenshot BLOBs; JSON contains references, not Base64.
- `workspaces`: per-account edits, independently of Main.
- `meta`: direct import marker and source provenance.

Existing New Overview workspaces from the previous implementation are retained;
their image dependencies are copied into the independent asset store during the
first import. Existing Main content and saved workspaces are never overwritten.

The frontend uses Main's authentication, host theme, outer navigation, popup
container, save/export and message bridge. `sopNewOverviewDocument.ts` restricts
navigation/search to the requested two panels while preserving the source's
department introduction, original content and complete popup renderers. This
is a focused view, not a department-level security boundary.

Endpoints: `GET /api/sop/new-overview-library` and
`GET/PUT /api/sop/new-overview-workspace`. Permissions remain
`can_feature_sop_new_overview` and `can_feature_sop_new_overview_edit`.
There is no runtime dependency on the Downloads folder. Updating the source
requires a reviewed versioned import; changing seed files never resets live data.
