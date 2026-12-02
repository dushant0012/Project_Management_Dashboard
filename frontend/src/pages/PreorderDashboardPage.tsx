import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar } from "../components/custom-pages/Filters";
import { PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins } from "../components/custom-pages/Filters";
import { OrdersFilters, OrdersActions } from "../components/orders/OrdersToolbar";
import ProductErrorDetailModal from "../components/products/ProductErrorDetailModal";
import RecordTools from "../components/record-tools/RecordTools";
import ProductSelect from "../components/products/ProductSelect";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import type { FiltersColumnsConfig } from "../components/custom-pages/Filters";
import { Plus, Info, ChevronLeft } from "lucide-react";
import ColorableTable from "../components/table/ColorableTable";
import { orderTools } from "../components/record-tools/model";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrderRecordSurface } from "../components/orders/OrderRecordSurface";
import { useEscapeLayer } from "../components/task_management/escape";
import { OrdersToolbar, OrdersPageTitle } from "../components/orders/OrdersToolbar";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Database,
  ExternalLink,
  Factory,
  FileText,
  Layers,
  PackageCheck,
  RefreshCw,
  Search,
  Shield,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { ColumnPill, PILL_LIFT, type HeaderTone } from "../components/ColumnPill";

export type PreorderLine = {
  record_id: string;
  order_number: string;
  style: string;
  color: string;
  size: string;
  sku_variant: string;
  qty: string;
  customer: string;
  order_date: string;
  payment: string;
  fulfillment: string;
  shipment: string;
  tracking: string;
  ship_date: string;
  delivery: string;
  stage: string;
  issue: string;
  age: string;
  owner: string;
  action: string;
  factory_eta: string;
  factory_po: string;
  factory_shipment: string;
  delay_reason: string;
  source: string;
  system_updated: string;
  notes: string;
  sheet_row: number;
};

type DashboardSummary = {
  total_line_items: number;
  open_line_items: number;
  needs_attention: number;
  missing_passed_eta: number;
  at_factory: number;
  shipped: number;
  completed: number;
};

export type DashboardResponse = {
  sheet_url: string;
  sheet_tab: string;
  source_synced_at: string;
  fetched_at: string;
  summary: DashboardSummary;
  workflow: Record<string, number>;
  items: PreorderLine[];
  /** Dropdown lists the sheet itself defines, keyed by column. The sheet is the
   *  authority: it enforces these lists, so the board must not invent its own. */
  column_options?: Record<string, string[]>;
};

export type OrderGroup = {
  key: string;
  orderNumber: string;
  customer: string;
  lines: PreorderLine[];
  stage: string;
  issue: string;
  action: string;
  owner: string;
  notes: string;
  totalQty: number;
  distinctStyles: string[];
  distinctColors: string[];
  distinctSizes: string[];
  primaryRecordId: string;
  orderDate: string;
  payment: string;
};

const TERMINAL_STAGES = new Set(["COMPLETED", "CANCELLED"]);
const EMPTY_SUMMARY: DashboardSummary = {
  total_line_items: 0,
  open_line_items: 0,
  needs_attention: 0,
  missing_passed_eta: 0,
  at_factory: 0,
  shipped: 0,
  completed: 0,
};

export type PreorderColumnKey = Exclude<keyof PreorderLine, "sheet_row">;
/* Tones group the columns by what they are about, so a wide table still reads
   as sections: identity (indigo/cyan), the garment (violet/sky/teal), the
   money and shipping state (emerald/amber/rose), and flat metadata (slate). */
const PREORDER_COLUMNS: { key: PreorderColumnKey; label: string; tone: HeaderTone }[] = [
  { key: "record_id", label: "Record ID", tone: "slate" },
  { key: "order_number", label: "Order #", tone: "indigo" },
  { key: "style", label: "Style", tone: "cyan" },
  { key: "color", label: "Color", tone: "violet" },
  { key: "size", label: "Size", tone: "sky" },
  { key: "sku_variant", label: "SKU / Variant", tone: "cyan" },
  { key: "qty", label: "Qty", tone: "teal" },
  { key: "customer", label: "Customer", tone: "slate" },
  { key: "order_date", label: "Order Date", tone: "slate" },
  { key: "payment", label: "Payment", tone: "emerald" },
  { key: "fulfillment", label: "Fulfillment", tone: "rose" },
  { key: "shipment", label: "Shipment", tone: "amber" },
  { key: "tracking", label: "Tracking", tone: "amber" },
  { key: "ship_date", label: "Ship Date", tone: "amber" },
  { key: "delivery", label: "Delivery", tone: "teal" },
  { key: "stage", label: "Stage", tone: "indigo" },
  { key: "issue", label: "Issue", tone: "rose" },
  { key: "age", label: "Age", tone: "slate" },
  { key: "owner", label: "Owner", tone: "slate" },
  { key: "action", label: "Action", tone: "rose" },
  { key: "factory_eta", label: "Factory ETA", tone: "violet" },
  { key: "factory_po", label: "Factory / PO", tone: "violet" },
  { key: "factory_shipment", label: "Factory Shipment", tone: "violet" },
  { key: "delay_reason", label: "Delay Reason", tone: "rose" },
  { key: "source", label: "Source", tone: "slate" },
  { key: "system_updated", label: "System Updated", tone: "slate" },
  { key: "notes", label: "Notes", tone: "slate" },
];

/* The four columns the backend accepts a write for. Kept in lockstep with
   EDITABLE_FIELDS in backend/routes/preorder_dashboard.py — the server
   rejects anything else with a 400. */
/* Used only until the sheet's own rules arrive (and if that read fails). The
   server sends `column_options` built from the tab's validation rules. */
const FALLBACK_OPTIONS: Partial<Record<PreorderColumnKey, string[]>> = {
  payment: ["Paid", "Pending", "Authorized", "Refunded", "Unknown"],
  fulfillment: ["Not Shipped", "awaiting_shipment", "Fulfilled", "Partial", "Unfulfilled"],
  shipment: ["Preparing", "In Transit", "Delivered", "Delayed", "On Hold", ""],
  stage: ["ACTION NEEDED", "FACTORY", "IN TRANSIT", "WAREHOUSE", "READY TO SHIP", "SHIPPED", "COMPLETED", "CANCELLED"],
};

/** The sheet's own value always stays selectable, so an edit can never silently
 *  drop a value somebody typed straight into the spreadsheet. */
const FALLBACK_KEYS = Object.keys(FALLBACK_OPTIONS) as PreorderColumnKey[];

/** 0 means "show everything" — the sheet is small enough that it stays usable. */
const PAGE_SIZES = [25, 50, 100, 0];

function optionsFor(key: PreorderColumnKey, current: string, supplied?: string[]): string[] {
  const base = supplied && supplied.length ? supplied : FALLBACK_OPTIONS[key] || [];
  const trimmed = (current || "").trim();
  return trimmed && !base.some((o) => o.toLowerCase() === trimmed.toLowerCase())
    ? [trimmed, ...base]
    : base;
}

/* One plate vocabulary for every state column, so a row reads as a set of
   states rather than a line of loose words. Each tone carries an explicit light
   AND dark value — a single-mode colour goes unreadable the moment the theme
   flips. */
const NEUTRAL_PLATE = "border-slate-200 bg-slate-100 text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2";
const PLATE_BY_STATUS: Record<string, string> = {
  // payment
  paid: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300",
  pending: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
  authorized: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  refunded: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300",
  // fulfillment
  fulfilled: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300",
  partial: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  awaiting_shipment: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
  unfulfilled: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  // delivery
  "delivery exception": "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  returned: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300",
  "not delivered": "border-slate-200 bg-slate-100 text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2",
  // issue
  "missing eta": "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
  "eta passed": "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  // shipment
  delivered: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300",
  "in transit": "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  delayed: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  "on hold": "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
};

