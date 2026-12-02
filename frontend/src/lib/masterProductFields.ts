import { useEffect, useMemo, useSyncExternalStore } from "react";
import { request } from "./api";

/**
 * Product columns and filters from Master Template that can show on other Master-linked pages.
 * They only make sense where a row is a product style: the page passes the row's style number
 * and the values are looked up from the same product data Master Template shows.
 */
type Product = Record<string, any>;
const money = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(2)}` : "—";
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString() : "—";
const text = (value: unknown) => value == null || value === "" ? "—" : String(value);
const titled = (value: unknown) => { const label = text(value); return label === "—" ? label : label.charAt(0).toUpperCase() + label.slice(1); };

export type ProductShareColumn = { key: string; label: string; format: (product: Product) => string };
export const PRODUCT_SHARE_COLUMNS: ProductShareColumn[] = [
  { key: "stock", label: "Stock", format: p => count(p.total_inventory) },
  { key: "sold_30d", label: "Sold 30d", format: p => count(p.units_sold_30d) },
  { key: "sold_90d", label: "Sold 90d", format: p => count(p.units_sold_90d) },
  { key: "sold_12m", label: "Sold 12m", format: p => count(p.units_sold_12m) },
  { key: "retail", label: "Retail", format: p => money(p.tdo_price) },
  { key: "wholesale", label: "Wholesale", format: p => money(p.wdo_price) },
  { key: "vendor", label: "Vendor", format: p => text(p.vendor) },
  { key: "tdo_status", label: "TDO Status", format: p => titled(p.tdo_status) },
  { key: "approval", label: "Approval", format: p => titled(p.gmc_approval_status) },
  { key: "views_90d", label: "Views 90d", format: p => count(p.pageviews_90d) },
  { key: "return_rate_90d", label: "Return % 90d", format: p => typeof p.return_rate_90d === "number" ? `${p.return_rate_90d.toFixed(1)}%` : "—" },
  { key: "reviews", label: "Total Reviews", format: p => count(p.total_reviews) },
  { key: "created", label: "Created At", format: p => p.date_created ? new Date(p.date_created).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" }) : "—" },
];

export type ProductShareFilter = { key: string; label: string; options: { value: string; label: string }[]; test: (product: Product, value: string) => boolean };
export const PRODUCT_SHARE_FILTERS: ProductShareFilter[] = [
  { key: "inventory", label: "Inventory", options: [{ value: "lt10", label: "Less than 10" }, { value: "gt10", label: "More than 10" }],
    test: (p, value) => typeof p.total_inventory === "number" && (value === "lt10" ? p.total_inventory < 10 : p.total_inventory > 10) },
  { key: "approval", label: "Approval", options: ["disapproved", "partial", "approved", "pending"].map(value => ({ value, label: titled(value) })),
    test: (p, value) => String(p.gmc_approval_status || "").toLowerCase() === value },
  { key: "tdo_status", label: "TDO Status", options: ["active", "draft", "archived"].map(value => ({ value, label: titled(value) })),
    test: (p, value) => String(p.tdo_status || "").toLowerCase() === value },
];

/** Saved once on Master Template (Customize): which product columns / filters show on linked pages. */
export type MasterProductShare = { columns?: string[]; filters?: string[] };

// ---- product lookup by style number, batched and cached for the session
const cache = new Map<string, Product | null>();
const queued = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
let timer: number | undefined;
const norm = (style: string) => style.trim().toUpperCase();

async function flush() {
  timer = undefined;
  const styles = [...queued];
  queued.clear();
  for (let index = 0; index < styles.length; index += 100) {
    const chunk = styles.slice(index, index + 100);
    try {
      const data = await request<{ products?: Product[] }>(`/products?per_page=${chunk.length}&styles=${encodeURIComponent(chunk.join(","))}`);
      const found = new Map((data.products || []).map(product => [norm(String(product.style_number || "")), product]));
      chunk.forEach(style => cache.set(style, found.get(style) || null));
    } catch {
      // No Products access or offline: show "—" rather than keep retrying.
      chunk.forEach(style => cache.set(style, null));
    }
  }
  version += 1;
  listeners.forEach(listener => listener());
}

function want(style: string) {
  if (cache.has(style) || queued.has(style)) return;
  queued.add(style);
  if (timer === undefined) timer = window.setTimeout(() => void flush(), 60);
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** undefined = still loading, null = no such product (or no access). */
export function useProductByStyle(style: string | null | undefined): Product | null | undefined {
  const key = style ? norm(String(style)) : "";
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => { if (key) want(key); }, [key]);
  return key ? cache.get(key) : null;
}

/** Re-renders when lookups arrive; returns a reader over what is loaded so far. */
export function useProductLookup() {
  const loaded = useSyncExternalStore(subscribe, () => version);
  // Same function until new lookups arrive, so tables do not re-render for nothing.
  return useMemo(() => (style: string | null | undefined) => style ? cache.get(norm(String(style))) : undefined, [loaded]); // eslint-disable-line react-hooks/exhaustive-deps
}
