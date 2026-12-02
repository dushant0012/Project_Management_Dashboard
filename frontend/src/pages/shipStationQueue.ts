import type { ShipStationException } from "../lib/api";

export type QueueTab = "action" | "mine" | "waiting" | "resolved" | "review";
export type QueueFocus = "all" | "overdue" | "due_today_no_label" | "no_carrier_acceptance" | "urgent_unassigned";

export interface QueueFilters {
  tab: QueueTab;
  focus: QueueFocus;
  query: string;
  store: string;
  issue: string;
  owner: string;
  openOnly: boolean;
  myIdentities: readonly string[];
}

export const UNASSIGNED_FILTER = "__unassigned__";
export const normalizeIdentity = (value: string) => value.trim().toLocaleLowerCase();
export const isUnassigned = (value: string) => !value.trim() || normalizeIdentity(value) === "unassigned";
export const isWaiting = (row: ShipStationException) => normalizeIdentity(row.stage) === "waiting" && !row.is_closed;

export function defaultQueueFilters(myIdentities: readonly string[] = []): QueueFilters {
  return { tab: "action", focus: "all", query: "", store: "", issue: "", owner: "", openOnly: true, myIdentities };
}

/** The API supplies operational flags and default deadline/risk ordering.
 * Keep those facts intact; pending age is never converted into a deadline. */
export function filterQueue(rows: readonly ShipStationException[], filters: QueueFilters): ShipStationException[] {
  const needle = normalizeIdentity(filters.query);
  const identities = new Set(filters.myIdentities.map(normalizeIdentity).filter(Boolean));

  return rows.filter(row => {
    if (filters.store && row.store !== filters.store) return false;
    if (filters.issue && row.issue_family !== filters.issue) return false;
    if (filters.owner === UNASSIGNED_FILTER && !isUnassigned(row.assignee)) return false;
    if (filters.owner && filters.owner !== UNASSIGNED_FILTER && row.assignee !== filters.owner) return false;
    if (filters.openOnly && row.is_closed) return false;

    if (filters.focus !== "all") {
      // Global KPI flags may include actionable orders also requiring data review.
      if (!row[filters.focus]) return false;
    } else {
      if (filters.tab === "action" && filters.openOnly && !row.is_actionable) return false;
      if (filters.tab === "mine" && (isUnassigned(row.assignee) || !identities.has(normalizeIdentity(row.assignee)))) return false;
      if (filters.tab === "waiting" && !isWaiting(row)) return false;
      if (filters.tab === "resolved" && !row.is_closed) return false;
      if (filters.tab === "review" && !row.needs_review) return false;
    }

    if (!needle) return true;
    return [row.order_number, row.store, row.issue_type, row.assignee, row.stage,
      row.next_action, row.last_event, row.status, row.sku, row.tracking_number]
      .some(value => normalizeIdentity(value || "").includes(needle));
  });
}

export const uniqueOrderCount = (rows: readonly ShipStationException[]) => new Set(rows.map(row => row.id)).size;

/** Spreadsheet programs can interpret formulas even in quoted CSV cells. */
export function csvCell(value: string | number | null | undefined): string {
  let text = value == null ? "" : String(value);
  if (/^[\s\uFEFF]*[=+@-]/u.test(text) || /^[\t\r\n]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function queueCsv(rows: readonly ShipStationException[]): string {
  const header = ["Priority", "Order", "Store", "Issue", "Shipping deadline", "Queue deadline",
    "Deadline type", "Last event", "Last event at", "Owner", "Follow-up date (UTC)",
    "Working status", "Next action", "Needs data review"];
  const body = rows.map(row => [row.priority_label, row.order_number, row.store, row.issue_type,
    row.shipping_deadline, row.deadline_at, row.deadline_kind, row.last_event, row.last_event_at,
    row.assignee || "Unassigned", row.due_date, row.stage, row.next_action, row.needs_review ? "Yes" : "No"]);
  return [header, ...body].map(cells => cells.map(csvCell).join(",")).join("\r\n");
}
