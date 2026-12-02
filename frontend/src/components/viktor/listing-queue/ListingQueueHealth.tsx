/*
 * Product Errors › Listing Queue in the shared health layout (HealthHub), a child of the Audit Template like the
 * other health pages. The Viktor work log's own status (queued, running, needs review, partial, failed, timed out,
 * cancelled, completed) gives the board's columns; the newest sheet queue items that no work has started on sit in
 * the first column. A card opens the tab's own detail panel. Audit Template checks added after this page was linked
 * appear beside them under the audit status columns.
 */
import { useMemo, type ReactNode } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../../ops_health/HealthHub";
import { useHubExtras } from "../../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../../types/opsHealth";
import type { ViktorListingQueueActivity, ViktorListingQueueProduct, ViktorListingQueueSummary } from "./types";

type ActivityStatus = ViktorListingQueueActivity["status"];
type ColumnKey = "sheet" | ActivityStatus;

const COLUMNS: Record<ColumnKey, { title: string; hint: string; ok: string; tone: HealthTone; color: string; level: HealthLevel }> = {
  sheet: { title: "Sheet queue", hint: "Newest items from the Google Sheet", ok: "No sheet items loaded", tone: "neutral", color: "#64748B", level: "OK" },
  queued: { title: "Queued", hint: "Waiting for Viktor to start", ok: "Nothing queued", tone: "neutral", color: "#6366F1", level: "OK" },
  running: { title: "Running", hint: "Viktor is working on it", ok: "Nothing running", tone: "neutral", color: "#3B82F6", level: "OK" },
  needs_review: { title: "Needs review", hint: "Viktor needs an answer or approval", ok: "Nothing to review", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  partial: { title: "Partial", hint: "Only part of the work was done", ok: "No partial work", tone: "warn", color: "#F97316", level: "YELLOW" },
  failed: { title: "Failed", hint: "Viktor could not finish", ok: "No failures", tone: "bad", color: "#E5484D", level: "RED" },
  timed_out: { title: "Timed out", hint: "Viktor ran out of time", ok: "No timeouts", tone: "warn", color: "#D97706", level: "YELLOW" },
  cancelled: { title: "Cancelled", hint: "Stopped before it finished", ok: "Nothing cancelled", tone: "muted", color: "#8A93A3", level: "OK" },
  completed: { title: "Completed", hint: "Work that was finished", ok: "Nothing completed yet", tone: "good", color: "#10B981", level: "OK" },
};
const ORDER: ColumnKey[] = ["sheet", "queued", "running", "needs_review", "partial", "failed", "timed_out", "cancelled", "completed"];
const STORE_LABELS: Record<string, string> = { tdo: "TDO", wdo: "WDO", im: "Immediate Apparel", kos: "KOS", faire: "Faire" };

const number = (value: number) => value.toLocaleString("en-US");
const field = (label: string, value: string) => ({ label, value, note: null, url: null });
const shown = (value: string | number | null | undefined) => value == null || value === "" ? "Not provided" : String(value);
const clip = (text: string, max = 160) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

const parseDate = (value: string | null | undefined) => {
  if (!value) return null;
  const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};
const ageOf = (value: string | null | undefined) => {
  const date = parseDate(value);
  if (!date) return "";
  const days = Math.max(0, Math.floor((Date.now() - date.getTime()) / 86_400_000));
  return `${days}d`;
};

function toHubModel(
  activities: ViktorListingQueueActivity[], products: ViktorListingQueueProduct[], summary: ViktorListingQueueSummary,
  onOpenActivity: (activity: ViktorListingQueueActivity) => void, onOpenProduct: (product: ViktorListingQueueProduct) => void,
): HubModel {
  const columns: HubColumn[] = ORDER.map(key => ({ key: `status:${key}`, title: COLUMNS[key].title, hint: COLUMNS[key].hint, ok: COLUMNS[key].ok, tone: COLUMNS[key].tone, color: COLUMNS[key].color }));

  const activityItems = activities.map((activity): HubItem => {
    const meta = COLUMNS[activity.status] ?? COLUMNS.queued;
    const product = activity.queue_item;
    const style = product?.style || "Style not provided";
    const vendor = product?.vendor || "Vendor not provided";
    const stores = (activity.storefronts || []).map(id => STORE_LABELS[id] ?? id).join(", ");
    const text = activity.result_summary || activity.error_message || activity.instructions || "Waiting for Viktor's result.";
    return {
      id: `activity:${activity.id}`, level: meta.level, column: `status:${COLUMNS[activity.status] ? activity.status : "queued"}`,
      title: style, tag: activity.action_label || null, age: ageOf(activity.completed_at || activity.created_at),
      what: `${vendor} · ${clip(text)}`,
      tags: [
        ...(product?.queue_id ? [{ text: product.queue_id, tone: "neutral" as HealthTone }] : []),
        ...(stores ? [{ text: stores, tone: "muted" as HealthTone }] : []),
      ],
      openProduct: () => onOpenActivity(activity),
      detail: { title: style, subtitle: `${activity.action_label} · ${meta.title}`, status: null, more: 0, note: activity.error_message || null, table: null, link: null,
        fields: [field("Status", meta.title), field("Action", activity.action_label), field("Vendor", vendor), field("SKU", shown(product?.sku)),
          field("Queue ID", shown(product?.queue_id)), field("Stores", stores || "Not provided"), field("Work log", `#${activity.id}`)] },
    };
  });

  const productItems = products.map((product): HubItem => {
    const style = product.style || "Style not provided";
    const vendor = product.vendor || "Vendor not provided";
    return {
      id: `queue:${product.id}`, level: "OK", column: "status:sheet", title: style, tag: "Sheet queue", age: "",
      what: `${vendor} · SKU ${shown(product.sku)} · ${[product.color, product.size].filter(Boolean).join(" / ") || "Variant not provided"}`,
      tags: product.validation_status ? [{ text: product.validation_status, tone: "muted" as HealthTone }] : [],
      openProduct: () => onOpenProduct(product),
      detail: { title: style, subtitle: "Sheet queue item", status: null, more: 0, note: null, table: null, link: null,
        fields: [field("Vendor", vendor), field("SKU", shown(product.sku)), field("Queue ID", shown(product.queue_id)),
          field("Source quantity", shown(product.source_quantity)), field("Current quantity", shown(product.current_quantity))] },
    };
  });

  const items = [...productItems, ...activityItems];
  const count = (status: ActivityStatus) => activities.filter(activity => activity.status === status).length;
  const failed = count("failed") + count("timed_out");
  const review = count("needs_review") + count("partial");
  const nums: HubModel["nums"] = [
    { value: number(summary.products), label: "Sheet queue items", color: COLUMNS.sheet.color },
    ...(["queued", "running", "needs_review", "partial", "failed", "timed_out", "cancelled", "completed"] as ActivityStatus[])
      .map(status => ({ value: number(count(status)), label: COLUMNS[status].title, color: COLUMNS[status].color })),
  ];
  return {
    overall: failed ? "RED" : review ? "YELLOW" : "OK", glanceTitle: "Work by status",
    headline: `${number(summary.products)} queue ${summary.products === 1 ? "item" : "items"}`,
    summary: `${number(summary.inventory)} inventory · ${number(summary.listings)} listing · ${number(summary.completed)} completed`,
    nums, bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function ListingQueueHealth({ activities, products, summary, onOpenActivity, onOpenProduct, fetchedAt, refreshing, onRefresh, headerActions }: {
  activities: ViktorListingQueueActivity[]; products: ViktorListingQueueProduct[]; summary: ViktorListingQueueSummary;
  onOpenActivity: (activity: ViktorListingQueueActivity) => void; onOpenProduct: (product: ViktorListingQueueProduct) => void;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void; headerActions?: ReactNode;
}) {
  const { subtasks, apply } = useHubExtras("listing-queue");
  const model = useMemo(() => apply(toHubModel(activities, products, summary, onOpenActivity, onOpenProduct)), [activities, products, summary, onOpenActivity, onOpenProduct, apply]);
  if (!model) return null;
  return <HealthHub kind="listing-queue" title="Listing Queue" model={model} fetchedAt={fetchedAt} tagLabel="Queue"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand subtasks={subtasks} headerActions={headerActions} />;
}
