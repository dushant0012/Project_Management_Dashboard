---
type: "query"
date: "2026-10-29T06:06:02.827543+00:00"
question: "Fix Closeouts conflicting prices blocking NEXT DAY marker sync"
contributor: "graphify"
outcome: "useful"
source_nodes: ["backend/services/dispatch_board_service.py", "backend/test_dispatch_board.py", "sync_operational_sheet", "_apply_closeout_matches"]
---

# Q: Fix Closeouts conflicting prices blocking NEXT DAY marker sync

## Answer

Root cause: _apply_closeout_matches raised DispatchImportError for duplicate SKU+Style prices before sync_operational_sheet stored pickup_next_day_row. Changed conflicts to log and skip only ambiguous Pickup matches, preserving their existing G/H values while syncing all other data. Restarted API and ran the connected page sync successfully: pickup_next_day_row=33, pickup_lines=23, picklist_lines=103, risk_cases=112. All 40 dispatch tests pass.

## Outcome

- Signal: useful

## Source Nodes

- backend/services/dispatch_board_service.py
- backend/test_dispatch_board.py
- sync_operational_sheet
- _apply_closeout_matches