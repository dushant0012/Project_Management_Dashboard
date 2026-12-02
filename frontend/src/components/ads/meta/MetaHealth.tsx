/*
 * Ads Department › Campaigns / Ad sets / Ads in the shared health layout (HealthHub), each a child of the Audit
 * Template like the other audit-style pages. The delivery status of a row is the board's column; a card opens the
 * tab's own record dialog. The classic tables, trends and breakdowns stay behind the Audit view | Classic switch.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../../ops_health/HealthHub";
import { useHubExtras } from "../../ops_health/hubExtras";
import type { HierarchyRow } from "./metaHierarchy.ts";
import type { HealthLevel, HealthTone } from "../../../types/opsHealth";

type Group = "active" | "paused" | "issues" | "other";
const GROUPS: Record<Group, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  active: { title: "Active", hint: "Delivering now", ok: "Nothing delivering", tone: "good", color: "#10B981", level: "OK" },
  paused: { title: "Paused", hint: "Switched off or paused above", ok: "Nothing paused", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  issues: { title: "Issues", hint: "Disapproved, in review or with issues", ok: "No delivery issues", tone: "bad", color: "#E5484D", level: "RED" },
  other: { title: "Other", hint: "Archived or status not reported", ok: "Nothing here", tone: "muted", color: "#8A93A3", level: "OK" },
};
const ORDER: Group[] = ["active", "paused", "issues", "other"];

export function deliveryGroup(status: unknown): Group {
  const value = String(status || "UNKNOWN").toUpperCase();
  if (["ACTIVE", "IN_PROCESS"].includes(value)) return "active";
  if (["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"].includes(value)) return "paused";
  if (["WITH_ISSUES", "DISAPPROVED", "PENDING_REVIEW", "PENDING_BILLING_INFO"].includes(value)) return "issues";
  return "other";
}

const label = (status: unknown) => String(status || "UNKNOWN").toLowerCase().replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase());
const count = (value: unknown, digits = 0) => (Number.isFinite(Number(value)) ? Number(value) : 0).toLocaleString("en-US", { maximumFractionDigits: digits });

function toHubModel(rows: HierarchyRow[], entity: string, currency: string | null, onOpen: (row: HierarchyRow) => void): HubModel {
  const money = (value: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD", maximumFractionDigits: 0 }).format(Number(value) || 0);
  const columns: HubColumn[] = ORDER.map(group => ({ key: `delivery:${group}`, title: GROUPS[group].title, hint: GROUPS[group].hint, ok: GROUPS[group].ok, tone: GROUPS[group].tone, color: GROUPS[group].color }));
  const items = rows.map((row): HubItem => {
    const group = deliveryGroup(row.effective_status);
    const roas = Number(row.roas);
    const field = (name: string, value: string) => ({ label: name, value, note: null, url: null });
    const tags: HubItem["tags"] = [{ text: label(row.effective_status), tone: GROUPS[group].tone }];
    if (Number.isFinite(roas) && roas > 0) tags.push({ text: `ROAS ${roas.toFixed(2)}`, tone: roas >= 2 ? "good" : "neutral" });
    return {
      id: `${entity}:${row.key}`, level: GROUPS[group].level, column: `delivery:${group}`, title: String(row.name || row.id || entity), tag: null,
      age: "", what: `${money(row.spend)} spend · ${count(row.purchases ?? row.ad_purchases)} purchases`, tags,
      openProduct: () => onOpen(row),
      detail: { title: String(row.name || entity), subtitle: label(row.effective_status), status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Spend", money(row.spend)), field("Purchase value", money(row.purchase_value)), field("Impressions", count(row.impressions)),
          field("Clicks", count(row.clicks)), field("CTR", `${count(row.ctr, 2)}%`)] },
    };
  });
  const per = (group: Group) => rows.filter(row => deliveryGroup(row.effective_status) === group).length;
  const spend = rows.reduce((sum, row) => sum + (Number(row.spend) || 0), 0);
  return {
    overall: per("issues") ? "RED" : per("paused") ? "YELLOW" : "OK", glanceTitle: `${entity}s by delivery`,
    headline: `${rows.length} ${entity.toLowerCase()}${rows.length === 1 ? "" : "s"}`, summary: `${money(spend)} spend in range`,
    nums: ORDER.map(group => ({ value: String(per(group)), label: GROUPS[group].title, color: GROUPS[group].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function MetaHealth({ level, rows, currency, onOpen, fetchedAt, refreshing, onRefresh, headerActions }: {
  level: "campaigns" | "adsets" | "ads"; rows: HierarchyRow[]; currency: string | null; onOpen: (row: HierarchyRow) => void;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const kind = `ads-${level}` as const;
  const entity = level === "campaigns" ? "Campaign" : level === "adsets" ? "Ad set" : "Ad";
  const { subtasks, apply } = useHubExtras(kind);
  const model = useMemo(() => apply(toHubModel(rows, entity, currency, onOpen)), [rows, entity, currency, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind={kind} title={level === "campaigns" ? "Campaigns" : level === "adsets" ? "Ad sets" : "Ads"} model={model} fetchedAt={fetchedAt} tagLabel="Status"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand hideTitle hideRefresh subtasks={subtasks} headerActions={headerActions} />;
}
