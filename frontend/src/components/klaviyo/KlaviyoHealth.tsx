/*
 * Email › Klaviyo overview in the shared health layout (HealthHub), a child of the Audit Template like the other
 * audit-style pages. A campaign or flow is a card and its source (Klaviyo, TDO, WDO, KOS, IM: the page's All sources dropdown) is the board's column; a card opens the
 * page's own message dialog. Source, Type and Status filters and the search belong to the page and are drawn in the hub.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { DetailRow } from "./MessageDetailModal";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

const SOURCES: { key: string; title: string; hint: string; tone: HealthTone; color: string }[] = [
  { key: "klaviyo", title: "Klaviyo", hint: "Campaigns and flows from the Klaviyo API", tone: "info", color: "#6366F1" },
  { key: "tdo", title: "TDO", hint: "TDO store sheet", tone: "good", color: "#10B981" },
  { key: "wdo", title: "WDO", hint: "WDO store sheet", tone: "info", color: "#06B6D4" },
  { key: "kos", title: "KOS", hint: "KOS store sheet", tone: "warn", color: "#F59E0B" },
  { key: "im", title: "IM", hint: "IM store sheet", tone: "neutral", color: "#8B5CF6" },
];
const OTHER = { key: "other", title: "Other", hint: "Source not recognised", tone: "muted" as HealthTone, color: "#8A93A3" };
const number = (value: number | undefined) => (Number(value) || 0).toLocaleString("en-US");
const money = (value: number | undefined) => `$${(Number(value) || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const percent = (value: number | null | undefined) => (value == null ? "-" : `${value.toFixed(1)}%`);
const sourceOf = (row: DetailRow) => {
  const raw = String(row.source || "").toLowerCase();
  return SOURCES.find(entry => (entry.key === "klaviyo" ? raw.includes("klaviyo") : raw === entry.key || raw.split(/[^a-z]+/).includes(entry.key))) ?? OTHER;
};
const statusLabel = (row: DetailRow) => String(row.status || "").trim().replace(/^./, letter => letter.toUpperCase());
const levelOf = (row: DetailRow): HealthLevel => (/^draft/i.test(String(row.status || "")) ? "YELLOW" : /fail|error/i.test(String(row.status || "")) ? "RED" : "OK");

function toHubModel(rows: DetailRow[], onOpen: (row: DetailRow) => void): HubModel {
  const used = new Set(rows.map(row => sourceOf(row).key));
  const list = [...SOURCES, ...(used.has("other") ? [OTHER] : [])];
  const columns: HubColumn[] = list.map(source => ({ key: `source:${source.key}`, title: source.title, hint: source.hint, ok: "No messages", tone: source.tone, color: source.color }));
  const items = rows.map((row, index): HubItem => {
    const source = sourceOf(row);
    const status = statusLabel(row);
    const field = (label: string, value: string | number) => ({ label, value: String(value || "-"), note: null, url: null });
    const tags: HubItem["tags"] = [];
    if (status) tags.push({ text: status, tone: levelOf(row) === "RED" ? "bad" : levelOf(row) === "YELLOW" ? "warn" : "good" });
    if (row.message_type) tags.push({ text: row.message_type, tone: "info" });
    return {
      id: `kl:${index}:${row.title}`, level: levelOf(row), column: `source:${source.key}`, title: row.title, tag: null,
      age: row.last_date || row.campaign_send_date || row.scheduled_date || "",
      what: `${number(row.delivered)} delivered · ${percent(row.open_rate_pct)} open · ${money(row.revenue_generated)}`, tags,
      openProduct: () => onOpen(row),
      detail: { title: row.title, subtitle: source.title, status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Status", status), field("Type", row.message_type ?? ""), field("Source", source.title), field("Delivered", number(row.delivered)), field("Open rate", percent(row.open_rate_pct)),
          field("Click rate", percent(row.click_rate_pct)), field("Unsubscribe rate", percent(row.unsubscribe_rate_pct)), field("Revenue", money(row.revenue_generated))] },
    };
  });
  const per = (key: string) => items.filter(item => item.column === `source:${key}`).length;
  const revenue = rows.reduce((sum, row) => sum + (Number(row.revenue_generated) || 0), 0);
  return {
    overall: "OK", glanceTitle: "Messages by source", headline: `${rows.length.toLocaleString()} ${rows.length === 1 ? "message" : "messages"}`, summary: `${money(revenue)} revenue`,
    nums: list.map(source => ({ value: String(per(source.key)), label: source.title, color: source.color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function KlaviyoHealth({ rows, onOpen, search, toolbar, headerActions }: {
  rows: DetailRow[]; onOpen: (row: DetailRow) => void; search: { value: string; onChange: (value: string) => void; placeholder: string }; toolbar?: ReactNode; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("klaviyo-overview");
  const model = useMemo(() => apply(toHubModel(rows, onOpen)), [rows, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="klaviyo-overview" title="Klaviyo overview" model={model} fetchedAt={null} tagLabel="Source" refreshing={false} onRefresh={() => undefined}
    embedded controlsInBand hideTitle hideRefresh hideKpis headerActions={headerActions} externalSearch={search} toolbarExtra={toolbar} hideBuiltinFilters subtasks={subtasks} />;
}
