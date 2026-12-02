/*
 * ShipStation Exceptions in the shared health layout (HealthHub), a child of the Audit Template like the other
 * audit-style pages. The issue an exception is about (the page's Issue dropdown: missing label, no carrier acceptance…) is the board's column;
 * a card opens the page's own exception dialog. The classic queue table stays behind the Audit view | Classic switch.
 * Queue tabs, search and filters of the page still decide which exceptions are listed.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { ShipStationException } from "../../lib/api";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

type Family = ShipStationException["issue_family"];
// The same issues as the page's Issue dropdown, in its order.
const FAMILIES: { key: Family; title: string; hint: string; tone: HealthTone; color: string }[] = [
  { key: "missing_label", title: "Missing label", hint: "No shipping label created yet", tone: "warn", color: "#F59E0B" },
  { key: "no_acceptance", title: "No carrier acceptance", hint: "Label made, carrier has not accepted", tone: "bad", color: "#E5484D" },
  { key: "no_movement", title: "No shipment movement", hint: "Accepted but not moving", tone: "info", color: "#3B82F6" },
  { key: "inventory_hold", title: "Inventory hold", hint: "Order held for inventory", tone: "neutral", color: "#8B5CF6" },
  { key: "other", title: "Other issues", hint: "Anything else flagged", tone: "muted", color: "#8A93A3" },
];
const LEVEL: Record<string, HealthLevel> = { Critical: "RED", High: "YELLOW" };

function toHubModel(rows: ShipStationException[], onOpen: (row: ShipStationException) => void): HubModel {
  const columns: HubColumn[] = FAMILIES.map(family => ({
    key: `issue:${family.key}`, title: family.title, hint: family.hint, ok: "No exceptions", tone: family.tone, color: family.color,
  }));
  const keys = new Set<string>(FAMILIES.map(family => family.key));
  const items = rows.map((row): HubItem => {
    const family = keys.has(row.issue_family) ? row.issue_family : "other";
    const field = (label: string, value: string | number) => ({ label, value: String(value || "—"), note: null, url: null });
    const tags: HubItem["tags"] = [];
    if (row.stage) tags.push({ text: row.stage, tone: "info" });
    if (row.assignee) tags.push({ text: row.assignee, tone: "neutral" });
    return {
      id: `ss:${row.exception_id}`, level: LEVEL[row.priority_label] ?? "OK", column: `issue:${family}`,
      title: `${row.store} · ${row.order_number}`, tag: row.priority_label,
      age: Number.isFinite(row.age_hours) ? (row.age_hours >= 48 ? `${Math.floor(row.age_hours / 24)}d` : `${Math.round(row.age_hours)}h`) : "",
      what: [row.issue_type, row.root_cause].filter(Boolean).join(" · "), tags, openProduct: () => onOpen(row),
      detail: { title: `${row.store} · ${row.order_number}`, subtitle: row.issue_type, status: null, more: 0, note: row.note || null, table: null, link: null,
        fields: [field("Priority", row.priority_label), field("Stage", row.stage), field("Owner", row.assignee), field("Issue", row.issue_type),
          field("Root cause", row.root_cause), field("Suggested action", row.suggested_action), field("Follow-up date", row.due_date)] },
    };
  });
  const per = (family: string) => items.filter(item => item.column === `issue:${family}`).length;
  const critical = rows.filter(row => row.priority_label === "Critical").length;
  return {
    overall: critical ? "RED" : rows.length ? "YELLOW" : "OK", glanceTitle: "Exceptions by issue",
    headline: `${rows.length} ${rows.length === 1 ? "exception" : "exceptions"}`, summary: `${critical} critical`,
    nums: FAMILIES.map(family => ({ value: String(per(family.key)), label: family.title, color: family.color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function ShipStationHealth({ rows, search, toolbar, onOpen, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: ShipStationException[]; search: { value: string; onChange: (value: string) => void; placeholder: string }; toolbar?: ReactNode; onOpen: (row: ShipStationException) => void;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("shipstation-exceptions");
  const model = useMemo(() => apply(toHubModel(rows, onOpen)), [rows, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="shipstation-exceptions" title="ShipStation Exceptions" model={model} fetchedAt={fetchedAt} tagLabel="Priority level"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand hideTitle hideRefresh externalSearch={search} toolbarExtra={toolbar} hideBuiltinFilters subtasks={subtasks} headerActions={headerActions} />;
}