/** The sheet stores machine values like `awaiting_shipment`; nobody reads those. */
function humanizeStatus(value: string): string {
  const cleaned = (value || "").trim();
  if (!cleaned) return "";
  if (cleaned === cleaned.toUpperCase() && cleaned.length > 3) return cleaned;
  return cleaned.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function statusPlate(columnKey: PreorderColumnKey, value: string): string {
  if (columnKey === "stage") return stageClasses[value] || NEUTRAL_PLATE;
  return PLATE_BY_STATUS[(value || "").trim().toLowerCase()] || NEUTRAL_PLATE;
}

/* What each column IS decides how it is set: identifiers in mono and recessed,
   the things you scan by (order, customer, qty) at full strength, dates in
   tabular figures so they line up down the column, prose recessed. */
function cellTypography(key: PreorderColumnKey): string {
  switch (key) {
    case "order_number":
      return "font-semibold text-dark-text";
    case "customer":
      return "font-medium text-dark-text";
    case "qty":
      return "font-semibold tabular-nums text-dark-text";
    case "record_id":
      return "font-mono text-[11px] text-dark-text3";
    case "sku_variant":
    case "tracking":
    case "factory_po":
      return "font-mono text-[11px] text-dark-text2";
    case "order_date":
    case "ship_date":
    case "delivery":
    case "factory_eta":
    case "system_updated":
    case "age":
      return "tabular-nums text-dark-text3";
    case "issue":
    case "action":
    case "notes":
    case "delay_reason":
    case "owner":
    case "source":
      return "text-dark-text3";
    default:
      return "text-dark-text2";
  }
}

const STAGE_PRIORITY: Record<string, number> = {
  "ACTION NEEDED": 0,
  DELAYED: 1,
  FACTORY: 2,
  "IN TRANSIT": 3,
  WAREHOUSE: 4,
  "READY TO SHIP": 5,
  ORDERED: 6,
  NEW: 7,
  SHIPPED: 8,
  COMPLETED: 9,
  CANCELLED: 10,
};

const stageClasses: Record<string, string> = {
  "ACTION NEEDED": "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  DELAYED: "border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300",
  FACTORY: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300",
  "IN TRANSIT": "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  WAREHOUSE: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
  "READY TO SHIP": "border-cyan-200 bg-cyan-50 text-cyan-700 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300",
  SHIPPED: "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300",
  COMPLETED: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300",
  CANCELLED: "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

const STAGE_DOT: Record<string, string> = {
  ALL: "bg-indigo-500",
  "ACTION NEEDED": "bg-rose-500",
  DELAYED: "bg-orange-500",
  FACTORY: "bg-violet-500",
  "IN TRANSIT": "bg-sky-500",
  WAREHOUSE: "bg-amber-500",
  "READY TO SHIP": "bg-cyan-500",
  SHIPPED: "bg-blue-500",
  COMPLETED: "bg-emerald-500",
  CANCELLED: "bg-slate-400",
};

const ALL_STAGES_PLATE =
  "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200";

const workflowMeta = [
  { stage: "ACTION NEEDED", label: "Action needed", tone: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  { stage: "FACTORY", label: "Factory", tone: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  { stage: "IN TRANSIT", label: "In transit", tone: "bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" },
  { stage: "WAREHOUSE", label: "Warehouse", tone: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
  { stage: "READY TO SHIP", label: "Ready to ship", tone: "bg-cyan-50 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300" },
  { stage: "SHIPPED", label: "Shipped", tone: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  { stage: "COMPLETED", label: "Completed", tone: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
] as const;

function displayOrderNumber(value: string) {
  if (!value) return "Unnumbered order";
  return value.startsWith("#") ? value : `#${value}`;
}

function normalizeOrderKey(value: string) {
  const cleaned = (value || "").trim().replace(/^#+/, "").trim();
  const match = cleaned.match(/^([A-Za-z0-9]+)(?:-\d+)+$/);
  if (match && !cleaned.toUpperCase().startsWith("PO-")) {
    return match[1].toUpperCase();
  }
  return cleaned.toUpperCase();
}

function formatTimestamp(value: string) {
  if (!value) return "Waiting for source";
  const normalized = value.replace(" UTC", "Z");
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  }).format(parsed) + " UTC";
}

function groupStage(lines: PreorderLine[]) {
  return [...lines]
    .map((line) => line.stage || "NEW")
    .sort((a, b) => (STAGE_PRIORITY[a] ?? 50) - (STAGE_PRIORITY[b] ?? 50))[0] || "NEW";
}

function itemSummary(line: PreorderLine) {
  return [line.style, line.color, line.size].filter(Boolean).join(" · ") || line.sku_variant || "Item details unavailable";
}

function buildSearchHaystack(line: PreorderLine): string {
  const rawNum = line.order_number || "";
  const displayNum = displayOrderNumber(rawNum);
  const normalizedKey = normalizeOrderKey(rawNum);
  const numWithoutHash = rawNum.replace(/^#+/, "");
  return [
    displayNum,
    normalizedKey,
    rawNum,
    numWithoutHash,
    `#${numWithoutHash}`,
    line.record_id,
    line.customer,
    line.style,
    line.color,
    line.size,
    line.sku_variant,
    line.stage,
    line.issue,
    line.action,
    line.owner,
    line.tracking,
    line.notes,
    line.source,
    line.payment,
    line.fulfillment,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function buildGroupSearchHaystack(group: OrderGroup): string {
  const rawNum = group.orderNumber || "";
  const displayNum = displayOrderNumber(rawNum);
  const normalizedKey = normalizeOrderKey(rawNum);
  const numWithoutHash = rawNum.replace(/^#+/, "");
  const groupTokens = [
    rawNum,
    displayNum,
    normalizedKey,
    numWithoutHash,
    `#${numWithoutHash}`,
    group.customer,
    group.stage,
    group.issue,
    group.action,
    group.owner,
    group.notes,
    group.primaryRecordId,
    group.distinctStyles.join(" "),
    group.distinctColors.join(" "),
    group.distinctSizes.join(" "),
  ];
  const lineTokens = group.lines.map((l) => buildSearchHaystack(l));
  return [...groupTokens, ...lineTokens].filter(Boolean).join(" ").toLowerCase();
}

function queryMatches(haystack: string, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;

  if (haystack.includes(trimmed)) return true;

  const unhashed = trimmed.replace(/^#+/, "").trim();
  if (unhashed && haystack.includes(unhashed)) return true;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return tokens.every((token) => {
    const raw = token.replace(/^#+/, "");
    return haystack.includes(token) || (raw.length > 0 && haystack.includes(raw));
  });
}

function renderGroupCell(group: OrderGroup, key: PreorderColumnKey): { text: string; sub?: string } {
  switch (key) {
    case "order_number":
      return { text: displayOrderNumber(group.orderNumber) };
    case "customer":
      return { text: group.customer || "—" };
    case "record_id":
      return {
        text: group.primaryRecordId || "—",
        sub: group.lines.length > 1 ? `+${group.lines.length - 1} line item${group.lines.length === 2 ? "" : "s"}` : undefined,
      };
    case "style":
      return { text: group.distinctStyles.join(", ") || "—" };
    case "color":
      return { text: group.distinctColors.join(", ") || "—" };
    case "size":
      return {
        text: group.distinctSizes.length === 1
          ? group.distinctSizes[0]
          : group.distinctSizes.join(", ") || "—",
      };
    case "sku_variant":
      return {
        text: group.lines.length === 1
          ? (group.lines[0]?.sku_variant || "—")
          : `${group.lines.length} variants (${group.distinctSizes.join(", ")})`,
      };
    case "qty":
      return { text: String(group.totalQty) };
    case "order_date":
      return { text: group.orderDate || "—" };
    case "payment":
      return { text: group.payment || "—" };
    case "stage":
      return { text: group.stage || "NEW" };
    case "issue":
      return { text: group.issue || "—" };
    case "action":
      return { text: group.action || "—" };
    case "owner":
      return { text: group.owner || "—" };
    case "notes":
      return { text: group.notes || "—" };
    default: {
      const firstVal = group.lines[0]?.[key] || "";
      const allSame = group.lines.every((l) => (l[key] || "") === firstVal);
      return {
        text: firstVal || "—",
        sub: !allSame && group.lines.length > 1 ? "Varies across items" : undefined,
      };
    }
  }
}

/* A dropdown that writes one cell back to the sheet.
 *
 * This was a native <select>, chosen because the table scrolls and an anchored
 * popover would be clipped at the scroll edge. The native control solved the
 * clipping but gave away control of where the list opens: with a long list near
 * the top of the viewport Chrome drops it UPWARD, over the toolbar, which is
 * what people were hitting on the Owner column.
 *
 * So the list is now ours, rendered through a portal with fixed positioning:
 * outside every overflow container (no clipping) and positioned by us, which
 * means it opens DOWNWARD and only flips up when there is genuinely no room.
 * Keyboard support the native control gave for free is re-implemented below.
 *
 * `onSave` resolves true/false — the parent owns the optimistic value and the
 * revert, so this component stays presentational apart from its flash.
 */
const MENU_MAX_HEIGHT = 264;
const MENU_GAP = 4;

function EditableCell({
  value,
  columnKey,
  options,
  onSave,
  disabled,
  compact,
}: {
  value: string;
  columnKey: PreorderColumnKey;
  options?: string[];
  onSave: (next: string) => Promise<boolean>;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<"ok" | "err" | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menu, setMenu] = useState<{ top: number; left: number; width: number; flipped: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEscapeLayer(() => { setOpen(false); triggerRef.current?.focus(); }, open);

  const choices = optionsFor(columnKey, value, options);
  const plate = `inline-flex items-center justify-center rounded-md border font-semibold ${compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-1 text-[10px]"} ${statusPlate(columnKey, value)}`;
  const label = humanizeStatus(value);

  /* Measured from the trigger, in viewport coordinates, because the menu is
     `position: fixed`. Downward is the default; it flips only when the space
     below cannot hold the menu AND there is more room above. */
  const place = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom - MENU_GAP;
    const above = rect.top - MENU_GAP;
    const wanted = Math.min(MENU_MAX_HEIGHT, choices.length * 30 + 8);
    const flipped = below < wanted && above > below;
    const width = Math.min(Math.max(rect.width, 168), 280);
    setMenu({
      top: flipped ? Math.max(MENU_GAP, rect.top - MENU_GAP) : rect.bottom + MENU_GAP,
      left: Math.min(Math.max(MENU_GAP, rect.left), window.innerWidth - width - MENU_GAP),
      width,
      flipped,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
    // The table body scrolls under a fixed menu, so the anchor would drift.
    // Closing is the honest response — a menu that follows a row the reader is
    // scrolling away from is worse than one that gets out of the way.
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((current) => Math.min(choices.length - 1, current + 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((current) => Math.max(0, current - 1));
      } else if (event.key === "Home") {
        event.preventDefault();
        setActiveIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setActiveIndex(choices.length - 1);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const picked = choices[activeIndex];
        if (picked !== undefined) void handleChange(picked);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeIndex, choices]);

  if (disabled) {
    return value ? (
      <span className={plate} title={value}>{label}</span>
    ) : (
      <span className="text-dark-text3/60">—</span>
    );
  }

  const handleChange = async (next: string) => {
    setOpen(false);
    if (next === value) return;
    setSaving(true);
    setFlash(null);
    const ok = await onSave(next);
    setSaving(false);
    setFlash(ok ? "ok" : "err");
    window.setTimeout(() => setFlash(null), 1800);
  };

  const triggerClass = value
    ? plate
    : `inline-flex items-center justify-center rounded-md border border-dashed border-dark-border bg-transparent font-medium text-dark-text3 ${compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-1 text-[10px]"}`;

  return (
    <span
      className="relative inline-flex items-center"
      /* the row opens the order modal; choosing a value must not also do that */
      onClick={(event) => event.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={saving}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${label || "Not set"} — click to change, writes to the sheet`}
        onClick={(event) => {
          event.stopPropagation();
          setActiveIndex(Math.max(0, choices.indexOf(value)));
          setOpen((current) => !current);
        }}
        className={`${triggerClass} ${compact ? "gap-0.5 pr-1" : "gap-1 pr-1.5"} max-w-44 cursor-pointer truncate text-center outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:cursor-wait disabled:opacity-60 ${
          flash === "ok" ? "ring-2 ring-emerald-500/60" : flash === "err" ? "ring-2 ring-rose-500/60" : ""
        }`}
      >
        <span className="truncate">{label || "— none —"}</span>
        <ChevronDown aria-hidden className={`${compact ? "h-2.5 w-2.5" : "h-3 w-3"} shrink-0 opacity-70`} />
      </button>

      {open && menu &&
        createPortal(
          <>
            {/* Click-away. Fixed and full-screen so a click anywhere closes it,
                including over the table it is floating above. */}
            <div className="fixed inset-0 z-[11050]" onMouseDown={() => setOpen(false)} />
            <ul
              role="listbox"
              aria-label={columnKey}
              style={{
                position: "fixed",
                top: menu.flipped ? undefined : menu.top,
                bottom: menu.flipped ? window.innerHeight - menu.top : undefined,
                left: menu.left,
                width: menu.width,
                maxHeight: MENU_MAX_HEIGHT,
              }}
              className="z-[11051] overflow-y-auto rounded-md border border-dark-border2/70 bg-white py-1 shadow-[0_16px_40px_-12px_rgba(15,23,42,0.35)] dark:bg-dark-bg2 dark:shadow-[0_16px_40px_-12px_rgba(0,0,0,0.65)]"
            >
              {choices.map((option, index) => {
                const selected = option === value;
                return (
                  <li key={option || "__blank"} role="option" aria-selected={selected}>
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleChange(option);
                      }}
                      className={`flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11px] transition-colors duration-150 ${
                        index === activeIndex ? "bg-dark-bg3" : ""
                      } ${selected ? "font-semibold text-dark-text" : "text-dark-text2"}`}
                    >
                      <span className="flex-1 truncate">{humanizeStatus(option) || "— none —"}</span>
                      {selected && <Check className="h-3 w-3 shrink-0 text-emerald-500 dark:text-emerald-400" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>,
          document.body,
        )}

      {flash === "ok" && (
        <Check className="pointer-events-none absolute -right-3.5 h-3 w-3 text-emerald-500 dark:text-emerald-400" aria-hidden />
      )}
      {flash === "err" && (
        <AlertTriangle className="pointer-events-none absolute -right-3.5 h-3 w-3 text-rose-500 dark:text-rose-400" aria-hidden />
      )}
    </span>
  );
}

function MetricCard({
  label,
  value,
  note,
  icon,
  accent,
  onClick,
}: {
  label: string;
  value: number;
  note?: string;
  icon: React.ReactNode;
  accent: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-dark-border bg-white p-3 text-left transition-colors hover:border-indigo-500/30 dark:bg-dark-bg2"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[10px] uppercase tracking-wider text-dark-text3">{label}</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-dark-text">{value}</div>
          {note && <div className="mt-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400">{note}</div>}
        </div>
        <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-md ${accent}`}>{icon}</span>
      </div>
    </button>
  );
}

function DetailField({ label, value }: { label: string; value?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3">{label}</div>
      <div className="mt-1 break-words text-[11px] font-bold text-dark-text">{value || "—"}</div>
    </div>
  );
}

/** A detail field that becomes a control when the sheet defines a list for its
 *  column, and stays a read-only field when it does not. Same component either
 *  way, so the panel does not need to know which columns are editable. */
function DetailControl({
  label,
  value,
  columnKey,
  options,
  canEdit,
  onSave,
}: {
  label: string;
  value: string;
  columnKey: PreorderColumnKey;
  options?: string[];
  canEdit: boolean;
  onSave: (next: string) => Promise<boolean>;
}) {
  if (!options?.length) return <DetailField label={label} value={value} />;
  return (
    <div className="min-w-0">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3">{label}</div>
      <div className="mt-1">
        <EditableCell
          value={value}
          columnKey={columnKey}
          options={options}
          disabled={!canEdit}
          onSave={onSave}
        />
      </div>
    </div>
  );
}

export function buildPreorderGroups(items: PreorderLine[]): OrderGroup[] {
    const grouped = new Map<string, PreorderLine[]>();
    for (const line of items) {
      const key = normalizeOrderKey(line.order_number) || line.record_id;
      grouped.set(key, [...(grouped.get(key) || []), line]);
    }
    return Array.from(grouped, ([key, lines]) => {
      const issueLine = lines.find((line) => line.issue) || lines[0];
      const ownerLine = lines.find((line) => line.owner) || lines[0];
      const distinctStyles = Array.from(new Set(lines.map((l) => l.style).filter(Boolean)));
      const distinctColors = Array.from(new Set(lines.map((l) => l.color).filter(Boolean)));
      const distinctSizes = Array.from(new Set(lines.map((l) => l.size).filter(Boolean)));
      const totalQty = lines.reduce((acc, l) => {
        const parsed = parseInt(l.qty, 10);
        return acc + (Number.isNaN(parsed) ? 1 : parsed);
      }, 0);
      const primaryRecordId = lines[0]?.record_id || "";
      const orderDate = lines.find((l) => l.order_date)?.order_date || lines[0]?.order_date || "";
      const payment = lines.find((l) => l.payment)?.payment || lines[0]?.payment || "";

      return {
        key,
        orderNumber: lines[0]?.order_number || key,
        customer: lines[0]?.customer || "",
        lines,
        stage: groupStage(lines),
        issue: issueLine?.issue || "",
        action: issueLine?.action || "",
        owner: ownerLine?.owner || "",
        notes: lines.find((line) => line.notes)?.notes ?? "",
        totalQty,
        distinctStyles,
        distinctColors,
        distinctSizes,
        primaryRecordId,
        orderDate,
        payment,
      };
    }).sort((a, b) => (STAGE_PRIORITY[a.stage] ?? 50) - (STAGE_PRIORITY[b.stage] ?? 50));
}

export function OrderModal({
  embedded = false,
  group,
  sheetUrl,
  optionsByKey,
  canEdit,
  onUpdateOrder,
  onUpdateLine,
  onClose, position = 1, total = 1, onPrevious, onNext, selectedTab, onTabChange,
}: {
  position?: number; total?: number; onPrevious?: () => void; onNext?: () => void; selectedTab?: string; onTabChange?: (tab: string) => void;
  embedded?: boolean;
  group: OrderGroup;
  sheetUrl?: string;
  optionsByKey: Map<PreorderColumnKey, string[]>;
  canEdit: boolean;
  onUpdateOrder: (group: OrderGroup, field: PreorderColumnKey, value: string) => Promise<boolean>;
  onUpdateLine: (sheetRow: number, field: PreorderColumnKey, value: string) => Promise<boolean>;
  onClose: () => void;
}) {
  /* No local copy of the workflow values and no Save button: these write
     straight to the sheet, and the row this modal is built from already
     carries the optimistic value, so the table behind it updates with it.
     They used to live in localStorage, which meant an edit was invisible to
     everyone else and to the sheet itself. */
  const editedStage = group.stage || "NEW";

  const primaryLine = group.lines[0];
  const sourceRowUrl = sheetUrl && primaryLine?.sheet_row ? `${sheetUrl}&range=A${primaryLine.sheet_row}` : sheetUrl;

  /* Each of these is one column of the order. Writing it sets that column on
     every line of the order — which is what "update whole order" has always
     meant here; it just used to mean it only inside this browser. */
  const WHOLE_ORDER_FIELDS: { key: PreorderColumnKey; label: string; value: string }[] = [
    { key: "stage", label: "Stage", value: editedStage },
    { key: "owner", label: "Owner", value: group.owner },
    { key: "action", label: "Next action", value: group.action },
  ];

  const info = <>
        <div className="p-4 sm:p-5">
          <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_230px]">
            <div className="space-y-3">
              <section className="rounded-xl border border-cyan-200 bg-cyan-50/70 p-4 dark:border-cyan-500/30 dark:bg-cyan-500/10">
                <div className="mb-3 text-[9px] font-semibold uppercase tracking-wider text-cyan-700 dark:text-cyan-300">Order line items</div>
                <div className="space-y-2">
                  {group.lines.map((line) => (
                    <div key={`${line.record_id}-${line.sheet_row}`} className="flex items-center justify-between gap-3 rounded-md bg-white px-3 py-2.5 shadow-sm dark:bg-slate-900">
                      <div className="min-w-0 truncate text-[11px] font-semibold text-dark-text dark:text-white">{itemSummary(line)} <span className="text-dark-text3">× {line.qty || "—"}</span></div>
                      <span className={`shrink-0 rounded-xl border px-2 py-1 text-[8px] font-semibold ${stageClasses[line.stage] || stageClasses.CANCELLED}`}>{line.stage || "NEW"}</span>
                    </div>
                  ))}
                </div>
              </section>

              {group.lines.map((line, index) => (
                <div key={`details-${line.record_id}-${line.sheet_row}`} className="space-y-3">
                  {group.lines.length > 1 && <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Line item {index + 1}</div>}
                  <section className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <DetailField label="Order #" value={displayOrderNumber(line.order_number)} />
                    <DetailField label="Customer" value={line.customer} />
                  </section>
                  <section className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-4">
                    <DetailField label="Style" value={line.style} />
                    <DetailField label="Color" value={line.color} />
                    <DetailField label="Size" value={line.size} />
                    <DetailField label="Qty" value={line.qty} />
                  </section>
                  <section className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-3">
                    <DetailField label="SKU / Variant" value={line.sku_variant} />
                    <DetailField label="Order Date" value={line.order_date} />
                    <DetailField label="Source" value={line.source} />
                  </section>
                  <section className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-3">
                    {([
                      { key: "payment", label: "Payment", value: line.payment },
                      { key: "fulfillment", label: "Fulfillment", value: line.fulfillment },
                      { key: "shipment", label: "Shipment", value: line.shipment },
                    ] as { key: PreorderColumnKey; label: string; value: string }[]).map((field) => (
                      <DetailControl
                        key={field.key}
                        label={field.label}
                        value={field.value}
                        columnKey={field.key}
                        options={optionsByKey.get(field.key)}
                        canEdit={canEdit}
                        onSave={(next) => onUpdateLine(line.sheet_row, field.key, next)}
                      />
                    ))}
                    <DetailField label="Tracking" value={line.tracking} />
                    <DetailField label="Ship Date" value={line.ship_date} />
                    <DetailControl
                      label="Delivery"
                      value={line.delivery}
                      columnKey="delivery"
                      options={optionsByKey.get("delivery")}
                      canEdit={canEdit}
                      onSave={(next) => onUpdateLine(line.sheet_row, "delivery", next)}
                    />
                  </section>
                  <section className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-3">
                    <DetailField label="Factory ETA" value={line.factory_eta} />
                    <DetailField label="Factory / PO" value={line.factory_po} />
                    <DetailField label="Factory Shipment" value={line.factory_shipment} />
                    <DetailField label="Delay Reason" value={line.delay_reason} />
                    <DetailField label="Age" value={line.age} />
                    <DetailField label="Record ID" value={line.record_id} />
                  </section>
                </div>
              ))}

              <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <DetailField label="Notes" value={group.notes} />
                <div className="mt-4"><DetailField label="System Updated" value={primaryLine?.system_updated} /></div>
              </section>
            </div>

            <aside className="space-y-3 md:sticky md:top-0">
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="mb-3 text-[9px] font-semibold uppercase tracking-wider text-dark-text3">Update whole order</div>
                <div className="space-y-3">
                  {WHOLE_ORDER_FIELDS.map((field) => {
                    const options = optionsByKey.get(field.key);
                    return (
                      <div key={field.key} className="block">
                        <span className="mb-1 block text-[9px] font-bold text-dark-text3">{field.label}</span>
                        {options?.length ? (
                          <EditableCell
                            value={field.value}
                            columnKey={field.key}
                            options={options}
                            disabled={!canEdit}
                            onSave={(next) => onUpdateOrder(group, field.key, next)}
                          />
                        ) : (
                          <span className="text-xs text-dark-text2">{field.value || "—"}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-[9px] leading-4 text-dark-text3">
                  {canEdit
                    ? `Writes to all ${group.lines.length} line item${group.lines.length === 1 ? "" : "s"} of this order in the sheet.`
                    : "You have read-only access to this board."}
                </p>
              </section>

              {group.issue && (
                <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/40 dark:bg-amber-500/10">
                  <div className="text-[10px] font-semibold text-amber-800 dark:text-amber-300">{group.issue}</div>
                  <p className="mt-1 text-[9px] leading-4 text-amber-700 dark:text-amber-200">Issue reported for this order in the source sheet.</p>
                </section>
              )}

              {sourceRowUrl && (
                <a href={sourceRowUrl} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[10px] font-semibold text-indigo-600 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50 dark:border-slate-700 dark:bg-slate-900 dark:text-indigo-300">
                  <ExternalLink className="h-3.5 w-3.5" /> Open source row
                </a>
              )}
            </aside>
          </div>
        </div>
  </>;
  const tools = orderTools("pre-orders", group.orderNumber, "", group.lines);
  if (embedded) return <OrderRecordSurface embedded label="Pre-orders" tools={tools} onClose={onClose} title={`Order ${displayOrderNumber(group.orderNumber)}`} subtitle={group.customer || "Customer not provided"}>{info}</OrderRecordSurface>;
  return <ProductErrorDetailModal issueKey={JSON.stringify(["pre-orders", group.key])} title={`Order ${displayOrderNumber(group.orderNumber)}`} content="" contextLabel="Pre-orders" canEdit={canEdit} onClose={onClose}
    selectedTab={selectedTab} onSelectedTabChange={onTabChange} layoutKey="preorderDashboard.modalSections.v1" sizeStorageKey="tdo.preorderDashboard.dialogSize.v1"
    badge={<span className={`rounded-md border px-2 py-1 text-xs ${stageClasses[editedStage] || NEUTRAL_PLATE}`}>{editedStage}</span>}
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous preorder" disabled={!onPrevious} onClick={onPrevious} className="flex h-full w-8 items-center justify-center hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="border-x border-dark-border px-2 text-xs text-dark-text3">{position} / {total}</span><button type="button" aria-label="Next preorder" disabled={!onNext} onClick={onNext} className="flex h-full w-8 items-center justify-center hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>}
    extraTabs={[{ key: "info", label: "Info", icon: <Info size={14} /> }]}
    trailingTabs={[{ key: "tools", label: "Add tool", icon: <Plus size={14} /> }]}
    renderExtraTab={tab => tab === "info" ? info : tab === "tools" ? <RecordTools context={tools} directAdd /> : null}
    footerContent={<span className="text-xs text-dark-text3">Workflow changes save directly to the source sheet.</span>} />;
}

export default function PreorderDashboardPage({ auth }: { auth: any }) {
  const canEdit = Boolean(auth?.canEdit?.("preorder_dashboard"));
  const [tab, setTab] = useState<"board" | "connections">("board");
  const inPanel = useWorkspaceSubtabs([{ key: "board", label: "Pre-Order Command Center" }, { key: "connections", label: "Connections" }], tab, key => setTab(key as never));
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("ALL");
  const [includeCompleted, setIncludeCompleted] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"orders" | "lines">("orders");
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [visibleColumns, setVisibleColumns] = useUserPreferenceState<PreorderColumnKey[]>("preorderDashboard.visibleColumns", PREORDER_COLUMNS.map(column => column.key));
  const [columnOrder, setColumnOrder] = useUserPreferenceState<PreorderColumnKey[]>("preorderDashboard.columnOrder", PREORDER_COLUMNS.map(column => column.key));
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("preorderDashboard.columnStyles", {});
  const updateColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const [modalTab, setModalTab] = useState("info");
  /* Values written to the sheet but not yet echoed back by the 30s poll,
     keyed `sheetRow:column`. Without this the next poll would visibly snap an
     edited cell back to its old value for a moment. */
  const [cellOverrides, setCellOverrides] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(1);


  /* This board is as wide as the sheet behind it, so it asks Layout to fold
     the department rail on arrival. `tdo:sidebar-collapse` is the unpaired
     "fold now" request — a dialog-open would unbalance Layout's dialog depth. */
  useEffect(() => {
    window.dispatchEvent(new Event("tdo:sidebar-collapse"));
  }, []);

  const toggleExpand = (key: string, event: React.MouseEvent) => {
    event.stopPropagation();
    setExpandedKeys((current) => {
      const updated = new Set(current);
      if (updated.has(key)) updated.delete(key);
      else updated.add(key);
      return updated;
    });
  };

  const fetchData = async (silent = false) => {
    if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const response = await api.preorderDashboard.getData() as DashboardResponse;
      setData(response);
      // Once the sheet reports the value we wrote, the override has done its
      // job — dropping it lets later edits made directly in the sheet show up.
      setCellOverrides((current) => {
        if (!Object.keys(current).length) return current;
        const next = { ...current };
        const byRow = new Map((response.items || []).map((line) => [line.sheet_row, line]));
        for (const mapKey of Object.keys(next)) {
          const separator = mapKey.indexOf(":");
          const line = byRow.get(Number(mapKey.slice(0, separator)));
          const field = mapKey.slice(separator + 1) as PreorderColumnKey;
          if (line && (line[field] || "") === next[mapKey]) delete next[mapKey];
        }
        return next;
      });
    } catch (err: any) {
      setError(err?.message || "Unable to load the Pre-Order Data sheet.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { void fetchData(); }, []);

  /* The sheet decides which columns are dropdowns; the fallback only covers the
     window before the first response (and a failed validation read). */
  const columnOptions = data?.column_options;
  const optionsByKey = useMemo(() => {
    const entries = Object.entries(columnOptions || {}).filter(
      ([key, values]) =>
        Array.isArray(values) &&
        values.length > 0 &&
        PREORDER_COLUMNS.some((column) => column.key === key),
    ) as [PreorderColumnKey, string[]][];
    return new Map(entries);
  }, [columnOptions]);
  const editableKeys = useMemo(
    () => (optionsByKey.size ? new Set(optionsByKey.keys()) : new Set(FALLBACK_KEYS)),
    [optionsByKey],
  );

  /* Every derived view reads from here, so an optimistic edit shows up in the
     orders table, the line table, the stage counts and the modal at once. */
  const items = useMemo<PreorderLine[]>(() => {
    const raw = data?.items || [];
    const overrideKeys = Object.keys(cellOverrides);
    if (!overrideKeys.length) return raw;
    return raw.map((line) => {
      let patched: PreorderLine | null = null;
      for (const key of editableKeys) {
        const override = cellOverrides[`${line.sheet_row}:${key}`];
        if (override !== undefined && override !== line[key]) {
          patched = { ...(patched || line), [key]: override };
        }
      }
      return patched || line;
    });
  }, [data?.items, cellOverrides, editableKeys]);

  /** Optimistic write-back. Resolves false and reverts if the sheet refuses. */
  const applyCellUpdate = async (sheetRow: number, key: PreorderColumnKey, next: string): Promise<boolean> => {
    const mapKey = `${sheetRow}:${key}`;
    setSaveError(null);
    setCellOverrides((current) => ({ ...current, [mapKey]: next }));
    try {
      await api.preorderDashboard.updateCell({
        sheet_row: sheetRow,
        col_name: key,
        col_index: 0,
        value: next,
      });
      return true;
    } catch (err: any) {
      // Drop the override so the cell falls back to the sheet's own value.
      setCellOverrides((current) => {
        const reverted = { ...current };
        delete reverted[mapKey];
        return reverted;
      });
      setSaveError(err?.message || `Could not save ${key.replace("_", " ")} — the sheet was not changed.`);
      return false;
    }
  };

  /** Sets one column across every line of an order.
   *
   *  Sequential rather than parallel: an order with several lines would
   *  otherwise fire a burst of writes at the Sheets API, and if one fails
   *  mid-burst it is harder to say which rows actually changed. Each call is
   *  optimistic on its own, so the board still updates immediately. */
  const applyOrderUpdate = async (
    group: OrderGroup,
    field: PreorderColumnKey,
    value: string,
  ): Promise<boolean> => {
    let allOk = true;
    for (const line of group.lines) {
      const ok = await applyCellUpdate(line.sheet_row, field, value);
      if (!ok) allOk = false;
    }
    return allOk;
  };

  const groups = useMemo(() => buildPreorderGroups(items), [items]);

  const visibleGroups = useMemo(() => {
    return groups.filter((group) => {
      if (!includeCompleted && TERMINAL_STAGES.has(group.stage)) return false;
      if (stageFilter !== "ALL" && group.stage !== stageFilter) return false;
      if (search.trim()) {
        const haystack = buildGroupSearchHaystack(group);
        if (!queryMatches(haystack, search)) return false;
      }
      return true;
    });
  }, [groups, includeCompleted, search, stageFilter]);

  const visibleLines = useMemo(() => items.filter((line) => {
    if (!includeCompleted && TERMINAL_STAGES.has(line.stage)) return false;
    if (stageFilter !== "ALL" && line.stage !== stageFilter) return false;
    if (search.trim()) {
      const haystack = buildSearchHaystack(line);
      if (!queryMatches(haystack, search)) return false;
    }
    return true;
  }), [items, includeCompleted, search, stageFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, stageFilter, includeCompleted, viewMode, pageSize]);

  const totalRows = viewMode === "orders" ? visibleGroups.length : visibleLines.length;
  const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(totalRows / pageSize));
  const currentPage = Math.min(page, totalPages);
  const sliceStart = pageSize === 0 ? 0 : (currentPage - 1) * pageSize;
  const sliceEnd = pageSize === 0 ? totalRows : sliceStart + pageSize;
  const pagedGroups = pageSize === 0 ? visibleGroups : visibleGroups.slice(sliceStart, sliceEnd);
  const pagedLines = pageSize === 0 ? visibleLines : visibleLines.slice(sliceStart, sliceEnd);

  const selectedGroup = groups.find((group) => group.key === selectedKey) || null;
  const summary = data?.summary || EMPTY_SUMMARY;
  const orderedColumns = [...columnOrder, ...PREORDER_COLUMNS.map(column => column.key).filter(key => !columnOrder.includes(key))].map(key => PREORDER_COLUMNS.find(column => column.key === key)!).filter(Boolean);
  const activeColumns = orderedColumns.filter(column => visibleColumns.includes(column.key));
  const labelFor = (key: PreorderColumnKey) => columnStyles[`preorder:${key}`]?.label || PREORDER_COLUMNS.find(column => column.key === key)!.label;
  const keyFor = (label: string) => PREORDER_COLUMNS.find(column => labelFor(column.key) === label)?.key;
  const pins = useTableColumnPins("preorderDashboard.columnPins", viewMode, activeColumns.map(column => ({ key: column.key, label: labelFor(column.key) })));
  const pinRowProps = { ...pins.rowProps, columnKeys: ["__expand", ...pins.rowProps.columnKeys], order: ["__expand", ...pins.rowProps.order] };
  const nativeColumns: FiltersColumnsConfig = {
    columns: orderedColumns.map(column => labelFor(column.key)), visibleColumns: activeColumns.map(column => labelFor(column.key)),
    onToggleColumn: label => { const key = keyFor(label); if (key) toggleColumn(key); },
    onShowAll: () => setVisibleColumns(PREORDER_COLUMNS.map(column => column.key)),
    onReset: () => { setVisibleColumns(PREORDER_COLUMNS.map(column => column.key)); setColumnOrder(PREORDER_COLUMNS.map(column => column.key)); },
    onDeleteColumn: label => { const key = keyFor(label); if (key) setVisibleColumns(current => current.length > 1 ? current.filter(item => item !== key) : current); },
    onReorder: (source, target) => { const from = keyFor(source), to = keyFor(target); if (!from || !to) return; const next = orderedColumns.map(column => column.key).filter(key => key !== from); next.splice(next.indexOf(to), 0, from); setColumnOrder(next); },
    columnOverrides: Object.fromEntries(orderedColumns.map(column => [labelFor(column.key), columnStyles[`preorder:${column.key}`] || {}])),
    onUpdateOverride: (label, patch) => { const key = keyFor(label); if (key) updateColumnStyle(`preorder:${key}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
  };
  const navigationGroups = viewMode === "orders" ? visibleGroups : groups.filter(group => visibleLines.some(line => group.lines.some(item => item.record_id === line.record_id)));
  const selectedIndex = navigationGroups.findIndex(group => group.key === selectedKey);
  const stageOptions = useMemo(() => {
    const stages = new Set(items.map((line) => line.stage).filter(Boolean));
    return Array.from(stages).sort((a, b) => (STAGE_PRIORITY[a] ?? 50) - (STAGE_PRIORITY[b] ?? 50));
  }, [items]);
  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (viewMode === "orders") {
      for (const group of groups) counts[group.stage] = (counts[group.stage] || 0) + 1;
    } else {
      for (const line of items) counts[line.stage] = (counts[line.stage] || 0) + 1;
    }
    return counts;
  }, [groups, items, viewMode]);

  const toggleColumn = (key: PreorderColumnKey) => {
    setVisibleColumns((current) => {
      if (current.includes(key)) return current.length === 1 ? current : current.filter((item) => item !== key);
      return [...current, key];
    });
  };

  const chooseWorkflow = (stage: string) => {
    setStageFilter(stage);
    if (stage === "COMPLETED") setIncludeCompleted(true);
  };

  return (
    <PC.Provider key={viewMode} panelKey={viewMode === "orders" ? "preorder_dashboard.orders" : "preorder_dashboard.lines"} user={auth.user} allowCustom={tab === "board"} columnStyles={columnStyles} onColumnStyleChange={updateColumnStyle}>
    <div className="min-h-full bg-dark-bg text-dark-text">
      <header className="border-b border-dark-border bg-white px-4 py-4 dark:bg-dark-bg2 sm:px-6">
        <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-start">
          <OrdersPageTitle><div>
            <PanelTitle className="flex items-center gap-2 text-xl font-bold text-dark-text">
              <Layers size={18} className="text-indigo-500 dark:text-indigo-400" />
              Pre-Order Command Center
            </PanelTitle>
          </div></OrdersPageTitle>
          <OrdersToolbar><FilterToolbar
            updatedAt={data?.source_synced_at}
            pinned={tab === "board" && <PinnedColumnsDropdown key={viewMode} {...pins.menuProps} />}
            columns={tab === "board" && <PC.MasterToolbar native={nativeColumns} onRenameNative={canEdit ? (label, next) => { const key = keyFor(label); if (key) updateColumnStyle(`preorder:${key}`, { label: next }); } : undefined} />}
            refresh={{ onRefresh: () => fetchData(), refreshing: refreshing, disabled: loading, title: "Refresh source" }}
          /></OrdersToolbar>
        </div>
      </header>

      <main className="space-y-3 p-3 sm:p-4 lg:p-5">
        <div className="flex items-center">
          {!inPanel && <div className="inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
            {([
              { key: "board", label: "Pre-Order Command Center", icon: Layers },
              { key: "connections", label: "Connections", icon: Shield },
            ] as const).map((entry) => {
              const active = tab === entry.key;
              const Icon = entry.icon;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => setTab(entry.key)}
                  aria-current={active ? "page" : undefined}
                  className={`flex h-9 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md px-4 text-xs font-semibold transition-colors duration-150 ${
                    active
                      ? "bg-white text-dark-accent shadow-[0_1px_2px_rgba(15,23,42,0.08)] ring-1 ring-dark-accent/25 dark:bg-dark-bg3 dark:shadow-none"
                      : "text-dark-text3 hover:bg-dark-bg3/60 hover:text-dark-text2"
                  }`}
                >
                  <Icon size={15} className={active ? "" : "opacity-70"} />
                  {entry.label}
                </button>
              );
            })}
          </div>}
        </div>

        {tab === "board" ? (
        <div className="space-y-3">
        {error && (
          <div className="flex items-center justify-between gap-4 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{error}</span>
            <button type="button" onClick={() => fetchData()} className="font-semibold underline">Retry</button>
          </div>
        )}

        {saveError && (
          <div className="flex items-center justify-between gap-4 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{saveError}</span>
            <button type="button" onClick={() => setSaveError(null)} className="shrink-0 rounded-md p-1 transition hover:bg-rose-500/10" title="Dismiss"><X className="h-3.5 w-3.5" /></button>
          </div>
        )}

        <section className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
          <MetricCard label="Open line items" value={summary.open_line_items} icon=<ClipboardList className="h-4 w-4" /> accent="bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300" onClick={() => { setStageFilter("ALL"); setIncludeCompleted(false); }} />
          <MetricCard label="Needs attention" value={summary.needs_attention} note="Do these first" icon=<AlertTriangle className="h-4 w-4" /> accent="bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300" onClick={() => chooseWorkflow("ACTION NEEDED")} />
          <MetricCard label="Missing / passed ETA" value={summary.missing_passed_eta} icon=<Factory className="h-4 w-4" /> accent="bg-orange-100 text-orange-600 dark:bg-orange-500/15 dark:text-orange-300" />
          <MetricCard label="At factory" value={summary.at_factory} icon=<Boxes className="h-4 w-4" /> accent="bg-violet-100 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300" onClick={() => chooseWorkflow("FACTORY")} />
          <MetricCard label="Shipped" value={summary.shipped} icon=<PackageCheck className="h-4 w-4" /> accent="bg-sky-100 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300" onClick={() => chooseWorkflow("SHIPPED")} />
        </section>

        {/* The filter strip is the table's own chrome, so it lives inside the
            table card rather than floating between it and the tiles. Radius and
            interaction follow 01_TDO_UI_UX_DESIGN_SYSTEM §4/§5: rounded-md on
            controls, rounded-full reserved for the stage toggle pills. */}
        <section className="w-full overflow-hidden rounded-md border border-dark-border bg-white dark:bg-dark-bg2">
          <OrdersActions><div className="inline-flex rounded-md border border-dark-border bg-dark-bg2 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("orders")}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs cursor-pointer transition-colors duration-150 ${
                  viewMode === "orders" ? "bg-dark-bg3 font-medium text-dark-text" : "text-dark-text3 hover:text-dark-text2"
                }`}
                title="Show 1 deduplicated row per order"
              >
                <Boxes size={12} />
                <span>By Order ({groups.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("lines")}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs cursor-pointer transition-colors duration-150 ${
                  viewMode === "lines" ? "bg-dark-bg3 font-medium text-dark-text" : "text-dark-text3 hover:text-dark-text2"
                }`}
                title="Show all raw spreadsheet line items"
              >
                <Layers size={12} />
                <span>All Line Items ({items.length})</span>
              </button>
            </div>

</OrdersActions>
          <div className="space-y-3 p-3">
          <OrdersFilters><div className="orders-filter-row flex flex-wrap items-center gap-2">
            <div className="relative w-[200px] min-w-0 max-w-full">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Search pre-orders"
                placeholder="Search pre-orders..."
                title="Search order, customer, style, color, size or SKU"
                className="input-field h-9 text-xs w-full pl-7 pr-8"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text2"
                  title="Clear search"
                >
                  <X size={11} />
                </button>
              )}
            </div>

            <label className="ml-auto flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-3 text-xs text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3">
              <input
                type="checkbox"
                checked={includeCompleted}
                onChange={(event) => setIncludeCompleted(event.target.checked)}
                className="h-3 w-3 cursor-pointer rounded border-dark-border bg-dark-bg3 text-indigo-500 focus:ring-0 focus:ring-offset-0"
              />
              Include completed
            </label>

            {(stageFilter !== "ALL" || search) && (
              <button
                type="button"
                data-clear-filters onClick={() => { setStageFilter("ALL"); setSearch(""); }}
                className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 px-3 text-xs text-dark-text3 cursor-pointer transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text2"
              >
                <X size={11} /> Clear
              </button>
            )}
</div></OrdersFilters>
          {/* Stage filter. Each pill wears its own stage colour — the same
              vocabulary as the Stage column plates — so the filter and the data
              read as one system rather than two. Unselected, the colour is
              carried by a single dot and the pill stays quiet; selected, the
              whole plate takes the tone. A stage with nothing in it is dimmed
              rather than hidden: it is still a fact about the sheet. */}
          <OrdersFilters><div className="flex w-full flex-wrap items-center gap-2">
            {(["ALL", ...workflowMeta.map((item) => item.stage)] as string[])
              .concat(stageOptions.filter((stage) => !workflowMeta.some((item) => item.stage === stage)))
              .map((stage) => {
                const selected = stageFilter === stage;
                const label = stage === "ALL" ? "All stages" : stage;
                const count = stage === "ALL"
                  ? (viewMode === "orders" ? groups.length : items.length)
                  : stageCounts[stage] || 0;
                const plate = stage === "ALL" ? ALL_STAGES_PLATE : stageClasses[stage] || NEUTRAL_PLATE;
                return (
                  <button
                    key={stage}
                    type="button"
                    onClick={() => chooseWorkflow(stage)}
                    aria-pressed={selected}
                    title={`${label} · ${count}`}
                    className={`group flex h-8 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border pl-2.5 pr-2 text-[11px] font-semibold uppercase tracking-wide transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${PILL_LIFT} ${
                      selected
                        ? `${plate} shadow-sm ring-1 ring-inset ring-black/5 dark:ring-white/10`
                        : `border-dark-border bg-dark-bg2 text-dark-text3 hover:border-dark-border2 hover:bg-dark-bg3 hover:text-dark-text2 ${count === 0 ? "opacity-55" : ""}`
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`h-1.5 w-1.5 shrink-0 rounded-full transition-opacity duration-150 ${STAGE_DOT[stage] || "bg-slate-400"} ${
                        selected ? "opacity-0" : "opacity-90"
                      }`}
                    />
                    {label}
                    <span
                      className={`ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[10px] font-bold tabular-nums ${
                        selected ? "bg-white/70 dark:bg-white/10" : "bg-dark-bg3 text-dark-text3"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
          </div></OrdersFilters>
          </div>

            <PageLoadingBoundary compact className="min-w-0 grid-cols-1" skeletonKey="preorder_dashboard" tab={viewMode} contentOnly scope="page" name="Preorder Dashboard" variant="table" loading={loading && !data} error={Boolean(error)} columns={activeColumns.map(column => ({ ...column, kind: column.key === "style" || column.key === "sku_variant" ? "sku" as const : column.key === "stage" || column.key === "payment" || column.key === "fulfillment" ? "dropdown" as const : "text" as const }))}>
            <div className="relative">
              <div className="max-h-[calc(100vh-22rem)] overflow-auto">
                <ColorableTable id="PreorderDashboardPage-1"><table className="w-max min-w-full border-separate border-spacing-0 text-left text-xs">
                  <thead className="sticky top-0 z-20 border-b border-dark-border bg-dark-bg2 shadow-[0_1px_0_rgb(var(--border))]">
                    <PinnedTableRow {...pinRowProps}>
                      <th className="w-10 px-2 py-2.5 text-center"></th>
                      {activeColumns.map((column) => (
                        <th
                          key={column.key}
                          className={`whitespace-nowrap px-2 py-2.5 font-semibold ${
                            editableKeys.has(column.key) || column.key === "qty" ? "text-center" : "text-left"
                          }`}
                        >
                          {/* One header colour for every column, like the other dashboards (tester BUG-189); a colour picked in Customize still wins. */}
                          <span style={{ backgroundColor: columnStyles[`preorder:${column.key}`]?.color }} className={`inline-flex rounded-md ${columnStyles[`preorder:${column.key}`]?.color ? "[&>span]:!bg-transparent [&>span]:!text-slate-900" : ""}`}><ColumnPill label={`${columnStyles[`preorder:${column.key}`]?.emoji || ""} ${labelFor(column.key)}`.trim()} tone="indigo" /></span>
                        </th>
                      ))}
                      <PC.Headers />
                    </PinnedTableRow>
                  </thead>
                  <tbody>
                    {viewMode === "orders" && pagedGroups.map((group, rowIndex) => {
                      const isExpanded = expandedKeys.has(group.key);
                      const hasMultiple = group.lines.length > 1;
                      return (
                        <Fragment key={group.key}>
                          <PinnedTableRow {...pinRowProps}
                            onClick={() => setSelectedKey(group.key)}
                            className={`cursor-pointer border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 ${
                              isExpanded ? "bg-dark-bg3/40" : rowIndex % 2 ? "bg-dark-bg2/60" : "bg-dark-bg2"
                            } h-10`}
                          >
                            <td className="w-10 px-2 py-2 text-center">
                              {hasMultiple ? (
                                <button
                                  type="button"
                                  onClick={(e) => toggleExpand(group.key, e)}
                                  className="grid h-6 w-6 place-items-center rounded-md text-dark-text3 transition hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                                  title={isExpanded ? "Collapse line items" : `Expand ${group.lines.length} line items`}
                                >
                                  <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                                </button>
                              ) : (
                                <span className="inline-block h-1.5 w-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                              )}
                            </td>
                            {activeColumns.map((column) => {
                              const cell = renderGroupCell(group, column.key);
                              if (column.key === "order_number") {
                                return (
                                  <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 text-xs font-bold text-dark-text">
                                    <div className="flex items-center gap-1.5">
                                      <span>{cell.text}</span>
                                      {hasMultiple && (
                                        <span className="inline-flex items-center rounded-md bg-indigo-50 px-1.5 py-0.5 text-[9px] font-bold text-indigo-700 ring-1 ring-inset ring-indigo-700/10 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-400/20">
                                          {group.lines.length} items
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                );
                              }
                              if (editableKeys.has(column.key)) {
                                /* A grouped row stands for N sheet rows. Writing
                                   one value would silently pick a row, so the
                                   control is live only when the order is a
                                   single line; otherwise edit it on the
                                   expanded line rows. */
                                const soleLine = group.lines.length === 1 ? group.lines[0] : null;
                                const current = cell.text === "—" ? "" : cell.text;
                                return (
                                  <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 text-center text-xs">
                                    <EditableCell
                                      value={current}
                                      columnKey={column.key}
                                      options={optionsByKey.get(column.key)}
                                      disabled={!canEdit || !soleLine}
                                      onSave={(next) => applyCellUpdate(soleLine!.sheet_row, column.key, next)}
                                    />
                                  </td>
                                );
                              }
                              if (column.key === "qty") {
                                return (
                                  <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 text-xs font-bold tabular-nums text-dark-text">
                                    {cell.text}
                                  </td>
                                );
                              }
                              return (
                                <td key={column.key} className={`max-w-72 whitespace-nowrap px-2 py-2 text-xs ${cellTypography(column.key)}`}>
                                  <span className={`block max-w-72 truncate ${cell.text === "—" ? "text-dark-text3/60" : ""}`} title={cell.text}>
                                    {cell.text}
                                  </span>
                                  {cell.sub && (
                                    <span className="block text-[10px] text-dark-text3">
                                      {cell.sub}
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                            <PC.Cells rowId={group.key} />
                          </PinnedTableRow>
                          {isExpanded &&
                            group.lines.map((line, idx) => (
                              <PinnedTableRow {...pinRowProps}
                                key={`${group.key}-line-${line.record_id}-${line.sheet_row || idx}`}
                                onClick={() => setSelectedKey(group.key)}
                                className="cursor-pointer border-b border-dashed border-dark-border/50 bg-dark-bg3/30 text-dark-text3 transition-colors hover:bg-dark-bg3/50 h-10"
                              >
                                <td className="w-10 px-2 py-2 text-center font-mono text-[10px] text-dark-text3">
                                  ↳
                                </td>
                                {activeColumns.map((column) => {
                                  const rawVal = line[column.key] || "";
                                  if (column.key === "order_number") {
                                    return (
                                      <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 text-xs text-dark-text3 italic">
                                        Item #{idx + 1}
                                      </td>
                                    );
                                  }
                                  if (editableKeys.has(column.key)) {
                                    return (
                                      <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 text-center">
                                        <EditableCell
                                          value={rawVal}
                                          columnKey={column.key}
                                          options={optionsByKey.get(column.key)}
                                          compact
                                          disabled={!canEdit}
                                          onSave={(next) => applyCellUpdate(line.sheet_row, column.key, next)}
                                        />
                                      </td>
                                    );
                                  }
                                  if (column.key === "size") {
                                    return (
                                      <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 font-bold text-indigo-600 dark:text-indigo-400">
                                        {rawVal || "—"}
                                      </td>
                                    );
                                  }
                                  return (
                                    <td key={column.key} className={`max-w-72 whitespace-nowrap px-2 py-2 text-xs ${cellTypography(column.key)}`}>
                                      <span className={`block max-w-72 truncate ${rawVal ? "" : "text-dark-text3/60"}`} title={rawVal}>
                                        {rawVal || "—"}
                                      </span>
                                    </td>
                                  );
                                })}
                                <PC.Spacer />
                              </PinnedTableRow>
                            ))}
                        </Fragment>
                      );
                    })}

                    {viewMode === "lines" && pagedLines.map((line, rowIndex) => (
                      <PinnedTableRow {...pinRowProps}
                        key={`${line.record_id}-${line.sheet_row}`}
                        onClick={() => setSelectedKey(normalizeOrderKey(line.order_number) || line.record_id)}
                        className={`cursor-pointer border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 ${
                          rowIndex % 2 ? "bg-dark-bg2/60" : "bg-dark-bg2"
                        } h-10`}
                      >
                        <td className="w-10 px-2 py-2 text-center">
                          <span className="inline-block h-1.5 w-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                        </td>
                        {activeColumns.map((column) => {
                          const rawValue = line[column.key] || "";
                          const value = column.key === "order_number" ? displayOrderNumber(rawValue) : rawValue || "—";
                          if (editableKeys.has(column.key)) {
                            return (
                              <td key={column.key} className="max-w-72 whitespace-nowrap px-2 py-2 text-center text-xs">
                                <EditableCell
                                  value={rawValue}
                                  columnKey={column.key}
                                  options={optionsByKey.get(column.key)}
                                  disabled={!canEdit}
                                  onSave={(next) => applyCellUpdate(line.sheet_row, column.key, next)}
                                />
                              </td>
                            );
                          }
                          return (
                            <td key={column.key} className={`max-w-72 whitespace-nowrap px-2 py-2 text-xs ${cellTypography(column.key)}`}>
                              <span className={`block max-w-72 truncate ${rawValue ? "" : "text-dark-text3/60"}`} title={rawValue}>
                                {value}
                              </span>
                            </td>
                          );
                        })}
                        <PC.Cells rowId={line.record_id} styleNo={line.style} />
                      </PinnedTableRow>
                    ))}
                  </tbody>
                </table></ColorableTable>
              </div>

              {!loading && !error && (viewMode === "orders" ? visibleGroups.length === 0 : visibleLines.length === 0) && (
                <div className="flex flex-col items-center justify-center border-t border-dark-border bg-white px-6 py-5 text-center text-xs text-dark-text3 dark:bg-slate-900">
                  <Search className="mb-2 h-6 w-6 text-slate-300 dark:text-slate-600" />
                  <p className="font-semibold text-dark-text2">
                    No {viewMode === "orders" ? "orders" : "sheet rows"} match the current filters or search.
                  </p>
                  {(search || stageFilter !== "ALL") && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch("");
                        setStageFilter("ALL");
                      }}
                      className="mt-2 text-xs font-bold text-indigo-600 underline hover:text-indigo-700 dark:text-indigo-400"
                    >
                      Clear filters and search
                    </button>
                  )}
                </div>
              )}
            </div>

            </PageLoadingBoundary>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dark-border bg-dark-bg3/40 px-3 py-2 text-[11px] text-dark-text3">
              <span className="tabular-nums">
                {totalRows === 0
                  ? `No ${viewMode === "orders" ? "orders" : "rows"}`
                  : `${sliceStart + 1}–${Math.min(sliceEnd, totalRows)} of ${totalRows} ${viewMode === "orders" ? "orders" : "rows"}`}
                <span className="ml-1 text-dark-text3/70">· {items.length} line items · {data?.sheet_tab || "Pre-Order Data"}</span>
              </span>

              <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                <ProductSelect
                  value={pageSize}
                  onChange={(event) => setPageSize(Number(event.target.value))}
                  className="input-field h-9 text-xs shrink-0 cursor-pointer"
                  title="Rows per page"
                >
                  {PAGE_SIZES.map((size) => (
                    <option key={size} value={size} className="bg-white text-slate-800 dark:bg-dark-bg2 dark:text-dark-text2">
                      {size === 0 ? "All rows" : `${size} / page`}
                    </option>
                  ))}
                </ProductSelect>
                {pageSize !== 0 && totalPages > 1 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                      className="tdo-pager-btn"
                    >
                      Prev
                    </button>
                    <span className="px-1.5 tabular-nums text-dark-text2">Page {currentPage} / {totalPages}</span>
                    <button
                      type="button"
                      disabled={currentPage >= totalPages}
                      onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                      className="tdo-pager-btn"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            </div>
          </section>

        </div>
        ) : (
          /* Connections tab — what this page is actually wired to. */
          <div className="mt-1 space-y-4">
            <div className="flex items-start gap-3 rounded-md border border-indigo-500/20 bg-indigo-500/5 p-4">
              <Shield className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-400" />
              <div>
                <h4 className="font-sans text-xs font-semibold tracking-wide text-indigo-600 dark:text-indigo-400">Connection Diagnostics</h4>
                <p className="mt-0.5 text-[11px] text-dark-text3">
                  The Pre-Order Command Center reads from, and writes back to, the integrations below.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Google Sheets API */}
              <div className="rounded-md border border-dark-border bg-white p-4 shadow-sm transition-all duration-300 hover:border-indigo-500/30 dark:bg-dark-bg2">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-emerald-500/10">
                      <FileText className="h-[15px] w-[15px] text-emerald-600 dark:text-emerald-400" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="truncate text-xs font-bold text-dark-text">Google Sheets API — Pre-Order Tracker</h4>
                      <p className="truncate text-[9px] text-dark-text3">{data?.sheet_tab || "Pre-Order Data"}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-bold text-emerald-700 dark:text-emerald-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500 dark:bg-emerald-400" />
                    Connected
                  </div>
                </div>
                <p className="mb-4 text-[10px] leading-relaxed text-dark-text3">
                  Rows are read from the connected tab on load and every 30 seconds. Payment, fulfillment,
                  shipment and stage write straight back to the same cell, so the sheet and this board stay
                  in step in both directions.
                </p>
                <div className="mb-4">
                  <div className="mb-2 text-[10px] uppercase tracking-wider text-dark-text3">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Pre-Order Command Center", "Workflow Pipelines", "Bi-directional Cell Updates", "ShipStation Feed Sync"].map((item) => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                <div className="space-y-2 border-t border-dark-border/40 pt-3 text-[10px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Sheet tab:</span>
                    <span className="truncate text-right font-semibold text-dark-text2">{data?.sheet_tab || "Pre-Order Data"}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Direct link:</span>
                    <a
                      href={data?.sheet_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex shrink-0 items-center gap-1 font-semibold text-emerald-600 underline hover:text-emerald-500 dark:text-emerald-400 dark:hover:text-emerald-300"
                    >
                      Open Sheet <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <span className="shrink-0 text-dark-text3">Config keys:</span>
                    <span className="text-right font-mono text-[9px] leading-relaxed text-dark-text2">
                      PREORDER_DASHBOARD_SHEET_ID<br />
                      PREORDER_DASHBOARD_SHEET_GID<br />
                      PREORDER_DASHBOARD_SHEET_TAB
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Total line items:</span>
                    <span className="text-right font-semibold tabular-nums text-dark-text2">{summary.total_line_items}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Open line items:</span>
                    <span className="text-right font-semibold tabular-nums text-dark-text2">{summary.open_line_items}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Last synced:</span>
                    <span className="text-right font-semibold text-dark-text2">{formatTimestamp(data?.source_synced_at || "")}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Write access:</span>
                    <span className={`text-right font-semibold ${canEdit ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
                      {canEdit ? "Enabled for your account" : "Read-only for your account"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Deduplication & cache */}
              <div className="rounded-md border border-dark-border bg-white p-4 shadow-sm transition-all duration-300 hover:border-indigo-500/30 dark:bg-dark-bg2">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-indigo-500/10">
                      <Database className="h-[15px] w-[15px] text-indigo-600 dark:text-indigo-400" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="truncate text-xs font-bold text-dark-text">Deduplication &amp; Cache</h4>
                      <p className="truncate text-[9px] text-dark-text3">ShipStation vs legacy tracker</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 rounded-full border border-indigo-500/20 bg-indigo-500/10 px-2 py-0.5 text-[9px] font-bold text-indigo-600 dark:text-indigo-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500 dark:bg-indigo-400" />
                    Active
                  </div>
                </div>
                <p className="mb-4 text-[10px] leading-relaxed text-dark-text3">
                  The tab carries the same order twice while an order is live in ShipStation and still listed
                  in the legacy tracker. The live ShipStation record wins and the matching legacy row is
                  dropped; genuinely separate line items are always kept.
                </p>
                <div className="mb-4">
                  <div className="mb-2 text-[10px] uppercase tracking-wider text-dark-text3">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Order grouping", "Line item counts", "Stage totals"].map((item) => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                <div className="space-y-2 border-t border-dark-border/40 pt-3 text-[10px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Match key:</span>
                    <span className="text-right font-mono text-[9px] text-dark-text2">order # · customer</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Browser poll:</span>
                    <span className="text-right font-semibold tabular-nums text-dark-text2">every 30s</span>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <span className="shrink-0 text-dark-text3">Cache:</span>
                    <span className="text-right text-dark-text2">Reads bypass cache (<span className="font-mono text-[9px]">no-store</span>); a cell write drops the cached read so the next poll returns the new value.</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-dark-text3">Rows after dedupe:</span>
                    <span className="text-right font-semibold tabular-nums text-dark-text2">{items.length}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {selectedGroup && (
        <OrderModal
          key={selectedGroup.key}
          selectedTab={modalTab} onTabChange={setModalTab}
          position={selectedIndex >= 0 ? selectedIndex + 1 : 0} total={navigationGroups.length}
          onPrevious={selectedIndex > 0 ? () => setSelectedKey(navigationGroups[selectedIndex - 1].key) : undefined}
          onNext={selectedIndex >= 0 && selectedIndex < navigationGroups.length - 1 ? () => setSelectedKey(navigationGroups[selectedIndex + 1].key) : undefined}
          group={selectedGroup}
          sheetUrl={data?.sheet_url}
          optionsByKey={optionsByKey}
          canEdit={canEdit}
          onUpdateOrder={applyOrderUpdate}
          onUpdateLine={applyCellUpdate}
          onClose={() => setSelectedKey(null)}
        />
      )}
    </div>
    </PC.Provider>
  );
}
