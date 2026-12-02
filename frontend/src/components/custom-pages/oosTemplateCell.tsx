import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatTemplateDate } from "../../lib/dates";
import "./oosTemplate.css";

// Out of Stock template: merged OOS Overview + All OOS Items, one row per style.
// Mirrors backend services/custom_page_oos.py OOS_HEADERS (keep both in order).
export const OOS_COLUMNS = [
  { name: "Image", type: "url", required: false, filterable: false },
  { name: "Style", type: "text", required: true, filterable: false },
  { name: "SKU", type: "text", required: false, filterable: false },
  { name: "Order #", type: "text", required: false, filterable: false },
  { name: "Order Date", type: "date", required: false, filterable: false },
  { name: "Status", type: "text", required: false, filterable: true },
  { name: "Inventory", type: "number", required: false, filterable: false },
  { name: "Qty", type: "number", required: false, filterable: false },
  { name: "Vendor", type: "text", required: false, filterable: true },
  { name: "SKUs", type: "number", required: false, filterable: false },
  { name: "Orders", type: "number", required: false, filterable: false },
  { name: "Date Reported", type: "date", required: false, filterable: false },
  { name: "Last synced", type: "text", required: false, filterable: false },
] as const;
export const OOS_PINNED_COLUMNS = ["Image", "Style"] as const;
export const OOS_COLUMN_LABELS: Record<string, string> = {
  Style: "Style #",
  "Order Date": "Order date",
  Inventory: "Stock",
  Qty: "Ordered",
  "Date Reported": "Reported",
};

// Widths mirror OOS V1 while retaining API field names for sorting/filtering.
export const OOS_COLUMN_WIDTHS: Record<string, number> = {
  Image: 72,
  Style: 110,
  "Style #": 110,
  SKU: 190,
  "Order #": 130,
  "Order Date": 110,
  Status: 130,
  Inventory: 90,
  Stock: 90,
  Qty: 100,
  Ordered: 100,
  Vendor: 150,
  SKUs: 80,
  Orders: 90,
  "Date Reported": 120,
  Reported: 120,
  "Last synced": 170,
};

// Match the reference's 24px pills.
const BADGE = "inline-flex h-6 max-w-full items-center justify-center whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold leading-none tabular-nums";
const NEUTRAL = "border-dark-border bg-dark-bg3 text-dark-text2";
export const OOS_BADGE = {
  neutral: `${BADGE} ${NEUTRAL}`,
  identity: `${BADGE} rounded-md ${NEUTRAL} font-mono text-dark-text`,
  sku: `${BADGE} rounded-md ${NEUTRAL} font-mono text-dark-text`,
  vendor: `${BADGE} border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300`,
  color: `${BADGE} border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300`,
  recent: `${BADGE} border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300`,
  zero: `${BADGE} border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300`,
  ok: `${BADGE} border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300`,
};
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export function isRecentOosDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return false;
  const age = Date.now() - new Date(`${value.slice(0, 10)}T00:00:00Z`).getTime();
  return age >= 0 && age <= RECENT_MS;
}

export function isZeroInventory(value: string): boolean {
  return /^0+(?:\.0+)?$/.test(value.trim());
}

export function oosStatusBadge(status: string): string {
  const key = status.trim().toLowerCase();
  return key === "out of stock" ? OOS_BADGE.zero : key === "low stock" ? OOS_BADGE.recent : ["in stock", "back in stock"].includes(key) ? OOS_BADGE.ok : OOS_BADGE.neutral;
}

const POPOVER = "pointer-events-none invisible absolute z-50 rounded-lg border border-dark-border bg-dark-bg2 opacity-0 shadow-lg transition-opacity duration-150 group-hover/oos:visible group-hover/oos:opacity-100 group-focus-within/oos:visible group-focus-within/oos:opacity-100";

