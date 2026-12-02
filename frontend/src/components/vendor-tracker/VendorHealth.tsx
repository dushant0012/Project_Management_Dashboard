/*
 * Product Errors › Vendor tracker in the shared health layout (HealthHub), a child of the Audit Template like the
 * other health pages. The "data status" a vendor has (gaps found, checked, not checked, not configured, unavailable)
 * are the board's columns; a vendor card opens the page's own vendor dialog. Audit Template checks added after
 * this page was linked appear beside the vendors under the audit status columns.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

export type VendorStatus = "gaps" | "checked" | "not_checked" | "not_configured" | "unavailable";
export interface VendorLike {
  vendor: string; workflow_status: VendorStatus; active_products: number; available_inventory: number;
  gaps?: { total: number }; listing?: { days_since_inventory_update: number | null };
}
const STATUS: Record<VendorStatus, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  gaps: { title: "Gaps found", hint: "Competitors carry styles we don't", ok: "No vendors with gaps", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  checked: { title: "Checked, no gaps", hint: "Checked against competitors", ok: "No vendors here", tone: "good", color: "#10B981", level: "OK" },
  not_checked: { title: "Not checked", hint: "Source set up, not checked yet", ok: "No vendors here", tone: "muted", color: "#8A93A3", level: "OK" },
  not_configured: { title: "Not configured", hint: "No competitor source yet", ok: "No vendors here", tone: "neutral", color: "#64748B", level: "OK" },
  unavailable: { title: "Unavailable", hint: "The data could not be read", ok: "No vendors here", tone: "bad", color: "#E5484D", level: "RED" },
};
const ORDER: VendorStatus[] = ["gaps", "checked", "not_checked", "not_configured", "unavailable"];
const number = (value: number) => value.toLocaleString("en-US");

function toHubModel<T extends VendorLike>(rows: T[], onOpen: (row: T) => void): HubModel {
  const columns: HubColumn[] = ORDER.map(status => ({ key: `status:${status}`, title: STATUS[status].title, hint: STATUS[status].hint, ok: STATUS[status].ok, tone: STATUS[status].tone, color: STATUS[status].color }));
  const items = rows.map((row): HubItem => {
    const meta = STATUS[row.workflow_status];
    const days = row.listing?.days_since_inventory_update;
    const gaps = row.gaps?.total ?? 0;
    const field = (label: string, value: string) => ({ label, value, note: null, url: null });
    return {
      id: `vendor:${row.vendor}`, level: meta.level, column: `status:${row.workflow_status}`, title: row.vendor, tag: null,
      age: days == null ? "" : `${days}d`, what: `${number(row.active_products)} active products · ${number(row.available_inventory)} in stock`,
      tags: gaps ? [{ text: `${number(gaps)} missing from our store`, tone: "warn" }] : [], openProduct: () => onOpen(row),
      detail: { title: row.vendor, subtitle: meta.title, status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Data status", meta.title), field("Active products", number(row.active_products)), field("Available inventory", number(row.available_inventory)),
          field("Missing from our store", number(gaps))] },
    };
  });
  const gaps = rows.reduce((sum, row) => sum + (row.gaps?.total ?? 0), 0);
  const withGaps = rows.filter(row => row.workflow_status === "gaps").length;
  const unavailable = rows.filter(row => row.workflow_status === "unavailable").length;
  return {
    overall: unavailable ? "RED" : withGaps ? "YELLOW" : "OK", glanceTitle: "Vendors by data status",
    headline: `${rows.length} ${rows.length === 1 ? "vendor" : "vendors"}`, summary: `${number(gaps)} styles missing from our store`,
    nums: ORDER.map(status => ({ value: String(rows.filter(row => row.workflow_status === status).length), label: STATUS[status].title, color: STATUS[status].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function VendorHealth<T extends VendorLike>({ rows, onOpen, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: T[]; onOpen: (row: T) => void; fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("vendor-tracker");
  const model = useMemo(() => apply(toHubModel(rows, onOpen)), [rows, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="vendor-tracker" title="Vendor Tracker" model={model} fetchedAt={fetchedAt} tagLabel="Vendor"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}
