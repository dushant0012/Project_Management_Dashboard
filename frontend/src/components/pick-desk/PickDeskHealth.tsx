/*
 * Pick Desk in the shared health layout (HealthHub), the same page as Audit Template and its other children.
 * Items = the pick lines (a card opens the line's own dialog, so editing is unchanged); the Audit Template's checks
 * arrive as the inherited audit items. Checks added here stay here; ones added in Audit Template appear here.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import { channelLabel, SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import type { PickLine, Section, Summary } from "../../lib/pickDeskApi";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

const SECTION_TONE: Record<Section, HealthTone> = { warehouse: "info", sale: "warn", wholesale: "good", pickup: "neutral" };
const SECTION_COLOR: Record<Section, string> = { warehouse: "#3B82F6", sale: "#F59E0B", wholesale: "#10B981", pickup: "#8B5CF6" };

function toHubModel(summary: Summary, lines: PickLine[], onOpenLine: (line: PickLine) => void): HubModel {
  const open = SECTION_ORDER.reduce((n, s) => n + summary[s].open, 0);
  const oos = SECTION_ORDER.reduce((n, s) => n + summary[s].oos, 0);
  const columns: HubColumn[] = SECTION_ORDER.map(s => ({
    key: `section:${s}`, title: SECTION_META[s].label, hint: SECTION_META[s].blurb, ok: "No pick lines", tone: SECTION_TONE[s], color: SECTION_COLOR[s],
  }));
  const items = lines.map((line): HubItem => {
    const level: HealthLevel = line.status === "oos" ? "RED" : line.status === "hold" ? "YELLOW" : "OK";
    const title = [line.sku || line.style, line.color, line.size].filter(Boolean).join(" · ") || line.order_ref;
    const tags: HubItem["tags"] = [{ text: line.status_label, tone: line.status === "oos" ? "bad" : line.status === "hold" ? "warn" : line.finished ? "good" : "neutral" }];
    if (line.rack) tags.push({ text: `Rack ${line.rack}`, tone: "info" });
    if (line.is_exchange) tags.push({ text: "Exchange", tone: "warn" });
    if (line.is_closeout) tags.push({ text: "Closeout", tone: "bad" });
    const field = (label: string, value: string | number) => ({ label, value: String(value), note: null, url: null });
    return {
      id: `line:${line.id}`, level, column: `section:${line.section}`, title, tag: channelLabel(line.channel),
      age: line.age_days ? `${line.age_days}d` : "today", what: [line.order_ref && `Order ${line.order_ref}`, `Qty ${line.qty}`, line.notes].filter(Boolean).join(" · "),
      tags, openProduct: () => onOpenLine(line),
      detail: { title, subtitle: SECTION_META[line.section].label, status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Order", line.order_ref), field("Channel", channelLabel(line.channel)), field("Qty", line.qty), field("Rack", line.rack), field("Status", line.status_label)].filter(f => f.value) },
    };
  });
  return {
    overall: oos ? "YELLOW" : "OK", glanceTitle: "Open lines by section", headline: `${open} open pick ${open === 1 ? "line" : "lines"}`,
    summary: oos ? `${oos} out of stock` : "No pick lines are out of stock",
    nums: [...SECTION_ORDER.map(s => ({ value: String(summary[s].open), label: SECTION_META[s].label, color: SECTION_COLOR[s] })), { value: String(oos), label: "OOS", color: "#E5484D" }],
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function PickDeskHealth({ summary, lines, fetchedAt, refreshing, onRefresh, onOpenLine, headerActions }: {
  summary: Summary; lines: PickLine[]; fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void;
  onOpenLine: (line: PickLine) => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("pick-desk");
  const model = useMemo(() => apply(toHubModel(summary, lines, onOpenLine)), [summary, lines, onOpenLine, apply]);
  if (!model) return null;
  return <HealthHub kind="pick-desk" title="Pick Desk" model={model} fetchedAt={fetchedAt}
    tagLabel="Channel" refreshing={refreshing} onRefresh={onRefresh} embedded subtasks={subtasks} headerActions={headerActions} />;
}
