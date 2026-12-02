/*
 * Product Errors › Missing in the shared health layout (HealthHub), a child of the Audit Template like the other
 * health pages. The gap's own status (not carried / missing colours / out of stock, plus rows the team hid) are the
 * board's columns; a card opens the tab's own detail dialog. Audit Template checks added after this page was linked
 * appear beside the gaps under the audit status columns.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "./ops_health/HealthHub";
import { useHubExtras } from "./ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../types/opsHealth";
import type { MissingItem, MissingStats } from "./MissingItemsTab";

type Bucket = "not_carried" | "missing_colors" | "out_of_stock" | "hidden";
const META: Record<Bucket, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  not_carried: { title: "Not carried", hint: "A style competitors sell and we don't", ok: "No styles missing", tone: "bad", color: "#E5484D", level: "RED" },
  missing_colors: { title: "Missing colours", hint: "We carry the style but lack colours", ok: "No colour gaps", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  out_of_stock: { title: "Out of stock", hint: "Carried but not sellable today", ok: "Nothing out of stock", tone: "neutral", color: "#0EA5E9", level: "YELLOW" },
  hidden: { title: "Hidden / handled", hint: "Taken off the queue by the team", ok: "Nothing hidden", tone: "good", color: "#10B981", level: "OK" },
};
const ORDER: Bucket[] = ["not_carried", "missing_colors", "out_of_stock", "hidden"];
const number = (value: number) => value.toLocaleString("en-US");
const money = (v: number | null) => (v == null ? "—" : `$${v.toFixed(2)}`);
const bucketOf = (row: MissingItem): Bucket =>
  row.is_resolved ? "hidden" : row.status === "missing_colors" ? "missing_colors" : row.status === "out_of_stock" ? "out_of_stock" : "not_carried";
const ageOf = (iso: string | null) => {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? "" : `${Math.max(0, Math.floor((Date.now() - t) / 86400000))}d`;
};

function toHubModel(rows: MissingItem[], stats: MissingStats | null, total: number, onOpen: (row: MissingItem) => void): HubModel {
  const columns: HubColumn[] = ORDER.map(b => ({ key: `status:${b}`, title: META[b].title, hint: META[b].hint, ok: META[b].ok, tone: META[b].tone, color: META[b].color }));
  const items = rows.map((row): HubItem => {
    const bucket = bucketOf(row);
    const meta = META[bucket];
    const colours = Array.isArray(row.missing_colors) ? row.missing_colors : [];
    const field = (label: string, value: string, url: string | null = null) => ({ label, value, note: null, url });
    return {
      id: `missing:${row.id}`, level: meta.level, column: `status:${bucket}`, title: `${row.style_number}${row.title ? ` · ${row.title}` : ""}`, tag: row.vendor || null,
      age: ageOf(row.first_seen_at),
      what: `${row.competitor_name || "No competitor"} · Comp ${money(row.competitor_price)} · TDO ${money(row.tdo_price)}`,
      tags: colours.length ? [{ text: `${colours.length} missing ${colours.length === 1 ? "colour" : "colours"}`, tone: "warn" }] : [],
      openProduct: () => onOpen(row),
      detail: { title: row.style_number, subtitle: meta.title, status: null, more: 0, note: row.sheet_note ?? null, table: null, link: null,
        fields: [field("Vendor", row.vendor || "—"), field("Status", meta.title), field("Competitor", row.competitor_name || "—", row.competitor_url),
          field("Competitor price", money(row.competitor_price)), field("TDO price", money(row.tdo_price)),
          field("Missing colours", colours.length ? colours.join(", ") : "—")] },
    };
  });
  const count = (b: Bucket) => rows.filter(r => bucketOf(r) === b).length;
  const num = (value: number | null | undefined, fallback: number) => number(value ?? fallback);
  return {
    overall: count("not_carried") ? "RED" : count("missing_colors") || count("out_of_stock") ? "YELLOW" : "OK", glanceTitle: "Gaps by status",
    headline: `${number(total)} ${total === 1 ? "gap" : "gaps"}`,
    summary: `${num(stats?.total_missing_styles, count("not_carried"))} styles not carried · ${num(stats?.missing_color_variants, 0)} colour variants missing`,
    nums: [
      { value: num(stats?.total_missing_styles, count("not_carried")), label: META.not_carried.title, color: META.not_carried.color },
      { value: num(stats?.missing_color_variants, count("missing_colors")), label: META.missing_colors.title, color: META.missing_colors.color },
      { value: num(stats?.out_of_stock, count("out_of_stock")), label: META.out_of_stock.title, color: META.out_of_stock.color },
      { value: num(stats?.resolved, count("hidden")), label: META.hidden.title, color: META.hidden.color },
    ],
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function MissingItemsHealth({ rows, stats, total, onOpen, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: MissingItem[]; stats: MissingStats | null; total: number; onOpen: (row: MissingItem) => void;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("missing-items");
  const model = useMemo(() => apply(toHubModel(rows, stats, total, onOpen)), [rows, stats, total, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="missing-items" title="Missing" model={model} fetchedAt={fetchedAt} tagLabel="Vendor"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}
