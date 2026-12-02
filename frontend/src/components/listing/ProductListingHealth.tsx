/*
 * Product Errors › Listing in the shared health layout (HealthHub), a child of the Audit Template like the other
 * health pages. The sheet's own "Status" value of each listing in "Today's Listings" gives the board columns
 * (one column per distinct status); every listing is a card. Audit Template checks added after this page was
 * linked appear beside the listings under the audit status columns.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

type Row = Record<string, string>;
export interface ListingOverviewLike {
  today?: { headers?: string[]; rows?: Row[] } | null;
  metrics?: { today_listings?: number; today_active?: number; mtd_new_styles?: number; vendor_count?: number } | null;
}

const NONE = "__none__";
const PALETTE = ["#6366F1", "#0EA5E9", "#8B5CF6", "#14B8A6", "#EC4899", "#64748B"];
const number = (value: number) => value.toLocaleString("en-US");
const find = (headers: string[], test: (lower: string) => boolean) => headers.find(h => test(h.toLowerCase()));

/** Colour/tone for a status text, by what it says; unknown texts get a stable palette colour. */
function statusMeta(text: string, index: number): { tone: HealthTone; color: string; level: HealthLevel } {
  const lower = text.toLowerCase();
  if (/error|fail|reject|missing|inactive|archiv|block|issue/.test(lower)) return { tone: "bad", color: "#E5484D", level: "RED" };
  if (/draft|pending|review|wait|hold|progress|partial/.test(lower)) return { tone: "warn", color: "#F59E0B", level: "YELLOW" };
  if (/active|live|done|complete|publish|listed|ok/.test(lower)) return { tone: "good", color: "#10B981", level: "OK" };
  if (text === "") return { tone: "muted", color: "#8A93A3", level: "OK" };
  return { tone: "neutral", color: PALETTE[index % PALETTE.length], level: "OK" };
}

function toHubModel(data: ListingOverviewLike): HubModel {
  const headers = data.today?.headers ?? [];
  const rows = data.today?.rows ?? [];
  const statusHeader = find(headers, h => h === "status") ?? find(headers, h => h.includes("status"));
  const productHeader = find(headers, h => (h.includes("product") || h.includes("title")) && !h.includes("style"));
  const styleHeader = find(headers, h => h.includes("style"));
  const vendorHeader = find(headers, h => h.includes("vendor") || h.includes("brand"));
  const sizeHeader = find(headers, h => h.includes("size"));
  const priceHeader = find(headers, h => h.includes("price"));

  const statusOf = (row: Row) => (statusHeader ? (row[statusHeader] ?? "").trim() : "");
  const seen: string[] = [];
  for (const row of rows) { const s = statusOf(row); if (!seen.includes(s)) seen.push(s); }
  if (!seen.length) seen.push("");
  const colKey = (s: string) => `status:${s === "" ? NONE : s.toLowerCase()}`;
  const meta = new Map(seen.map((s, i) => [s, statusMeta(s, i)] as const));
  const label = (s: string) => (s === "" ? (statusHeader ? "No status" : "Listed today") : s);

  const columns: HubColumn[] = seen.map(s => ({
    key: colKey(s), title: label(s), hint: statusHeader ? `Listings with status "${label(s)}"` : "Today's listings", ok: "No listings here",
    tone: meta.get(s)!.tone, color: meta.get(s)!.color,
  }));
  const field = (name: string, value: string) => ({ label: name, value, note: null, url: null });
  const items = rows.map((row, index): HubItem => {
    const s = statusOf(row);
    const m = meta.get(s)!;
    const title = (productHeader && row[productHeader]) || (styleHeader && row[styleHeader]) || `Listing ${index + 1}`;
    const what = [vendorHeader && row[vendorHeader], sizeHeader && row[sizeHeader] && `Size ${row[sizeHeader]}`, priceHeader && row[priceHeader]]
      .filter(Boolean).join(" · ");
    return {
      id: `listing:${index}:${(styleHeader && row[styleHeader]) || title}`, level: m.level, column: colKey(s), title, tag: styleHeader ? row[styleHeader] || null : null,
      age: "", what, tags: [],
      detail: { title, subtitle: label(s), status: null, more: 0, note: null, table: null, link: null,
        fields: headers.filter(h => !/image_url/i.test(h) && (row[h] ?? "") !== "").map(h => field(h, row[h])) },
    };
  });

  const count = (s: string) => rows.filter(row => statusOf(row) === s).length;
  const bad = seen.filter(s => meta.get(s)!.tone === "bad").reduce((sum, s) => sum + count(s), 0);
  const warn = seen.filter(s => meta.get(s)!.tone === "warn").reduce((sum, s) => sum + count(s), 0);
  const vendors = data.metrics?.vendor_count;
  return {
    overall: bad ? "RED" : warn ? "YELLOW" : "OK", glanceTitle: "Listings by status",
    headline: `${rows.length} ${rows.length === 1 ? "listing" : "listings"} today`,
    summary: [vendors != null && `${number(vendors)} vendors`, data.metrics?.mtd_new_styles != null && `${number(data.metrics.mtd_new_styles)} new styles MTD`].filter(Boolean).join(" · "),
    nums: seen.map(s => ({ value: String(count(s)), label: label(s), color: meta.get(s)!.color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function ProductListingHealth({ overview, fetchedAt, refreshing, onRefresh, headerActions }: {
  overview: ListingOverviewLike; fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("product-listing");
  const model = useMemo(() => apply(toHubModel(overview)), [overview, apply]);
  if (!model) return null;
  return <HealthHub kind="product-listing" title="Listing Manager" model={model} fetchedAt={fetchedAt} tagLabel="Listing"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}
