/*
 * Ads Department › Live Conversions in the shared health layout (HealthHub), a child of the Audit Template like the
 * other audit-style pages. The source system of a conversion row (Meta / Shopify / GA4 / other) is the board column and
 * each row is a card; HealthHub's built-in detail shows the row's fields. The classic summary / table view stays behind
 * the Audit view | Classic switch in ConversionsLiveTab.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

type Row = Record<string, string | number | null | undefined>;
type Group = "meta" | "shopify" | "ga4" | "other";

const GROUPS: Record<Group, { title: string; hint: string; ok: string; tone: HealthTone; color: string }> = {
  meta: { title: "Meta", hint: "Meta paid conversions", ok: "No Meta rows", tone: "good", color: "#3B82F6" },
  shopify: { title: "Shopify", hint: "Shopify conversions", ok: "No Shopify rows", tone: "good", color: "#10B981" },
  ga4: { title: "GA4", hint: "Google Analytics 4 conversions", ok: "No GA4 rows", tone: "warn", color: "#F59E0B" },
  other: { title: "Other", hint: "Source system not reported", ok: "Nothing here", tone: "muted", color: "#8A93A3" },
};
const ORDER: Group[] = ["meta", "shopify", "ga4", "other"];
const TITLE_HEADERS = ["campaign", "campaignname", "adset", "adsetname", "ad", "adname", "ordername", "orderid", "order", "event", "eventname", "name", "product"];

const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const num = (value: unknown) => {
  const parsed = Number(String(value ?? "").replace(/[$,%\s,]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};
const money = (value: unknown) => `$${Math.round(num(value)).toLocaleString()}`;
const count = (value: unknown) => Math.round(num(value)).toLocaleString();

function groupOf(row: Row): Group {
  const system = String(row.source_system ?? row["source system"] ?? row.sourceSystem ?? "").trim().toLowerCase();
  return system === "meta" || system === "shopify" || system === "ga4" ? system : "other";
}

function toHubModel(rows: Row[], headers: string[], showItems: boolean): HubModel {
  const columns: HubColumn[] = ORDER.map(group => ({ key: `source:${group}`, title: GROUPS[group].title, hint: GROUPS[group].hint, ok: GROUPS[group].ok, tone: GROUPS[group].tone, color: GROUPS[group].color }));
  const titleHeader = TITLE_HEADERS.map(candidate => headers.find(header => norm(header) === candidate)).find(Boolean);
  const detailHeaders = headers.filter(header => norm(header) !== "date");
  const items: HubItem[] = showItems ? rows.map((row, index): HubItem => {
    const group = groupOf(row);
    const spend = num(row.spend);
    const purchases = num(row.purchases) || num(row.orders);
    const value = num(row.purchase_value);
    const level: HealthLevel = spend > 0 && purchases === 0 ? "YELLOW" : "OK";
    const source = String(row.source ?? "").trim();
    const title = String((titleHeader && row[titleHeader]) || "").trim() || `${GROUPS[group].title}${source ? ` · ${source}` : ""} row ${index + 1}`;
    const tags: HubItem["tags"] = [{ text: GROUPS[group].title, tone: GROUPS[group].tone }];
    if (source) tags.push({ text: source, tone: "neutral" });
    if (level === "YELLOW") tags.push({ text: "No purchases", tone: "warn" });
    return {
      id: `conversion:${index}`, level, column: `source:${group}`, title, tag: null, age: String(row.date ?? ""),
      what: `${money(value)} value · ${count(purchases)} purchases${spend > 0 ? ` · ${money(spend)} spend` : ""}`, tags,
      detail: { title, subtitle: GROUPS[group].title, status: null, more: 0, note: null, table: null, link: null,
        fields: detailHeaders.map(header => ({ label: header, value: String(row[header] ?? "") || "-", note: null, url: null })) },
    };
  }) : [];
  const per = (group: Group) => rows.filter(row => groupOf(row) === group).length;
  const noSale = rows.filter(row => num(row.spend) > 0 && (num(row.purchases) || num(row.orders)) === 0).length;
  const total = rows.reduce((sum, row) => sum + num(row.purchase_value), 0);
  return {
    overall: noSale ? "YELLOW" : "OK", glanceTitle: "Conversions by source",
    headline: "", summary: `${money(total)} purchase value in range`,
    nums: ORDER.map(group => ({ value: String(per(group)), label: GROUPS[group].title, color: GROUPS[group].color })),
    bots: [], columns: showItems ? columns : [], items, checks: [], sections: [], checksNote: "", nativeColumnCount: showItems ? columns.length : 0,
  };
}

export default function ConversionsLiveHealth({ rows, headers, canViewTable, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: Row[]; headers: string[]; canViewTable: boolean; fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("ads-live-conversions");
  const model = useMemo(() => apply(toHubModel(rows, headers, canViewTable)), [rows, headers, canViewTable, apply]);
  if (!model) return null;
  return <HealthHub kind="ads-live-conversions" title="Live Conversions" model={model} fetchedAt={fetchedAt} tagLabel="Source"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand hideTitle hideRefresh subtasks={subtasks} headerActions={headerActions} />;
}
