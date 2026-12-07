import type { PopupTab } from "../../popup/Popup";
import type { FieldType, FieldValue, TreeRow } from "../../types";
import type { Health } from "../../ui/StatusBadge";

/** One rule the audit runs on every row. A row's status is its worst failed rule. */
export interface AuditCheck {
  key: string;
  /** Short name shown in the pop-up, e.g. "Low click rate". */
  label: string;
  severity: Exclude<Health, "good" | "idle">;
  /** Rows the rule is about (default: all rows). */
  applies?: (row: TreeRow) => boolean;
  /** True when the row FAILS the rule. */
  fails: (row: TreeRow) => boolean;
  /** One sentence with the row's numbers, shown under the label. */
  explain?: (row: TreeRow) => string;
  /** How to fix it, one step per line. Becomes the task's checklist. */
  fix?: string[] | ((row: TreeRow) => string[]);
  /** What only a person can do for the fix (approve, log in, decide). Shown on the proposal. */
  human?: string;
}

export interface Finding {
  check: AuditCheck;
  message: string;
  /** Where it came from when not one of the page's own checks (e.g. "Email board"). */
  source?: string;
  /** Title of the task the source already planned for it. */
  taskTitle?: string | null;
}

export interface AuditedRow {
  health: Health;
  findings: Finding[];
  /** Findings someone dismissed; they don't count towards the status. */
  dismissed: Finding[];
}

export interface AuditConfig {
  /** Must match the backend source key (backend/v2/sources). */
  key: string;
  /** The page's bot (Task Management bot id). Approving a proposal gives it the task. */
  bot?: string;
  title: string;
  description: string;
  nameLabel?: string;
  searchPlaceholder?: string;
  defaultDays?: number;
  checks: AuditCheck[];
  /** Rows with nothing to judge (e.g. no sends in range) get the neutral status. */
  isIdle?: (row: TreeRow) => boolean;
  idleLabel?: string;
  /** What to call nested rows when summarising them, e.g. ["email", "emails"]. */
  childNoun?: [string, string];
  /** Fields worked out from the summed totals (rates can't be summed). */
  deriveTotals?: (sums: Record<string, number>) => Record<string, FieldValue>;
  stats: { label: string; key: string; type: FieldType; hint?: string }[];
  hiddenColumns?: string[];
  /** Which sections the page shows (default: all). Plan left out = its tasks show in Tasks: one place for tasks. */
  sections?: ("audit" | "plan" | "tasks" | "audits" | "skills" | "connections")[];
  initialSort?: { id: string; desc: boolean };
  /** The Audit Board view (columns by status / fix / group / owner, set in Customize → Board). Only SEO, Customer Service and Ads. */
  auditBoard?: boolean;
  popup: {
    /** What one record is called in the pop-up header, from the row (e.g. "Flow"). */
    kindOf?: (row: TreeRow) => string;
    /** Metrics shown as big numbers at the top of the Overview tab. */
    highlight: string[];
    /** Text fields shown as small pills next to the status in the pop-up header. */
    badgeFields?: string[];
    /** Tabs after Overview, in order. */
    tabs: PopupTab[];
  };
}
