# Designer Option 2

Option 2 is an additional presentation of the existing Designer workflow. It uses the same field implementations, API queries, form coercion, autosave hook, widget registry, attachment actions, and component-removal flow as Option 1. No backend routes, database structures, or environment files change.

## Functional inventory

| Area | Available in Option 2 | Implementation |
| --- | --- | --- |
| Info | Style entry, sheet suggestions and row lookup; merged raw images; content type, assignee; start/due/end and three delivery dates | Existing `StyleLookup`, `MediaGrid`, `PillSelect`, `DateField`, and field controls |
| Media | URL normalization, multiple-link paste, duplicate/invalid-link feedback, preview selection, replace/remove, copy/open links, Drive browsing | Existing media components; Option 2 adds asset-removal confirmation |
| Planning | Dynamic reference blocks with titles, file links, external browse locations, and Drive selection; optional legacy sheet choices; time of day, lighting, camera, style, movement, pose, quality | `DesignerReferenceAssets`, existing planning groups, and sheet-derived options |
| Prompt | Generated instruction, manual override, rebuild/reset, reference links, copy, movable expanded editor | Existing prompt component |
| Results | Picture delivery, 4-second and final-video stages; preset/custom duration; per-asset production notes/date, approval, feedback, approval date; replacement/removal/open/copy | Existing result component with duration editing added to its card presentation |
| Overviews | All 15 registered field/group components on either board; live form binding; drag, resize, default-size reset; four layout presets; cached/permanent component removal | Existing pushed-fields store and canvas |
| Tools | Existing panel registry, search/categories, configuration, previews, panel layouts, tool attachment to tabs/section slots/canvases, custom tabs, tab reorder, cached/permanent removal | Existing `PanelHost`, `AddComponentModal`, `AttachedWidgetSlot`, and `CustomTabPanel` |
| Labels | Editable workspace, tab, card, field, and review labels | Existing header provider and persistence |
| Persistence | Local draft and server preference saves, save progress, retry on failed draft sync, reload restoration | Existing preference APIs and hooks |
| Permissions | Existing Option 1 visibility and Designer details permission; view-only form and arrangement controls | Existing authorization checks; no new permission schema |

## Presentation components

- `DesignerOptionTwo`: owns the independent draft, placement, headers, and attachment records.
- `DesignerWorkspaceShell` / `DesignerSaveStatus`: workflow navigation, guidance, actions, keyboard tabs, and feedback.
- `DesignerInfoLayout` / `DesignerSectionCard`: responsive brief and reference layout.
- `DesignerComponentPicker`: accessible picker with explicit Overview 1/Overview 2 destinations.
- `DesignerActionProvider`: opt-in confirmation for removing assets from the draft.

`DesignerDetailsModal` remains the common workflow controller. Its default dialog presentation retains Option 1's rendering. The new `studio` presentation is opt-in. CSS is scoped to Option 2; the tool gallery's responsive presentation is also opt-in.

## Data separation and responsive behavior

Option 2 uses `designer.details.option-2`, `designer.pushedFields.option-2`, `designer.headers.option-2`, `designer.option2.attached`, and `designer.option2.panel`. Layout presets use `option2.overview1` and `option2.overview2`. Existing Option 1 records and preset keys retain their original names. The shared custom-style vocabulary and connected sheet remain shared data sources.

On narrow canvases, cards stack in reading order; free positioning and resizing are available in a wider workspace. On mobile, the Tools action opens the responsive gallery. Sheet-backed choices show loading/error feedback, while the draft remains usable with manually entered values and links.

Draft saves are per-user preferences, as in Option 1; they do not introduce a new write-back operation to the source worksheet. Third-party tools keep their existing APIs and permissions.

## Verification

See `tests/designer/README.md` for the browser suites. Tests use intercepted API responses and isolated storage. The running local `/designer` route requires sign-in in a fresh browser, so real-account sheet writes and external media availability are outside the automated verification performed here.

