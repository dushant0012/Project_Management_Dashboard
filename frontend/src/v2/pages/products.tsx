/**
 * Products — every style across TDO, WDO, KOS, IA and Faire, audited.
 * Data: backend/v2/sources/products_master.py (checks run on the server).
 * Template: Master.
 */
import { api } from "../../lib/api";
import { detailsTab } from "../popup/tabs";
import { launchTab, labelsTab, priceTab, syncTab, tagsTab } from "../templates/master/productTabs";
import type { TreeRow } from "../types";
import { formatValue } from "../ui/format";
import { StoresPanel } from "../templates/master/StoresPanel";
import type { MasterConfig, PendingChange } from "../templates/master/MasterTemplate";

/** Retail goes to TDO; wholesale goes to WDO, KOS and IA — the same pushes the old page makes. */
async function pushPrices(changes: PendingChange[]): Promise<{ ok: number; failed: string[] }> {
  let ok = 0;
  const failed: string[] = [];
  for (const c of changes) {
    const targets = c.field === "tdo_price" ? ["tdo"] : ["wdo", "kos", "im"];
    for (const store of targets) {
      const s = c.detail?.stores?.[store];
      if (!s?.admin || !s.status) continue;
      try {
        await api.pushPrice({ style_number: c.title, admin_link: s.admin, new_price: String(c.to), store });
        ok += 1;
      } catch (e) {
        failed.push(`${c.title} on ${s.label}: ${e instanceof Error ? e.message : "couldn't push"}`);
      }
    }
  }
  return { ok, failed };
}

const DOT: Record<string, string> = { active: "bg-emerald-500", published: "bg-emerald-500", draft: "bg-amber-500", archived: "bg-slate-400", unpublished: "bg-slate-400" };

/** One compact cell: a dot per store (green live, amber draft, grey off, hollow not listed). */
function StoreDots({ row }: { row: TreeRow }) {
  return (
    <span className="inline-flex items-center gap-2">
      {Object.entries(row.detail?.stores ?? {}).map(([k, s]) => (
        <span key={k} className="inline-flex flex-col items-center gap-0.5" title={`${s.label}: ${s.status || "not listed"}${s.price ? ` · ${formatValue("currency", s.price)}` : ""}`}>
          <span className={`h-2.5 w-2.5 rounded-full ${s.status ? DOT[s.status] ?? "bg-slate-400" : "border border-dark-border2"}`} />
          <span className="text-[9px] font-semibold leading-none text-dark-text3">{s.label}</span>
        </span>
      ))}
    </span>
  );
}

const PILL: Record<string, string> = {
  "New and fast": "bg-emerald-500/10 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300",
  "Sells without promotion": "bg-teal-500/10 text-teal-700 ring-teal-500/30 dark:text-teal-300",
  "Speeding up": "bg-sky-500/10 text-sky-700 ring-sky-500/30 dark:text-sky-300",
  "Not moving": "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300",
  "Too slow": "bg-amber-500/10 text-amber-700 ring-amber-500/30 dark:text-amber-300",
  Overstocked: "bg-slate-500/10 text-slate-600 ring-slate-500/30 dark:text-slate-300",
  "High returns": "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300",
};

/** Fast / Slow / Returns as a coloured pill; nothing when it doesn't apply. */
function Flag({ row, field }: { row: TreeRow; field: string }) {
  const v = String(row.fields[field] ?? "");
  if (!v) return <span className="text-dark-text3">–</span>;
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${PILL[v] ?? "bg-dark-bg3 text-dark-text2 ring-dark-border"}`}>{v}</span>;
}

/** "12×" with a bar: how many times the expected pace (1× = normal). */
function Times({ row, field }: { row: TreeRow; field: string }) {
  const v = row.fields[field];
  if (typeof v !== "number") return <span className="text-dark-text3">–</span>;
  const tone = v >= 2 ? "bg-emerald-500" : v >= 0.8 ? "bg-slate-400" : "bg-amber-500";
  return (
    <span className="inline-flex w-20 flex-col items-end gap-1" title={v >= 2 ? "Faster than expected" : v >= 0.8 ? "About as expected" : "Slower than expected"}>
      <span className={`font-semibold tabular-nums ${v >= 2 ? "text-emerald-700 dark:text-emerald-300" : "text-dark-text"}`}>{v >= 10 ? Math.round(v) : v.toFixed(1)}×</span>
      <span className="h-1 w-full overflow-hidden rounded-full bg-dark-bg3"><span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.min(100, (Math.log2(v + 1) / Math.log2(17)) * 100)}%` }} /></span>
    </span>
  );
}

function Todo({ row }: { row: TreeRow }) {
  const v = String(row.fields.todo ?? "");
  if (!v) return <span className="text-dark-text3">–</span>;
  const tone = /^Reorder/.test(v) ? "text-red-700 dark:text-red-300" : /Promote|Keep/.test(v) ? "text-emerald-700 dark:text-emerald-300" : /Lower|Stop|Fix/.test(v) ? "text-amber-700 dark:text-amber-300" : "text-dark-text2";
  return <span className={`whitespace-nowrap text-[12.5px] font-semibold ${tone}`}>{v}</span>;
}

