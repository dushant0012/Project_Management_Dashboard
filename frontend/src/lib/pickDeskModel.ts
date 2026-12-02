// Display rules for the Pick Desk board. Business rules (routing, parsing, rack fill)
// live on the server; the browser only filters, groups and styles what it is given.
import type { PickLine, Section, Status, StatusFilter, Summary } from "./pickDeskApi";

export const SECTION_ORDER: Section[] = ["warehouse", "sale", "wholesale", "pickup"];
export const PICK_STORE_LABELS = { tdo: "TDO", wdo: "WDO", kos: "KOS", ia: "IM", manual: "Imported / manual" } as const;
export const PICK_CHANNELS = ["SHOPIFY", "WHOLESALE", "FGO", "FAIRE"];

export function channelKey(channel: string): string {
  const key = channel.trim().toUpperCase();
  const words = key.replace(/[^A-Z0-9]+/g, " ");
  if (/\b(?:FASHION *GO|FGO)\b/.test(words)) return "FGO";
  if (/\bFAIRE\b/.test(words)) return "FAIRE";
  return key;
}

export function channelLabel(channel: string): string {
  const key = channelKey(channel);
  return key === "FGO" ? "FashionGo" : key === "FAIRE" ? "Faire" : key === "SHOPIFY" ? "Shopify" : channel;
}

// Four distinct section colours. Red is reserved for OOS and problems.
export const SECTION_META: Record<Section, {
  label: string; tab: string; blurb: string; verb: string; sorted: string;
  text: string; bar: string; tileEdge: string; groupRow: string; chip: string;
}> = {
  warehouse: { label: "Warehouse", tab: "Warehouse", blurb: "House styles on racks", verb: "to pick", sorted: "rack",
    text: "text-blue-700 dark:text-blue-300", bar: "bg-blue-500", tileEdge: "border-l-blue-500",
    groupRow: "bg-blue-500/10 text-blue-700 dark:text-blue-300", chip: "border-blue-400/30 bg-blue-500/10 text-blue-700 dark:text-blue-300" },
  sale: { label: "Sale / Numeros", tab: "Sale / Numeros", blurb: "#STYLE#NUMBER items", verb: "to pick", sorted: "rack",
    text: "text-amber-700 dark:text-amber-300", bar: "bg-amber-500", tileEdge: "border-l-amber-500",
    groupRow: "bg-amber-500/10 text-amber-700 dark:text-amber-300", chip: "border-amber-400/30 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  wholesale: { label: "Wholesale", tab: "Wholesale", blurb: "Wholesale, FGO, Faire", verb: "to pick", sorted: "rack",
    text: "text-emerald-700 dark:text-emerald-300", bar: "bg-emerald-500", tileEdge: "border-l-emerald-500",
    groupRow: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", chip: "border-emerald-400/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  pickup: { label: "Vendor pickups", tab: "Vendor pickups", blurb: "Bought from vendor", verb: "to collect", sorted: "vendor",
    text: "text-violet-700 dark:text-violet-300", bar: "bg-violet-500", tileEdge: "border-l-violet-500",
    groupRow: "bg-violet-500/10 text-violet-700 dark:text-violet-300", chip: "border-violet-400/30 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
};

export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "unfinished", label: "Not finished" },
  { value: "all", label: "All lines" },
  { value: "oos", label: "OOS only" },
  { value: "conf", label: "Vendor confirmed" },
  { value: "hold", label: "On hold" },
];

export const STATUS_ORDER: Record<"pickup" | "other", Status[]> = {
  pickup: ["open", "conf", "done", "oos", "hold"],
  other: ["open", "picked", "oos", "hold"],
};
export const statusOptions = (section: Section): Status[] => section === "pickup" ? STATUS_ORDER.pickup : STATUS_ORDER.other;
export const STATUS_LABEL: Record<"pickup" | "other", Record<string, string>> = {
  pickup: { open: "Call vendor", conf: "Confirmed", done: "Picked up", oos: "Vendor OOS", hold: "Hold" },
  other: { open: "To pick", picked: "Picked", oos: "OOS", hold: "Hold" },
};
export const statusLabel = (section: Section, status: string) =>
  STATUS_LABEL[section === "pickup" ? "pickup" : "other"][status] || status;

