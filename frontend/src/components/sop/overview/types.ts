import type { ReactNode } from "react";

/* ── SOP Overview component contract ───────────────────────────────────────
 * The same idea as the W List and Designer contracts: one wide context object
 * passed to every pushable body, so a card renders identically whether it sits
 * in its home tab or on the Overview board.
 *
 * The heavy existing sections (SOP steps, Activity, History, Resources,
 * Insight) arrive as ReactNode SLOTS rather than being re-implemented. They are
 * already rendered by `renderSopSection` / `renderChecklistSection` and friends
 * inside the drawer, and reimplementing them here would create a second copy
 * that drifts the first time either is edited. Passing the node keeps exactly
 * one implementation.
 */
export type SopFieldCtx = {
  /** The task row this drawer is open on. */
  row: any;
  taskName: string;
  isSubtask: boolean;

  /** Rendered sections, handed over by the drawer. Null when the current user
   *  cannot view that section — the card then shows a quiet placeholder rather
   *  than an empty frame that looks broken. */
  sopSlot: ReactNode;
  checklistSlot: ReactNode;
  historySlot: ReactNode;
  resourcesSlot: ReactNode;
  insightSlot: ReactNode;
  /** The Asset tab's Subtasks list. Null on a subtask's own popup. */
  subtasksSlot: ReactNode;

  /** The subtask workflow board. Only real when the task HAS subtasks — the
   *  Workflow tab itself only appears then, and the card says so otherwise
   *  rather than drawing an empty board. */
  workflowSlot: ReactNode;

  /* Assets is TWO sections in the Asset tab, not one — the assignee's links and
     the employees' — so it is two components here. Splitting them is the point:
     a manager who only ever checks what employees added can put that one card on
     the board without dragging the other along with it. */
  /* The COMPACT pair, exactly as the Asset tab draws them: read-only, just the
     assets and links that exist. */
  assignedAssetsSlot: ReactNode;
  employeeAssetsSlot: ReactNode;
  /* The FULL pair, exactly as the Resources tab draws them: the same two cards
     with their upload rows and link fields. Same underlying component and the
     same state — only the editable/read-only face differs, which is precisely
     what makes them two different things to put on a board. */
  resourcesAssignedSlot: ReactNode;
  resourcesEmployeeSlot: ReactNode;
};

/** Which drawer tab a component was lifted out of. `overview` is absent on
 *  purpose: it is the surface things are pushed TO, never a source. */
export type SopFieldTab = "asset" | "sop" | "workflow" | "activity" | "history" | "resources" | "insight";

export type SopFieldDef = {
  id: string;
  label: string;
  tab: SopFieldTab;
  /** Content that is inherently wide — a week grid, a chart, a workflow board.
   *  Squeezed into half a board it either scrolls sideways or collapses its
   *  columns onto each other, and leaves dead space below either way. A wide
   *  component takes the full lane and a row of its own. */
  wide?: boolean;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  Body: React.FC<{ ctx: SopFieldCtx }>;
};
