# Audit Template

The active audit board for Google health (`/audit`) and Audit Template
(`/audit-template`) is `pages/AuditPage.tsx`. The routes pass different audit
keys. The board in this folder is an earlier extraction of that UI.

```text
audit_template/
  index.ts                   Public board and data types
  AuditTemplateBoard.tsx     Page state, filters, mutations and composition
  types.ts                   Audit rows, API payload, status and view types
  config.tsx                 Categories, statuses, columns and popup blocks
  helpers.ts                 Row parsing, grouping, dates and progress
  page/
    PageHeader.tsx           Title, search, notifications, tabs and New check
    storage.ts               Board order and collapsed-column preferences
  views/
    SheetView.tsx            Spreadsheet rows and selection
    BoardView.tsx            Status columns and drag-and-drop
    cells.tsx                Shared priority/status/date/progress cells
    types.ts                 Shared view props
  hooks/
    useAuditData.ts          Load live rows and subscribe to audit updates
    useHistory.ts            Fetch a check's activity history
  popup/
    AuditPopup.tsx           Check details, subtasks, tags and activity
    NewCheck.tsx             New-check form and suggested ID
    MissingCheck.tsx         Deleted or invalid check-link state
```

`merchant_center_template` is the parent of `merchant_center`. The backend
links inherited checks by ID and keeps each child's progress and local checks
in that child's audit. To register another child, give its `AUDITS` entry a
`parent_key` and pass its key as the route's `auditKey` prop. The Google Sheet
connection is managed from Audit Template.

`HEALTH_AUDIT_KEYS` registers the HealthHub dashboards as children. Their
existing health data remains in each dashboard, and template checks are shown
under matching status columns or appended columns. Inherited checks follow
the parent status until someone sets a status on that dashboard.
Groups created in Audit Template appear on its children. A group created on
a child belongs to that dashboard, along with any checks added there.

Column visibility, ordering, custom fields, emoji and colors stay in the shared
`panelColumns/PanelColumnControls` component. Connection settings reuse
`audit/AuditConnection`; menus, popup primitives and styling reuse
`task_management`. Keep those shared behaviors in their owning components.