/** Pill colours: grey open, green finished, violet confirmed, amber hold, red only for OOS. */
export const STATUS_TONE: Record<Status, string> = {
  open: "border-dark-border2 bg-dark-bg3 text-dark-text2",
  picked: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  done: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  conf: "border-violet-400/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  hold: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  oos: "border-red-400/40 bg-red-500/10 text-red-700 dark:text-red-300",
};

export type BoardFilters = { section: Section | ""; status: StatusFilter; store: string; channel: string; q: string };
export const DEFAULT_FILTERS: BoardFilters = { section: "", status: "unfinished", store: "", channel: "", q: "" };

export function matchesFilters(line: PickLine, f: BoardFilters): boolean {
  if (f.section && line.section !== f.section) return false;
  if (f.status === "unfinished" && line.finished) return false;
  if ((f.status === "oos" || f.status === "conf" || f.status === "hold") && line.status !== f.status) return false;
  if (f.store && line.store !== f.store) return false;
  if (f.channel && channelKey(line.channel) !== f.channel) return false;
  const q = f.q.trim().toLowerCase();
  if (q) {
    const hay = `${line.sku}\n${line.order_ref}\n${line.rack}\n${line.notes}\n${line.vendor_conf}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

/** Bold style part of a SKU, the rest regular: "1240" + "-Navy-20", "#" + "GL2242X" + "#12806 Red-M". */
export function splitSku(line: Pick<PickLine, "sku" | "style">): [string, string, string] {
  const i = line.style ? line.sku.indexOf(line.style) : -1;
  if (i < 0) return ["", line.sku, ""];
  return [line.sku.slice(0, i), line.style, line.sku.slice(i + line.style.length)];
}

export type Group = { section: Section; lines: PickLine[]; open: number; total: number };

/** Groups in board order. `lines` must already be in server (pick walk) order. */
export function groupLines(lines: PickLine[]): Group[] {
  const by = new Map<Section, PickLine[]>();
  for (const line of lines) {
    const list = by.get(line.section);
    if (list) list.push(line); else by.set(line.section, [line]);
  }
  return SECTION_ORDER.filter(s => by.has(s)).map(section => {
    const list = by.get(section)!;
    return { section, lines: list, total: list.length, open: list.filter(l => !l.finished).length };
  });
}

const rackKey = (line: PickLine): [number, number, string, string] => {
  const r = line.rack.trim();
  if (!r) return [1, 0, "", line.sku];
  return /^\d+$/.test(r) ? [0, Number(r), "", line.sku] : [0, 1e12, r, line.sku];
};

/** Same pick-walk order as the server, so a line changed by a live event lands in place. */
export function compareLines(a: PickLine, b: PickLine): number {
  const sa = SECTION_ORDER.indexOf(a.section), sb = SECTION_ORDER.indexOf(b.section);
  if (sa !== sb) return sa - sb;
  if (a.section === "pickup") {
    return a.vendor_code.localeCompare(b.vendor_code) || a.sku.localeCompare(b.sku) || a.order_ref.localeCompare(b.order_ref);
  }
  const ka = rackKey(a), kb = rackKey(b);
  return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]) || ka[3].localeCompare(kb[3]) || a.order_ref.localeCompare(b.order_ref);
}

export function emptySummary(): Summary {
  const zero = () => ({ open: 0, total: 0, finished: 0, oos: 0, confirmed: 0, exchange: 0, closeout: 0 });
  return { warehouse: zero(), sale: zero(), wholesale: zero(), pickup: zero() };
}

export const formatLongDate = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
};
