/*
 * Product Errors › Google Listing Health in the shared health layout (HealthHub), a child of the Audit Template like the
 * other audit-style pages. The product group's health (critical / needs attention / healthy / not checked) is the board's
 * column; a card opens the tab's own details dialog. The tab's search box edits the same search text.
 */
import { useMemo } from "react";
import HealthHub, { type HubColumn, type HubItem, type HubModel } from "../ops_health/HealthHub";
import { useHubExtras } from "../ops_health/hubExtras";
import type { HealthLevel, HealthTone } from "../../types/opsHealth";

export type ListingHealth = "critical" | "attention" | "healthy" | "notchecked";
export interface ListingHealthProduct {
  sku: string; title: string; vendor: string; health: ListingHealth; google: ListingHealth; shopify: ListingHealth; priority: string;
  issues: unknown[]; assignee?: { id: number; name: string } | null;
}

const GROUPS: { key: ListingHealth; title: string; hint: string; tone: HealthTone; color: string; level: HealthLevel }[] = [
  { key: "critical", title: "Critical", hint: "Require immediate fix", tone: "bad", color: "#E5484D", level: "RED" },
  { key: "attention", title: "Needs attention", hint: "Non-disapproving warnings", tone: "warn", color: "#F59E0B", level: "YELLOW" },
  { key: "healthy", title: "Healthy", hint: "Fully active and approved", tone: "good", color: "#10B981", level: "OK" },
  { key: "notchecked", title: "Not checked", hint: "Status unknown or not checked", tone: "muted", color: "#8A93A3", level: "OK" },
];
const LABEL: Record<ListingHealth, string> = { critical: "Critical", attention: "Needs attention", healthy: "Healthy", notchecked: "Not checked" };

function toHubModel<T extends ListingHealthProduct>(products: T[], total: number, onOpen: (product: T) => void): HubModel {
  const columns: HubColumn[] = GROUPS.map(group => ({ key: `health:${group.key}`, title: group.title, hint: group.hint, ok: "No products here", tone: group.tone, color: group.color }));
  const items = products.map((product): HubItem => {
    const group = GROUPS.find(entry => entry.key === product.health) ?? GROUPS[3];
    const field = (label: string, value: string | number) => ({ label, value: String(value || "—"), note: null, url: null });
    const tags: HubItem["tags"] = [];
    if (product.issues.length) tags.push({ text: `${product.issues.length} ${product.issues.length === 1 ? "issue" : "issues"}`, tone: group.tone });
    if (product.assignee?.name) tags.push({ text: product.assignee.name, tone: "neutral" });
    return {
      id: `lh:${product.sku}`, level: group.level, column: `health:${group.key}`, title: product.title || product.sku, tag: product.vendor || null,
      age: "", what: [product.sku, product.priority && `Priority ${product.priority}`].filter(Boolean).join(" · "), tags, openProduct: () => onOpen(product),
      detail: { title: product.title || product.sku, subtitle: group.title, status: null, more: 0, note: null, table: null, link: null,
        fields: [field("SKU", product.sku), field("Vendor", product.vendor), field("Health", LABEL[product.health]), field("Google", LABEL[product.google]),
          field("Shopify", LABEL[product.shopify]), field("Priority", product.priority), field("Issues", product.issues.length), field("Assigned to", product.assignee?.name ?? "")] },
    };
  });
  const per = (key: ListingHealth) => products.filter(product => product.health === key).length;
  return {
    overall: per("critical") ? "RED" : per("attention") ? "YELLOW" : "OK", glanceTitle: "Products by health",
    headline: `${total.toLocaleString()} product groups`, summary: `${per("critical")} critical`,
    nums: GROUPS.map(group => ({ value: String(per(group.key)), label: group.title, color: group.color })),
    bots: [], columns, items, checks: [], sections: [], checksNote: "", nativeColumnCount: columns.length,
  };
}

export default function GoogleListingHealthBoard<T extends ListingHealthProduct>({ products, total, search, onSearch, onOpen, fetchedAt, refreshing, onRefresh }: {
  products: T[]; total: number; search: string; onSearch: (value: string) => void; onOpen: (product: T) => void;
  fetchedAt: string | Date | null; refreshing: boolean; onRefresh: () => void;
}) {
  const { subtasks, apply } = useHubExtras("google-listing-health");
  const model = useMemo(() => apply(toHubModel(products, total, onOpen)), [products, total, onOpen, apply]);
  if (!model) return null;
  return <HealthHub kind="google-listing-health" title="Google Listing Health" model={model} fetchedAt={fetchedAt} tagLabel="Vendor"
    refreshing={refreshing} onRefresh={onRefresh} embedded controlsInBand hideBuiltinFilters
    externalSearch={{ value: search, onChange: onSearch, placeholder: "Search SKU, product title, or vendor..." }} subtasks={subtasks} />;
}