// "A, B, C" → first value plus a "+2" badge; hovering the badge lists them all.
function listCell(text: string, mono: boolean): ReactNode {
  const items = text.split(",").map(item => item.trim()).filter(Boolean);
  if (!items.length) return <span className="text-dark-text3">—</span>;
  const font = mono ? "font-mono" : "tabular-nums";
  return <span className="inline-flex max-w-full items-center justify-center gap-1.5">
    {mono
      ? <span className={`${OOS_BADGE.sku} min-w-0`}><span className="truncate">{items[0]}</span></span>
      : <span className="min-w-0 truncate text-dark-text2">{items[0]}</span>}
    {items.length > 1 && <span className="group/oos relative shrink-0">
      <button type="button" onClick={event => event.stopPropagation()} aria-label={`All ${items.length} values: ${items.join(", ")}`} className={`${OOS_BADGE.neutral} cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500`}>+{items.length - 1}</button>
      <span role="tooltip" className={`${POPOVER} left-1/2 top-full mt-1.5 max-h-48 w-max max-w-72 -translate-x-1/2 overflow-auto p-1.5 text-left`}>
        {items.map(item => <span key={item} className={`block whitespace-nowrap rounded px-2 py-1 text-[11px] text-dark-text2 ${font}`}>{item}</span>)}
      </span>
    </span>}
  </span>;
}

// Thumbnail (same look as the shared image cell) with a small hover preview;
// clicking still opens the full viewer. The preview is portalled and fixed so
// the sticky Style column cannot cover it, and there is no native dark tooltip.
function OosImageCell({ url, name, onOpenImage }: { url: string; name: string; onOpenImage: (imageUrl: string, name: string) => void }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const src = url.startsWith("www.") ? `https://${url}` : url;
  if (!src) return <span className="text-dark-text3">—</span>;
  return <button type="button" onClick={event => { event.stopPropagation(); setAnchor(null); onOpenImage(src, name); }}
    onMouseEnter={event => setAnchor(event.currentTarget.getBoundingClientRect())} onMouseLeave={() => setAnchor(null)}
    aria-label={`Open ${name} image preview`} className="mx-auto block h-11 w-9 overflow-hidden rounded border border-dark-border bg-dark-bg3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500">
    <img src={src} alt={name} loading="lazy" className="h-full w-full object-cover" />
    {anchor && createPortal(<span className="pointer-events-none fixed z-[1000] -translate-y-1/2 rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-lg" style={{ left: anchor.right + 8, top: Math.min(Math.max(anchor.top + anchor.height / 2, 100), window.innerHeight - 100) }}>
      <img src={src} alt="" className="h-44 w-32 rounded-md object-cover" />
    </span>, document.body)}
  </button>;
}

export function renderOosTemplateCell(
  value: string,
  header: string,
  row: Record<string, string>,
  onOpenImage: (imageUrl: string, name: string) => void,
): ReactNode | undefined {
  const text = value.trim();
  switch (header.trim().toLocaleLowerCase()) {
    case "image":
      return <OosImageCell url={text} name={row.Style || "Style"} onOpenImage={onOpenImage} />;
    case "style":
    case "style #":
      return text ? <span className="font-bold text-indigo-900 dark:text-indigo-300"><span className="truncate">{text}</span></span> : <span className="text-dark-text3">—</span>;
    case "sku":
      return listCell(text, true);
    case "order #":
      return listCell(text, false);
    case "vendor":
      return text ? <span className="text-dark-text2"><span className="truncate">{text}</span></span> : <span className="text-dark-text3">—</span>;
    case "status":
      return text ? <span className={oosStatusBadge(text)}>{text}</span> : <span className="text-dark-text3">—</span>;
    case "order date":
    case "date reported":
    case "reported":
      return text ? <span className="whitespace-nowrap text-dark-text2">{formatTemplateDate(text) || text}</span> : <span className="text-dark-text3">—</span>;
    case "qty":
    case "ordered":
    case "skus":
    case "orders":
      return text ? <span className="font-medium tabular-nums text-dark-text">{text}</span> : <span className="text-dark-text3">—</span>;
    case "inventory":
    case "stock":
      return text ? <span className={`font-semibold tabular-nums ${isZeroInventory(text) ? "text-red-600 dark:text-red-300" : "text-emerald-600 dark:text-emerald-300"}`}>{text}</span> : <span className="text-dark-text3">—</span>;
    case "last synced":
      return text ? <span className="whitespace-nowrap text-dark-text2">{text}</span> : <span className="text-dark-text3">—</span>;
    default:
      return undefined;
  }
}
