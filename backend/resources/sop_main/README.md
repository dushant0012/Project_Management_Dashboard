# SOP Main library

`library.html` is the rendering template derived from developer-kit 1.5.0,
`dress-outlet-sop-developer-kit-updated-2026-10-09`. Its data script is empty.
There is no runtime dependency on the original Downloads directory. The app.db
tables, not this template or the bootstrap seed, are the active data source.
The dated company/library footer label has been removed from all views and exports.

This resource is outside public static directories. `/api/sop/main-library`
checks the Main permission and fills the template from app.db. The frontend uses
a sandboxed document and the host dashboard theme. `/api/sop/main-workspace`
reads/saves the authenticated user's personal workspace; editing requires the
separate Main edit permission. Migration does not turn private edits into shared
team content. The old preference API delegates to this same app.db store for
compatibility with tabs already open during deployment.

## Storage and migration

- `sop_main_sops`, `sop_main_steps`, `sop_main_subtasks`: 70 base procedures,
  300 workflow steps and 250 subtasks; extensible fields remain JSON per record.
- `sop_main_documents`: knowledge, reference-desk records, screenshot metadata,
  guide mappings and reporting datasets.
- `sop_main_assets`: deduplicated screenshot bytes (SQLite BLOBs), MIME and size.
  Persisted JSON holds image references, not Base64. Data URLs are reconstructed
  only for the existing isolated renderer and self-contained HTML exports.
- `sop_main_workspaces`: personal edits keyed by user ID, with custom-image
  references. The server never accepts client-supplied internal asset references.
- `sop_main_meta`: seed import marker.

`seed.json` is the immutable bootstrap/migration copy of the supplied kit,
extracted mechanically with `node resources/sop_main/extract_seed.cjs`. It is
outside public static directories and imported only when initializing/upgrading
the store. Changing it does not overwrite existing database records.

Run `python -m services.sop_main_store` from `backend` to initialize app.db and
migrate existing `sop.main.workspace.v1` preferences. Migration is additive,
transactional and idempotent. Legacy hitl.db records are retained as recovery
copies, never updated by new saves or reapplied over app.db workspaces. Unmigrated
accounts are also imported on first load. Back up app.db using SQLite's backup
API (including image BLOBs); do not copy only the main file while WAL writes run.

The original HTML export, CSV import, links, printing, guides and reports remain
available. Instructions do not grant authority to execute live service actions.

## New Overview

New Overview has its own direct developer-kit import and database content store.
See `../sop_new_overview/README.md`. It shares only the dashboard integration
shell and low-level image/JSON helpers with Main, not Main's records or template.
