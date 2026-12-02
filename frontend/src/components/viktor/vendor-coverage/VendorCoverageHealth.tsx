/*
 * Product Errors › Vendor Coverage in the shared health layout (HealthHub), a child of the Audit Template.
 * A vendor's work status (needs review, awaiting Freshdesk, open, received, received complete, verified live,
 * unknown) are the board's columns; a vendor card opens the tab's own vendor workspace dialog. Audit Template
 * checks added after this page was linked appear beside the vendors under the audit status columns.
 */
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../../ops_health/HealthHub";
import { useHubExtras } from "../../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../../types/opsHealth";
import type { VendorSummary } from "./api";

type Status = VendorSummary["status"];
const STATUS: Record<Status, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  needs_review: { title: "Needs review", hint: "Files or checks need a person", ok: "No vendors need review", tone: "bad", color: "#E5484D", level: "RED" },
  awaiting_freshdesk: { title: "Awaiting Freshdesk", hint: "Waiting for the vendor's file", ok: "No vendors waiting", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  open: { title: "Open work", hint: "Batches still in progress", ok: "No open work", tone: "info", color: "#3B82F6", level: "YELLOW" },
  received: { title: "Received", hint: "File received, not complete yet", ok: "No vendors here", tone: "info", color: "#6366F1", level: "YELLOW" },
  received_complete: { title: "Received complete", hint: "Received work is complete", ok: "No vendors here", tone: "good", color: "#10B981", level: "OK" },
  verified_live: { title: "Verified live", hint: "Changes verified on Shopify", ok: "No vendors here", tone: "good", color: "#17A34A", level: "OK" },
  unknown: { title: "Unknown", hint: "No status reported", ok: "No vendors here", tone: "muted", color: "#8A93A3", level: "OK" },
};
const ORDER: Status[] = ["needs_review", "awaiting_freshdesk", "open", "received", "received_complete", "verified_live", "unknown"];
const number = (value: number) => value.toLocaleString("en-US");
const metaOf = (status: string) => STATUS[status as Status] ?? STATUS.unknown;
const keyOf = (status: string): Status => (status in STATUS ? (status as Status) : "unknown");

function ageOf(value: string | null | undefined) {
  const time = value ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(time)) return "";
  return `${Math.max(0, Math.floor((Date.now() - time) / 86_400_000))}d`;
}
function shortDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString([], { dateStyle: "medium" });
}

function toHubModel(rows: VendorSummary[], onOpen: (row: VendorSummary) => void, actionOf: (row: VendorSummary) => string): HubModel {
  const columns: HubColumn[] = ORDER.map(status => ({
    key: `status:${status}`, title: STATUS[status].title, hint: STATUS[status].hint, ok: STATUS[status].ok,
    tone: STATUS[status].tone, color: STATUS[status].color,
  }));
  const field = (label: string, value: string) => ({ label, value, note: null, url: null });
  const items = rows.map((row): HubItem => {
    const status = keyOf(row.status);
    const meta = STATUS[status];
    const gaps = row.baseline_mismatches || 0;
    const missing = row.baseline_missing || 0;
    const errors = row.baseline_errors || 0;
    const open = row.open_changes ?? row.open_items ?? Math.max(row.changes - row.verified, 0);
    const action = actionOf(row);
    const tags: HubItem["tags"] = [];
    if (row.issues) tags.push({ text: `${number(row.issues)} issue${row.issues === 1 ? "" : "s"}`, tone: "bad" });
    if (gaps) tags.push({ text: `${number(gaps)} Shopify gap${gaps === 1 ? "" : "s"}`, tone: "warn" });
    if (missing) tags.push({ text: `${number(missing)} missing`, tone: "bad" });
    if (errors) tags.push({ text: `${number(errors)} check error${errors === 1 ? "" : "s"}`, tone: "bad" });
    return {
      id: `vendor-coverage:${row.vendor}`, level: meta.level, column: `status:${status}`, title: row.vendor,
      tag: row.shopify_store || null, age: ageOf(row.last_received), what: action, tags, openProduct: () => onOpen(row),
      detail: {
        title: row.vendor, subtitle: meta.title, status: null, more: 0, note: null, table: null, link: null,
        fields: [
          field("Work status", meta.title), field("Next action", action), field("Owner", row.owner_name || "Unassigned"),
          field("Latest file received", shortDate(row.last_received)),
          field("Shopify checked", `${number(row.baseline_checked)} / ${number(row.changes)}`),
          field("Matched", number(row.baseline_matches)), field("Gaps / missing", `${number(gaps)} / ${number(missing)}`),
          field("Open work", `${number(row.open_batches)} batches · ${number(open)} items`),
        ],
      },
    };
  });
  const count = (status: Status) => rows.filter(row => keyOf(row.status) === status).length;
  const gaps = rows.reduce((sum, row) => sum + (row.baseline_mismatches || 0), 0);
  const missing = rows.reduce((sum, row) => sum + (row.baseline_missing || 0), 0);
  const overall: HealthLevel = count("needs_review") ? "RED" : ORDER.some(status => STATUS[status].level === "YELLOW" && count(status)) ? "YELLOW" : "OK";
  return {
    overall, glanceTitle: "Vendors by work status",
    headline: `${rows.length} ${rows.length === 1 ? "vendor" : "vendors"}`,
    summary: `${number(gaps)} Shopify gaps · ${number(missing)} missing`,
    nums: ORDER.map(status => ({ value: String(count(status)), label: STATUS[status].title, color: STATUS[status].color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function VendorCoverageHealth({ rows, onOpen, actionOf, fetchedAt, refreshing, onRefresh, headerActions }: {
  rows: VendorSummary[]; onOpen: (row: VendorSummary) => void; actionOf: (row: VendorSummary) => string;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("vendor-coverage");
  // The tab re-creates its handlers on every render; keep the model stable by calling the latest ones through refs.
  const openRef = useRef(onOpen);
  const actionRef = useRef(actionOf);
  useEffect(() => { openRef.current = onOpen; actionRef.current = actionOf; });
  const open = useCallback((row: VendorSummary) => openRef.current(row), []);
  const action = useCallback((row: VendorSummary) => actionRef.current(row), []);
  const model = useMemo(() => apply(toHubModel(rows, open, action)), [rows, open, action, apply]);
  if (!model) return null;
  return <HealthHub kind="vendor-coverage" title="Vendor Coverage" model={model} fetchedAt={fetchedAt} tagLabel="Store"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}

export { metaOf as vendorCoverageStatusMeta };
