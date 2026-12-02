/*
 * Ads Department › Order Tracking in the shared health layout (HealthHub), a child of the Audit Template like the
 * other audit-style pages. Each tracked order is a card; its conversion window (how long the buyer took from the
 * first visit to the order) is the board column. The classic table stays behind the Audit view | Classic switch.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

type Stage = "pending" | "quick" | "week" | "long";
const STAGES: Record<Stage, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  pending: { title: "Pending / unknown", hint: "Conversion window not reported yet", ok: "Nothing pending", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  quick: { title: "Within 1 day", hint: "Converted the same day or next", ok: "No quick conversions", tone: "good", color: "#10B981", level: "OK" },
  week: { title: "2 to 7 days", hint: "Converted within a week", ok: "None in this window", tone: "info", color: "#3B82F6", level: "OK" },
  long: { title: "Over 7 days", hint: "Long consideration before ordering", ok: "None in this window", tone: "muted", color: "#8A93A3", level: "OK" },
};
const ORDER: Stage[] = ["pending", "quick", "week", "long"];

function stageOf(value: unknown): Stage {
  const raw = String(value ?? "").toLowerCase();
  if (/same|today/.test(raw)) return "quick";
  const match = raw.match(/\d+/);
  if (!match) return "pending";
  const days = Number(match[0]);
  return days <= 1 ? "quick" : days <= 7 ? "week" : "long";
}

const num = (value: unknown) => {
  const parsed = Number(String(value ?? "").replace(/[$,%\s,]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};
const money = (value: number) => `$${Math.round(value).toLocaleString()}`;
const page = (value: unknown) => {
  const text = String(value ?? "").trim();
  return !text || text === "-" ? "-" : text === "/" ? "Home Page" : text;
};

function toHubModel(rows: Record<string, string>[]): HubModel {
  const columns: HubColumn[] = ORDER.map(stage => ({ key: `window:${stage}`, title: STAGES[stage].title, hint: STAGES[stage].hint, ok: STAGES[stage].ok, tone: STAGES[stage].tone, color: STAGES[stage].color }));
  const field = (label: string, value: string) => ({ label, value, note: null, url: null });
  const items = rows.map((row, index): HubItem => {
    const stage = stageOf(row.conversion_window);
    const value = num(row.order_value);
    const orderName = String(row.order || "").trim() || `Order ${index + 1}`;
    const windowText = String(row.conversion_window || "").trim();
    const tags: HubItem["tags"] = [{ text: windowText || "Pending", tone: STAGES[stage].tone }];
    if (value > 0) tags.push({ text: money(value), tone: "good" });
    return {
      id: `order:${orderName}:${index}`, level: STAGES[stage].level, column: `window:${stage}`, title: orderName, tag: null, age: "",
      what: `${money(value)} · ${row.no_of_items || "0"} item${String(row.no_of_items || "0") === "1" ? "" : "s"}`, tags,
      detail: { title: orderName, subtitle: windowText || "Conversion window pending", status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Order value", money(value)), field("No. of items", String(row.no_of_items || "0")), field("Conversion window", windowText || "-"),
          field("1st visit page", page(row.first_visit_page)), field("Last visit page", page(row.last_visit_page))] },
    };
  });
  const per = (stage: Stage) => rows.filter(row => stageOf(row.conversion_window) === stage).length;
  const total = rows.reduce((sum, row) => sum + num(row.order_value), 0);
  return {
    overall: per("pending") ? "YELLOW" : "OK", glanceTitle: "Orders by conversion window",
    headline: `${rows.length} order${rows.length === 1 ? "" : "s"}`, summary: `${money(total)} order value in range`,
    nums: ORDER.map(stage => ({ value: String(per(stage)), label: STAGES[stage].title, color: STAGES[stage].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function ConversionSheetHealth({ rows, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: Record<string, string>[]; fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("ads-order-tracking");
  const model = useMemo(() => apply(toHubModel(rows)), [rows, apply]);
  if (!model) return null;
  return <HealthHub kind="ads-order-tracking" title="Order Tracking" model={model} fetchedAt={fetchedAt} tagLabel="Conversion window"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand hideTitle hideRefresh subtasks={subtasks} headerActions={headerActions} />;
}
