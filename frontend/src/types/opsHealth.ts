/** Bot health pages (backend/routes/ops_health.py → HealthPage). */
export type OpsHealthKind = "inventory" | "customer-service" | "listings" | "returns" | "oos" | "images" | "order-shipping" | "order-shipping-requests" | "order-shipping-exceptions" | "order-shipping-vchecks" | "order-shipping-vendors" | "order-shipping-runs" | "order-shipping-ignore";
export type HealthLevel = "RED" | "YELLOW" | "OK";
export type HealthStatus = HealthLevel | "SNOOZED";
export type HealthTone = "neutral" | "good" | "warn" | "bad" | "info" | "muted";

export type HealthAuditStatus = "error" | "warning" | "passed" | "open";
export interface AuditBoardGroup { key: string; label: string; color: string }
export interface HealthAuditBoard {
  statuses: Record<HealthAuditStatus, string>;
  board_groups?: AuditBoardGroup[];
  hidden_board_columns?: Record<string, string>;
  items: { id: number; position?: number; data: Record<string, string>; inherited: boolean; custom_fields: { label: string; value: string }[] }[];
}

export interface HealthField { label: string; value: string; note: string | null; url: string | null }

export interface HealthDetail {
  title: string;
  subtitle: string;
  status: HealthStatus | null;
  fields: HealthField[];
  /** Rows behind a check beyond the 25 shown. */
  more: number;
  note: string | null;
  table: { title: string; columns: string[]; rows: string[][] } | null;
  link: { label: string; url: string } | null;
}

export interface HealthCard {
  id: string;
  /** The sheet's own ID for the item (case, return, style …): its subtasks are saved under it. Empty on a page stored before keys existed. */
  key: string;
  level: HealthLevel;
  title: string;
  tag: string | null;
  age: string;
  what: string;
  tags: { text: string; tone: HealthTone }[];
  detail: HealthDetail;
  /** Order Shipping's tab pages: every sheet column as text, and what the Store / Type / Owner dropdowns filter by. */
  cells?: string[]; facets?: Record<string, string>;
}

export interface HealthColumn { key: string; title: string; hint: string; ok: string; tone: HealthTone; cards: HealthCard[] }

export interface HealthCheck {
  id: string;
  name: string;
  level: HealthLevel;
  status: HealthStatus;
  count: number;
  flag_at: number;
  unit: string;
  kind: string;
  todo: string;
  label: string;
  detail: HealthDetail;
}

export interface HealthPage {
  kind: string;
  title: string;
  fetched_at: string;
  overall: HealthLevel;
  headline: string;
  summary: string;
  checks: HealthCheck[];
  nums: { value: string; label: string }[];
  bots: { ok: boolean; text: string }[];
  columns: HealthColumn[];
  footer_summary: string;
  footer: { name: string; status: string; tone: HealthTone }[];
  /** Lists beside the health checks (Image Health); pages without them send none and show the footer instead. */
  sections?: { title: string; chips: { text: string; tone: HealthTone }[] }[];
  sheet_heads?: string[];
  sheet_options?: Record<string, string[]>;
  inventory_activity?: {
    today: string;
    by_day: Record<string, { files: number; succeeded: number; skus_changed: number }>;
  } | null;
  warning: string | null;
}