Browser verification completed at 1440, 1280, 768, and 390 px. The parity, advanced tools/video, responsive/error recovery, permissions, and individual-control checks passed without page runtime errors. The production build and final incremental TypeScript check passed. The build reported its large JavaScript bundle warning. Option 1's form and detail tabs passed regression checks, and its draft remained unchanged after editing Option 2.

## Visual refinement of the existing workspace

The follow-up design pass changes presentation only. API calls, form state, saved preference keys, validation, generation, and action handlers are unchanged.

- A compact header and descriptive workflow tabs distinguish the two custom boards from brief, planning, and review stages. Rename controls sit at the edge of tabs, separate from the main selection target.
- The brief uses plain field labels and paired content/assignment controls. Reference images share the same section-card styling, with nested borders removed. On narrower workspaces, the brief comes first, followed by references and attached tools.
- Planning groups related controls into paired cards, with a separate reference-assets section and a dedicated prompt surface.
- Deliverable cards place a larger preview alongside review fields on desktop and stack them on smaller screens.
- Container queries account for the available workspace width, including tool panels and resized dialogs. Mobile tabs wrap into board and workflow rows; form groups and review cards stack.

All shared-component styling remains under `.designer-studio`. The additional shared CSS class names have no styling outside Option 2. No dependencies were added.

The visual refinement passed the existing parity, video/tool, responsive, permission, individual-control, and console checks. Additional visual checks covered 320 px width, dark theme, planning group boundaries with an attached tool, and a component picker inside the expanded mobile workspace. Option 1 page and dialog screenshots matched the pre-refinement captures pixel for pixel. Browser checks used isolated mocked APIs; no connected-account data was modified.

TypeScript and the production build passed after the refinement. The final CSS bundle includes the planning-card sizing fix. Vite continues to report the application’s existing large-chunk warning.

## Page and modal navigation

Option 2 opens on Overview 1, which is displayed only on the page. Overview 2, Info, Planning, Result, and custom tool tabs open in the existing resizable modal. Open details opens Info. Back to page, Escape, or selecting Overview 1 returns to the page board. The selected tab determines the presentation, so adding a custom tool tab also opens it in the modal. Form, placement, and attachment stores stay mounted across these transitions. The header summary strip has been removed.

## Dynamic Planning reference assets

Option 2's Reference assets section now supports adding, renaming, and removing blocks. Each block has a title, file URL, and a separate browse-location URL. Browse location opens the supplied HTTP(S) folder/library link in a new tab, including Dropbox, Drive, or another provider. It does not introduce account integration or an external-service file picker. Every block also offers the existing Drive picture picker.

Existing Model, Background, Scene, and Drive blocks initialize older drafts without losing their values. The first three retain their sheet choices in an optional section. `referenceAssets` stores optional block metadata within the existing preference draft; file links continue using `planningRefs`, and the original Drive block retains `sceneRef` selections. Removing a legacy block preserves its old values for overview fields. Empty block lists stay empty after reload.

Block titles, file links, and selected references feed the automatic Option 2 prompt; browse-location URLs are navigation only. Manual prompt overrides remain manual until reset. Option 1 retains its original fixed controls and prompt assembly. Invalid URLs show feedback and cannot be opened through preview/browse actions.

Reusable additions: `DesignerReferenceAssets` for block editing, and `referenceAssets.ts` for compatible defaults, coercion, URL validation, and prompt reference entries. No backend routes, database structures, dependencies, or environment files change.

Dynamic-reference verification passed for editing, valid/invalid URLs, external browse navigation, per-block Drive selection, prompt updates, reload persistence, confirmed removal, empty-list persistence, and desktop/tablet/mobile layouts. Existing date, planning, canvas, tab-order, media, save/retry, and Option 1 regression checks passed with intercepted API responses and no browser runtime errors.

The final dynamic-reference TypeScript check and production build passed. Vite still reports the existing large-bundle warning.