function SoldBar({ row }: { row: TreeRow }) {
  const sold = typeof row.fields.sold === "number" ? row.fields.sold : 0;
  const w = Math.min(100, Math.round((Math.log10(sold + 1) / Math.log10(400)) * 100));
  return (
    <span className="inline-flex w-24 flex-col items-end gap-1">
      <span className="font-semibold tabular-nums text-dark-text">{sold.toLocaleString()}</span>
      <span className="h-1 w-full overflow-hidden rounded-full bg-dark-bg3">
        <span className="block h-full rounded-full bg-indigo-500" style={{ width: `${w}%` }} />
      </span>
    </span>
  );
}

function DaysLeft({ row }: { row: TreeRow }) {
  const d = row.fields.days_left;
  if (typeof d !== "number") return <span className="text-dark-text3">–</span>;
  const tone = d <= 14 ? "bg-red-500/10 text-red-600 dark:text-red-300" : d <= 30 ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "text-dark-text2";
  return <span className={`rounded-md px-1.5 py-0.5 font-semibold tabular-nums ${tone}`}>{d > 999 ? "999+" : d}d</span>;
}

export const products: MasterConfig = {
  key: "products",
  bot: "listing-bot",
  title: "Products",
  description: "Every style on every store: status, price, stock and sales side by side, checked for problems.",
  nameLabel: "Style",
  searchPlaceholder: "Search style, vendor or tag…",
  noun: ["style", "styles"],
  pageSize: 100,
  checks: [],
  isIdle: (r) => r.fields.live_stores === 0,
  idleLabel: "Not live",
  stats: [
    { label: "Styles", key: "styles", type: "number", hint: "Styles matching the filters" },
    { label: "Sold", key: "sold", type: "number", hint: "In the chosen window" },
    { label: "Views", key: "views", type: "number", hint: "In the chosen window" },
    { label: "Conversion", key: "conversion", type: "percent", hint: "Units sold ÷ page views" },
    { label: "Stock", key: "inventory", type: "number" },
    { label: "Problems", key: "problems", type: "number" },
  ],
  renderers: {
    sold: (r) => <SoldBar row={r} />, days_left: (r) => <DaysLeft row={r} />,
    fast: (r) => <Flag row={r} field="fast" />, slow: (r) => <Flag row={r} field="slow" />, returns_flag: (r) => <Flag row={r} field="returns_flag" />,
    speed_x: (r) => <Times row={r} field="speed_x" />, pull_x: (r) => <Times row={r} field="pull_x" />, todo: (r) => <Todo row={r} />,
  },
  pageColumns: [{ id: "_stores", header: "Stores", render: (r) => <StoreDots row={r} /> }],
  hiddenColumns: ["tdo_status", "wdo_status", "kos_status", "im_status", "faire_status", "revenue", "image", "wdo_price", "kos_price", "im_price", "faire_price", "top_size", "label", "live_stores", "discount", "vendor", "cost", "retail_x", "wholesale_x", "return_rate", "views", "age", "per_week", "speed_x", "pull", "pull_x", "slow", "cover", "returns_flag"],
  initialSort: { id: "sold", desc: true },
  // Like the old page's sub-tabs: the same products, different columns.
  views: [
    // How fast it sells for its age and its views: what to reorder, promote, mark down or stop pushing.
    { key: "speed", label: "Speed", columns: ["age", "sold", "per_week", "speed_x", "pull_x", "fast", "slow", "cover", "return_rate", "returns_flag", "todo"] },
    { key: "price", label: "Price", columns: ["tdo_price", "tdo_compare_at", "discount", "retail_x", "wholesale_price", "wholesale_x", "cost", "sold"] },
    { key: "labels", label: "Google labels", columns: ["label", "tdo_status", "views", "sold", "conversion"] },
    { key: "sync", label: "Sync", columns: ["_stores", "tdo_status", "wdo_status", "kos_status", "im_status", "faire_status", "tdo_price", "wdo_price", "kos_price", "im_price", "faire_price", "inventory"] },
    { key: "sales", label: "Sales", columns: ["sold", "revenue", "views", "conversion", "return_rate", "inventory", "days_left", "top_color", "top_size", "created"] },
  ],
  editable: [
    { key: "tdo_price", label: "retail" },
    { key: "wholesale_price", label: "wholesale" },
  ],
  push: pushPrices,
  overviewTop: (row) => <StoresPanel row={row} pushEnabled={false} />,
  popup: {
    kindOf: () => "Style",
    highlight: ["sold", "per_week", "speed_x", "pull_x", "inventory", "cover", "return_rate"],
    badgeFields: ["vendor"],
    tabs: [launchTab, tagsTab, priceTab, syncTab, labelsTab, detailsTab],
  },
};
