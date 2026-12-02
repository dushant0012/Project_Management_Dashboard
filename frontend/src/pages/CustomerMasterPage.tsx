import { PopupHeader } from "../components/ui/PopupHeader";
import { PanelTitle } from "../components/products/PanelTitle";
import { ProductTabIcon } from "../components/products/ProductPopupHeader";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";
import { ColumnTrash, DeletedColumns } from "../components/ColumnTrash";
import { ProductTableView as ColorableTable } from "../components/table/ProductTableView";
import { FilterDropdown, FiltersColumnsDropdown, RefreshButton, TableControlsWorkspace } from "../components/custom-pages/Filters";
import { OrdersToolbar as InventoryToolbar, OrdersPageTitle as InventoryPageTitle } from "../components/orders/OrdersToolbar";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { OverflowPills } from "../components/ui/OverflowPills";
import { SkCardGrid, SkBlock } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { customerHistoryKey } from "../components/customer-master/customerHistory";
import {
  FACT, createExtraDetailsFilter, customerRowIds, directoryForCustomer, cityStateProfile, displayCity, displayState, displayZip, displayCountry, extraDetailsAfterEdit,
  linkEntryChanges, recipientFactsForCustomer, customerAssigneeNames,
} from "../components/customer-master/customerDirectory";
import {
  groupOverviewCustomers, nextCustomerSort, normalizeCustomerSort, sortCustomers,
  type CustomerSort, type CustomerSortKey, type SortDir,
} from "../components/customer-master/customerSorting";
import { Fragment, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";
import { createPortal } from "react-dom";
import { CustomerImageOverlays, type ImagePeek, type CustomerImage } from "../components/customer-master/CustomerImageOverlays";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { loadUserColumns, saveUserColumns, toggleColumnVisibility } from "../lib/columnPrefs";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { ColumnOrderedTr } from "./products/controls";
import { AddComponentModal } from "../components/panel/AddComponentModal";
import SectionToolGap from "../components/panel/SectionToolGap";
import { WLIST_FIELD_BY_ID } from "../components/customer-master/registry";
import { useSharedLabels, type UseSharedLabelsReturn } from "../components/customer-master/useSharedLabels";
import { useIsAdmin } from "../hooks/useIsAdmin";
import { SkeuoSelect } from "../components/customer-master/SkeuoSelect";

import { LinkContactBody } from "../components/customer-master/bodies/LinksBodies";
import { CustomerRecordSections, type CustomerRecordSection } from "../components/customer-master/CustomerRecordSections";
import { BLOCKS, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog } from "../components/task_management/popup/blocks";
import { useStyleStock } from "../components/customer-master/useStyleStock";
import { ReachOutFilter, parseReachOutRange } from "../components/customer-master/ReachOutFilter";
import { DATE_PRESETS, daysAgoISO, todayISO } from "../lib/dateRange";
import { formatDateShort } from "../lib/dates";
import { viewerDay, viewerDaysOf } from "../lib/reachOutTime";
import type { CustomerDirectoryDetails } from "../components/customer-master/types";
import NewCustomerLeadDialog from "../components/customer-master/NewCustomerLeadDialog";
import { customerMasterAccess } from "../components/customer-master/customerMasterAccess";
import "../components/customer-master/newCustomerLeads.css";
import "../components/customer-master/overview.css";
import { ReachOutsBody, REACH_OUT_CHANNEL_LABELS, type ReachOutLogSummary } from "../components/customer-master/bodies/ReachOutsBodies";
import { DraftOrderModal, type DraftModalState } from "../components/customer-master/DraftOrderModal";
import type { CustomerOrderDetailsResponse } from "../lib/api";
import { DatedNoteEditor } from "../components/customer-master/DatedNoteEditor";
import ToolDropArea from "../components/panel/ToolDropArea";
import { useDragAutoScroll } from "../components/panel/useDragAutoScroll";
import {
  BOARD_LAYOUT_PRESETS, computeBoardLayout, type BoardLayoutMode,
} from "../components/panel/boardLayout";
import { REGISTRY_BY_ID } from "../components/panel/registry";
import { WidgetBoundary } from "../components/panel/WidgetBoundary";
import { RefreshCw, Search, Users, Shield, Eye, Edit2, ChevronDown, X, FileText, ExternalLink, ClipboardList, ArrowDown, ArrowUp, ArrowUpDown, Mail, Phone, Building2, MapPin, Info, Database, StickyNote, UserRound, TrendingUp, Package, Calendar, Activity, ChevronRight, AlertTriangle, Check, ChevronLeft, Pencil, Plus, RotateCcw, LayoutGrid, Layers, Trash2, Send, BarChart3, Globe, IdCard, Store } from "lucide-react";
import WorkOrderKanban from "../components/workorders/WorkOrderKanban";
import WorkOrderDetail from "../components/workorders/WorkOrderDetail";
import WorkOrderPanel from "../components/workorders/WorkOrderPanel";
import type { WorkOrderOut } from "../types/workOrders";
import { WHOLESALE_OOS_COLUMNS } from "./wholesaleOosColumns";


import PanelHost from "../components/panel/PanelHost";
import WhiteboardCustomerPicker from "../components/customer-master/WhiteboardCustomerPicker";
import { usePanelLayout } from "../components/panel/usePanelLayout";
import type { WidgetDef, WidgetInstance, WidgetSettings } from "../components/panel/types";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { usePushedFields } from "../components/designer/details/pushedFields";
import WListPushSurface from "../components/customer-master/WListPushSurface";
import WListPushFilter from "../components/customer-master/WListPushFilter";
import { useToolTabs } from "../components/panel/useToolTabs";
import type { WListFieldCtx } from "../components/customer-master/types";
import type { VisibilityUserRules } from "../types";
import { permissionSnapshot } from "../lib/pageAccess";
import { isWidgetDrag, useAttachedWidgets } from "../components/panel/AttachedWidgets";
import { RESIZE_HANDLES, useResizableDialog } from "../components/customer-master/useResizableDialog";
import { AddColumnHeader, DeletableColumnHeader } from "../components/InlineSheetColumnControls";
import {
  PRODUCT_TABLE_HEADER_CELL,
  PRODUCT_TABLE_HEADER_PILL,
  ProductTablePagination,
} from "../components/ProductTableChrome";
import { ComposedChart, Area, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { useLocation } from "react-router-dom";

type CustomerDetailTab = "overview" | CustomerRecordSection;
const CUSTOMER_DETAIL_TABS: BlockCatalog<CustomerDetailTab> = {
  blocks: { overview: BLOCKS.overview, steps: BLOCKS.steps, files: BLOCKS.files, tags: BLOCKS.tags },
  standard: ["overview", "steps", "files", "tags"],
  storageKey: "tdo.customerMaster.detailTabs.v1",
  noun: "customer",
};

interface Props {
  leadsOnly?: boolean;
  auth: {
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    canSubEditDetails: (s: string) => boolean;
    canSubEditNotes: (s: string) => boolean;
    canSubViewWListWholesaleOos?: (s: string) => boolean;
    user?: { role: string } | null;
    sections?: SectionAccess | null;
  };
}

/** The signed-in member's display name, for the Reach Outs "Your Name" field.
 *  `auth` here is a permissions bag with no identity on it, and `tdo_user` is
 *  how the rest of the app (Layout, the work-order panels) reads the signed-in
 *  user — so this follows that rather than inventing a second source. */
function signedInName(): string {
  try {
    const raw = localStorage.getItem("tdo_user");
    if (!raw) return "";
    const u = JSON.parse(raw) as { name?: unknown; email?: unknown };
    return String(u?.name || u?.email || "");
  } catch {
    return "";
  }
}

/** The analytics range control. 60 and 90 day windows join 30 as DAILY
 *  periods — same bucketing, only a longer look-back — so every place that
 *  used to branch on `=== "30d"` now asks this instead of listing three
 *  literals and eventually missing one. */
type GraphPeriod = "30d" | "60d" | "90d" | "6m" | "1y" | "5y" | "all";
/* 6 months is 182 days, kept in the SAME daily-bucket family as 30/60/90 so
   it needs no new branch anywhere — every place that asks this map for a day
   count handles it automatically. */
const GRAPH_PERIOD_DAYS: Partial<Record<GraphPeriod, number>> = { "30d": 30, "60d": 60, "90d": 90, "6m": 182 };
/* Buckets by MONTH rather than by day. 182 daily columns is an unreadable
   picket fence; six monthly bars is the shape of the question being asked. */
const isMonthlyGraphPeriod = (p: GraphPeriod) => p === "1y" || p === "6m";
const isDailyGraphPeriod = (p: GraphPeriod) => p in GRAPH_PERIOD_DAYS;
const GRAPH_PERIODS: { key: GraphPeriod; label: string }[] = [
  { key: "30d", label: "30 Days" },
  { key: "60d", label: "60 Days" },
  { key: "90d", label: "90 Days" },
  { key: "6m", label: "6 Months" },
  { key: "1y", label: "1 Year" },
  { key: "5y", label: "5 Year" },
  { key: "all", label: "All Time" },
];

/** "Sep 9, 2026" from a `YYYY-MM-DD` day. Split by hand rather than through
 *  `new Date()`, which would read a bare date as UTC midnight and show the
 *  previous day to anyone west of Greenwich. */
/** A line with no product behind it — a draft order, an invoice payment, a
 *  deposit. Shopify gives these no sku, no product id and no image, which is
 *  exactly why such a row shows a bare "D735" and no picture. Labelling them
 *  stops a $3,213 wholesale total being read as the price of one dress. */
/** "Draft Order D735" -> "D735"; "Payment For D480" -> "D480"; else "". The
 *  reference is the one thing that ties the row back to something findable in
 *  Shopify, so it is what the plate shows. */
/** The one pattern that identifies a Shopify draft. Kept as a named constant
 *  because the SAME expression decides whether a row is a draft at all, and
 *  the two must never drift apart. Mirrors `DRAFT_REF_RE` on the server. */
const DRAFT_REF_RE = /\b(D\d{2,})\b/i;

/** "Draft Order D735" -> "D735". Only a real `D####` reference — an invoice
 *  number is shown but is NOT a draft, because there is no draft in Shopify to
 *  open for it. */
function draftRefStrict(title: string | undefined): string {
  const m = DRAFT_REF_RE.exec(String(title || ""));
  return m ? m[1].toUpperCase() : "";
}

function draftRef(title: string | undefined): string {
  const m = DRAFT_REF_RE.exec(String(title || ""));
  if (m) return m[1].toUpperCase();
  const inv = /\bInvoice\s*#?(\d{3,})\b/i.exec(String(title || ""));
  return inv ? `INV ${inv[1]}` : "";
}

/** A money figure as plain sheet text: "$79" for dollars, "HUF 93,100" for
 *  any other currency — the code is kept so a foreign amount can never be
 *  read as dollars. */
function plainMoney(amount: number, currency: string): string {
  const figure = Number(amount || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return String(currency || "USD").toUpperCase() === "USD" ? `$${figure}` : `${currency.toUpperCase()} ${figure}`;
}

/** What the buyer actually paid, in their own currency — the quiet second
 *  line under a dollar figure, as Shopify prints "$430.38" over
 *  "HUF 132,425". Renders nothing for USD, so callers need no branch. */
function PaidIn({ amount, hi, currency, className = "" }: { amount: number; hi?: number; currency: string; className?: string }) {
  if (!currency || currency.toUpperCase() === "USD" || !(amount > 0)) return null;
  const num = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return (
    <span className={`text-[9.5px] font-semibold tabular-nums text-violet-700 dark:text-violet-300 ${className}`}>
      {currency.toUpperCase()} {hi !== undefined && hi !== amount ? `${num(amount)} – ${num(hi)}` : num(amount)}
    </span>
  );
}

/** Is this line a payment against a wholesale DRAFT, rather than a garment?
 *
 *  Two conditions, and both are needed: no product behind the line, AND a
 *  `D####` reference in its title.
 *
 *  The missing-product test used to stand alone, and it is badly wrong on its
 *  own. Measured across the whole customer base: 1,761 orders carry no sku or
 *  product_id on any line, but only 27 of them are draft payments. Whole
 *  customers store real dresses with empty SKUs (an older sync shape) — Rifi
 *  Sachdev's 22 orders are all like that — so the old test labelled her entire
 *  history "Draft" while exactly one order actually was one. The REFERENCE is
 *  what makes a line a draft payment; the missing product is only a symptom.
 *
 *  Mirrors `order_draft_ref()` in `customer_master_service.py`, which is the
 *  same rule on the server. Keep the two in step. */
function isDraftLine(line: any): boolean {
  if (line?.product_id || String(line?.sku || "").trim()) return false;
  return Boolean(draftRefStrict(line?.title));
}

function splitOrderDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day || "");
  if (!m) return day || "-";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/* Segmented-control states. A solid indigo block for the selected item was the
   heaviest thing on the chart and pulled the eye away from the data it is meant
   to be labelling. This is a tinted, lit chip instead — legible as "on" from a
   glance, quiet enough to sit beside a plot. */
const SEG_ON =
  "bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-300/70 " +
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_1px_2px_rgba(15,23,42,0.06)] " +
  "dark:bg-indigo-500/20 dark:text-indigo-200 dark:ring-indigo-400/30 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]";
const SEG_OFF = "text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text";

type CustomerColumnKey =
  | "store"
  | "customer"
  | "communicationPreference"
  | "spend"
  | "frequency"
  | "lastOrder"
  | "revenueGenerated"
  | "registerDate"
  | "lastReachOut"
  ;
type CustomerCustomColumn = { id: number; name: string; position: number; created_at?: string };
type CustomerAccessRule = { can_view: boolean; can_edit: boolean };

type NewCustomerLead = {
  sheet_row: number;
  phone_number?: string;
  date?: string;
  contacted?: string;
  language?: string;
  note?: string;
  name?: string;
  email?: string;
  raw: Record<string, string>;
};

type NewCustomerLeadsPayload = {
  total: number;
  headers: string[];
  rows: NewCustomerLead[];
  sheet_title?: string;
  source_url: string;
};
const SECTION_TONE: Record<string, string> = {
  /* Every field sub-header in Customer Details / Extra Customer Details: the
     same light blue as the PDP Process column headers, so the grid reads as
     one set of labels rather than a rainbow. Section titles keep their tones. */
  subheader: "border-indigo-400/20 bg-indigo-500/10 text-indigo-800 dark:text-indigo-100/85",
  indigo: "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  sky: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  violet: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  emerald: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  amber: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  rose: "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  cyan: "border-cyan-500/25 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
  orange: "border-orange-500/25 bg-orange-500/10 text-orange-700 dark:text-orange-300",
};
const LEAD_CELL_TONES: Record<string, string> = {
  blue: "gold",
  teal: "green",
  green: "terracotta",
  gold: "blue",
  terracotta: "teal",
};

/** One customer-detail field, as described once and rendered everywhere: the
 *  Customer Info grid, each single-field card in the registry, and the pushed
 *  Customer Details card. */
type CustomerDetailField = {
  id: string;
  icon: React.ReactNode;
  label: string;
  /** Absent on a derived field (City, State), which is why those are read-only:
   *  there is no column to write them to. */
  key?: keyof CustomerDetailsDraft;
  value: string | null | undefined;
  tone: string;
  multiline?: boolean;
  /** Tile width on the details grid: "sm" for one-word values (City, State,
   *  Country), "lg" for the address, which is a sentence. Default is "md". */
  size?: "sm" | "md" | "lg";
  readOnly?: boolean;
  mono?: boolean;
  hint?: string | null;
  note?: string | null;
  placeholder?: string;
  inputType?: "text" | "date";
  /** What the INPUT holds when it differs from what a reader sees — the ISO
   *  date behind a formatted "07 Apr 2023". */
  editValue?: string;
  /* ── Where an EDIT to this tile is written ────────────────────────────
     `key` above writes to a `customer_master` column. The two below write
     into the `customer_links` blob instead, and they are what let the Extra
     Customer Details boxes be edited by exactly the same tile, in exactly the
     same edit mode, as the fields above them.

       `linkKey`  — one of the Link section's own fields. The SAME storage the
                    Link section writes, so a value typed in either place is
                    one value, not two copies that drift.
       `extraKey` — a correction to a Faire sheet column, stored under
                    `extra_details` and keyed by the sheet's own column name.
                    Absent means "no correction": the sheet's value shows, and
                    a re-sync is still free to improve it. */
  linkKey?: keyof CustomerLinksDraft;
  extraKey?: string;
  /** Rendered as a link rather than text when the value is a URL. */
  isUrl?: boolean;
  /* ── The "New Found" tag ───────────────────────────────────────────────
     Set ONLY by `customerExtraFieldDefs`, which is the one place that can
     honestly claim it: every field it returns has already been through
     `freshParts`/`isKnown`, so it is by construction a fact the customer
     record did NOT already hold.

     A flag on the field rather than a rule inside the tile, because the tile
     is shared — the same `renderCustomerDetailTile` draws Company and Email
     at the top of Customer Details and the pushed single-field cards in the
     registry. A "this is new" rule written inside it would tag those too, and
     a Company box that has been on the record for three years is not a find. */
  found?: boolean;
  /** Hover text on the value itself — used to show what an automatic rename
   *  replaced, so nobody has to open the sheet to find the old name. */
  valueTitle?: string;
};

/* ── Rename controls ───────────────────────────────────────────
 * MODULE LEVEL ON PURPOSE, not nested inside the page component.
 *
 * A component declared inside another component is a NEW component type on
 * every render, so React unmounts and remounts it rather than updating it.
 * These hold a text input: remounted per keystroke, the input loses focus after
 * the first character and renaming becomes impossible. Declared out here they
 * are stable, and the page passes what they need as props.
 */
function RenameBox({
  id, fallback, labels, tone, icon, size,
}: {
  id: string;
  fallback: string;
  labels: UseSharedLabelsReturn;
  tone: string;
  icon?: React.ReactNode;
  size: "field" | "section";
}) {
  const current = labels.get(id, fallback);
  const [draft, setDraft] = useState(current);
  /* Re-sync when the stored name changes underneath — another person renaming
     it, or the first server response landing after the local copy painted. */
  useEffect(() => { setDraft(current); }, [current]);

  const commit = (value: string) => labels.set(id, value === fallback ? "" : value);
  const skin = SECTION_TONE[tone] ?? SECTION_TONE.indigo;

  return (
    <span className={`inline-flex items-center gap-1 rounded-md border ${skin} ${size === "section" ? "px-2 py-1" : "px-1.5 py-[2px]"
      }`}>
      {icon}
      <input
        value={draft}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={event => {
          if (event.key === "Enter") { commit(draft); (event.target as HTMLInputElement).blur(); }
          /* Escape abandons the edit rather than saving half a word. */
          if (event.key === "Escape") { setDraft(current); (event.target as HTMLInputElement).blur(); }
        }}
        aria-label={`Rename ${fallback}`}
        title={`Rename "${fallback}" for everyone`}
        placeholder={fallback}
        /* Sized to its content so a short name does not sit in a wide empty
           box, and capped so a long one cannot push the grid sideways. */
        size={Math.max(6, Math.min(28, draft.length || fallback.length))}
        className={`min-w-0 max-w-[210px] cursor-text bg-transparent font-bold uppercase tracking-wider outline-none placeholder:opacity-60 ${size === "section" ? "text-[10px]" : "text-[9px]"
          }`}
      />
      {labels.isRenamed(id) && (
        <button
          type="button"
          onClick={() => { labels.set(id, ""); setDraft(fallback); }}
          title={`Reset to "${fallback}"`}
          aria-label={`Reset ${fallback} to its default name`}
          className="grid h-3.5 w-3.5 shrink-0 cursor-pointer place-items-center rounded transition-colors duration-150 hover:bg-black/10 dark:hover:bg-white/10"
        >
          <RotateCcw size={9} />
        </button>
      )}
    </span>
  );
}

type CustomerDetailsDraft = {
  customer_company: string;
  customer_email: string;
  customer_phone: string;
  customer_country: string;
  customer_address: string;
  /** Hand-typed "Customer Since". Empty means "no override" — the synced
   *  Shopify registration time shows instead. Never seeded from the synced value, or
   *  opening and saving the form would freeze today's sync result in place as
   *  though someone had chosen it. */
  customer_since_override: string;
};

type CustomerLinksDraft = {
  second_email: string;
  second_phone: string;
  instagram_link: string;
  website_link: string;
  facebook_link: string;
  tiktok_link: string;
  other_link: string;
  other_address: string;
  notes: string;
};

const EMPTY_CUSTOMER_LINKS: CustomerLinksDraft = {
  second_email: "",
  second_phone: "",
  instagram_link: "",
  website_link: "",
  facebook_link: "",
  tiktok_link: "",
  other_link: "",
  other_address: "",
  notes: "",
};

function parseCustomerLinks(value: any): CustomerLinksDraft {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value || "{}") : value;
    const links = { ...EMPTY_CUSTOMER_LINKS };
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return links;
    for (const key of Object.keys(links) as (keyof CustomerLinksDraft)[]) {
      links[key] = typeof parsed[key] === "string" ? parsed[key] : "";
    }
    return links;
  } catch {
    return { ...EMPTY_CUSTOMER_LINKS };
  }
}

/* One free-form fact — a website, a buyer's direct line, a second Instagram. */
export type CustomerCustomField = { label: string; value: string };

/** The hand-made corrections stored beside the link fields. Unreadable JSON
 *  degrades to "no corrections" rather than throwing: a malformed blob must
 *  cost the reader a correction, never the whole popup. */
function parseExtraDetails(raw: any): Record<string, string> {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {};
    const map = parsed?.extra_details;
    if (!map || typeof map !== "object" || Array.isArray(map)) return {};
    return Object.fromEntries(
      Object.entries(map)
        .filter(([key, value]) => String(key).trim() && String(value ?? "").trim())
        .map(([key, value]) => [String(key), String(value)]),
    );
  } catch {
    return {};
  }
}

function parseCustomFields(raw: any): CustomerCustomField[] {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {};
    const list = parsed?.custom_fields;
    if (!Array.isArray(list)) return [];
    return list
      .filter((entry: any) => entry && String(entry.label || "").trim())
      .map((entry: any) => ({ label: String(entry.label).trim(), value: String(entry.value ?? "") }));
  } catch {
    return [];
  }
}

function serializeCustomerLinks(
  value: CustomerLinksDraft,
  customFields: CustomerCustomField[] = [],
  extraDetails: Record<string, string> = {},
): string {
  return JSON.stringify({
    second_email: value.second_email.trim(),
    second_phone: value.second_phone.trim(),
    instagram_link: value.instagram_link.trim(),
    website_link: value.website_link.trim(),
    facebook_link: value.facebook_link.trim(),
    tiktok_link: value.tiktok_link.trim(),
    other_link: value.other_link.trim(),
    other_address: value.other_address.trim(),
    notes: value.notes.trim(),
    /* Carried through the local cache patch as well as the API call — the
       server merges them, but without this the row in memory would lose them
       until the next refetch. */
    custom_fields: customFields,
    extra_details: extraDetails,
  });
}

/* `tone` is the SAME semantic tone the column's header plate uses in the sheet
   (`headPill`), which is the point: a row in the Columns menu is drawn as the
   very pill you are looking for in the table, so finding "the green one" works
   in both directions. A menu of nine identical grey checkboxes made you read
   every label to find the column you meant. */
const CUSTOMER_COLUMNS: { key: CustomerColumnKey; label: string; tone: HeadTone }[] = [
  { key: "store", label: "Store", tone: "identity" },
  { key: "customer", label: "Customer", tone: "identity" },
  { key: "communicationPreference", label: "Comm Prefrences", tone: "comms" },
  { key: "spend", label: "Spend (365d)", tone: "money" },
  { key: "frequency", label: "Frequency", tone: "orders" },
  { key: "lastOrder", label: "Last Order", tone: "time" },
  { key: "revenueGenerated", label: "Revenue", tone: "money" },
  { key: "registerDate", label: "Register Date", tone: "time" },
  /* Sits next to Register Date on purpose: one says when this customer arrived,
     the other when we last spoke to them, and the gap between the two is the
     whole question the W List exists to answer. */
  { key: "lastReachOut", label: "Reach Out", tone: "comms" },
];
const DEFAULT_CUSTOMER_COLUMNS = CUSTOMER_COLUMNS.reduce((acc, col) => {
  acc[col.key] = true;
  return acc;
}, {} as Record<CustomerColumnKey, boolean>);

/* ONE vocabulary for one database column. The sheet's "Comm Prefrences"
   dropdown and the Reach Outs tab both write `communication_preference`, so
   they must offer the same words — otherwise the sheet writes "Mail", the tab
   writes "Email", and the same customer ends up with two entries meaning the
   same thing. Sourced from where the channels are actually defined rather than
   re-typed here, so adding a channel updates both screens at once.

   Anything already stored that is NOT in this list still renders on both sides
   as a custom entry and stays removable — a preference you cannot see is one
   you cannot turn off. */
const COMMUNICATION_PRESETS = REACH_OUT_CHANNEL_LABELS;

const US_STATE_CODES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO",
  connecticut: "CT", delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY",
  louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH",
  "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND",
  ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
  "puerto rico": "PR", guam: "GU", "u.s. virgin islands": "VI", "american samoa": "AS",
  "northern mariana islands": "MP",
};

/** ALL-CAPS text as Title Case ("1088 N MARINE DRIVE" -> "1088 N Marine Drive");
 *  anything already mixed-case is left exactly as typed. */
function tidyCase(text: string): string {
  if (text !== text.toUpperCase()) return text;
  return text.toLowerCase().replace(/\b([a-z])([a-z]*)/g, (_m, a: string, b: string) => a.toUpperCase() + b);
}

const US_COUNTRY_NAMES = new Set(["united states", "united states of america", "usa", "us"]);

/** The stored address the way the director asked for it (Loom, 11 Sep):
 *
 *      1007 Santee St, Ste 117
 *      Los Angeles, CA 90015
 *
 *  Street on the first line; city, two-letter state and ZIP on the second.
 *  "United States" is left out; any OTHER country gets a third line, because
 *  seeing it is how a foreign address is recognised at a glance.
 *
 *  The sync stores `street, suite, city, state, zip, country` joined by commas,
 *  so parts are read from the END. Repeated parts ("Santiago, Santiago") are
 *  collapsed; a shape that fits no pattern is shown as typed, never guessed. */
function formatAddress(raw: string | null | undefined): string | null {
  const parts = String(raw || "").split(",").map(p => p.trim().replace(/\s+/g, " ")).filter(Boolean)
    .filter((p, i, all) => i === 0 || p.toLowerCase() !== all[i - 1].toLowerCase());
  // A lone country ("United States") is not an address.
  if (parts.length === 0 || (parts.length === 1 && !/\d/.test(parts[0]))) return null;
  const rest = [...parts];
  const country = rest.length > 3 && !/\d/.test(rest[rest.length - 1]) ? rest.pop()! : "";
  const countryLine = country && !US_COUNTRY_NAMES.has(country.toLowerCase()) ? `\n${tidyCase(country)}` : "";
  const zip = rest.length > 2 && /\d/.test(rest[rest.length - 1]) ? rest.pop()! : "";
  if (rest.length < 2) return tidyCase(parts.join(", "));
  if (rest.length === 2) {
    const [street, city] = rest;
    return `${tidyCase(street)}\n${[tidyCase(city), zip].filter(Boolean).join(" ")}${countryLine}`;
  }
  const stateRaw = rest.pop()!;
  const city = rest.pop()!;
  const street = rest.map(tidyCase).join(", ");
  const state = US_STATE_CODES[stateRaw.toLowerCase()] || tidyCase(stateRaw);
  return `${street}\n${tidyCase(city)}, ${[state, zip].filter(Boolean).join(" ")}${countryLine}`;
}

function formatUsPhone(value: string | null | undefined): string | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 11 && digits.startsWith("1")) {
    return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  return raw;
}

const ANOMALY_COLORS: Record<string, string> = {
  "High Return Rate": "text-amber-400",
  "Velocity Anomaly": "text-orange-400",
  "Chargeback/Dispute": "text-red-400",
};

function anomalyColor(flag: string | null): string {
  if (!flag) return "text-dark-text3";
  if (flag.includes("High Return")) return "text-amber-400";
  if (flag.includes("Velocity")) return "text-orange-400";
  if (flag.includes("Chargeback")) return "text-red-400";
  return "text-rose-400";
}

function getRiskRank(risk: string | null | undefined): number {
  if (!risk) return 0;
  const r = risk.toLowerCase();
  if (r.includes("chargeback") || r.includes("dispute")) return 3;
  if (r.includes("high return")) return 2;
  if (r.includes("velocity")) return 1;
  return 0.5;
}
/* ── The parsed top-orders cache ───────────────────────────────────────────
   `shopify_top_orders` arrives as a JSON STRING on every customer row, and
   `topOrders()` parsed it fresh on every call — which meant a `JSON.parse` of
   an order blob (orders, their products, titles, skus, image urls) per row on
   EVERY render of the sheet. Forty rows in the window, more than one call per
   row, and a full re-render each time the window grows by another forty: that
   is hundreds of parses of identical text, all on the main thread, landing in
   the exact frames the reader is scrolling through.

   A WeakMap keyed on the row OBJECT is the right cache here. It needs no key
   scheme and no invalidation: list refreshes build new row objects
   whenever its inputs change, so a changed row is simply a different key and a
   discarded row is collected with its entry. Nothing to go stale. */
const TOP_ORDERS_CACHE = new WeakMap<object, any[]>();

/* Order Details, cached for the life of the tab session and keyed by customer.
   Module-level so it survives this page unmounting — a user who opens a
   customer, navigates away and comes back should not pay for the request
   twice. A pending Promise is stored under the same key so a prefetch and a
   fast tab click share one request instead of racing; it is replaced by the
   resolved value, and deleted on failure so an error is retried rather than
   cached. Not a WeakMap: the key is a customer NAME, and a string key would
   never be collected anyway. */
/* The access roster, shared across every customer popup. It is the same list of
   users whatever customer is open, so fetching it per popup was one full
   preferences fetch per click. A promise is stored while in flight so two
   popups opened in the same tick share one request. */
let ACCESS_USERS_CACHE: VisibilityUserRules[] | Promise<unknown> | null = null;

const ORDER_DETAILS_CACHE = new Map<string, CustomerOrderDetailsResponse | Promise<CustomerOrderDetailsResponse>>();
const ORDER_DETAILS_EXPIRES = new Map<string, number>();
function cachedOrderDetails(key: string) {
  const cached = ORDER_DETAILS_CACHE.get(key);
  if (cached instanceof Promise) return cached;
  if ((ORDER_DETAILS_EXPIRES.get(key) || 0) > Date.now()) return cached;
  ORDER_DETAILS_CACHE.delete(key);
  ORDER_DETAILS_EXPIRES.delete(key);
  return undefined;
}

/* ── Currency normalisation at READ time ──────────────────────────────────
 * The sync now stores the real USD figure Shopify settled (from the order's
 * transactions). But rows written BEFORE that fix still hold the foreign amount
 * — Kyra's order sits in the database as 132425 / HUF — and a customer cannot
 * be asked to wait for a re-sync to stop seeing "$132,425" and a bar sized for
 * it. So anything still missing its USD side is converted here, on read.
 *
 * These are indicative rates, not a live feed, and every figure derived from
 * them is marked `usd_is_approx` so the UI can show "≈" and the exact charged
 * amount beside it. An approximate $430 is right; $132,425 is not, and a bar
 * three hundred times too tall is the most misleading thing on the page.
 *
 * The moment a re-sync supplies Shopify's own USD, this does nothing at all.
 */
const APPROX_USD_PER: Record<string, number> = {
  HUF: 307.69, JPY: 157.0, CRC: 512.0, CZK: 23.5, PHP: 58.5, INR: 86.0,
  ISK: 138.0, KRW: 1370.0, CLP: 960.0, COP: 4300.0, BAM: 1.80, RON: 4.58,
  PLN: 3.95, DKK: 6.85, SEK: 10.6, NOK: 10.9, ILS: 3.65, SAR: 3.75,
  AED: 3.67, MYR: 4.45, THB: 34.5, ZAR: 18.3, MXN: 18.5, TRY: 34.5,
  EUR: 0.92, GBP: 0.79, CHF: 0.88, CAD: 1.38, AUD: 1.55, NZD: 1.68, SGD: 1.34,
};

/** One order, with `revenue` guaranteed to be USD. */
function normalizeOrderCurrency(order: any): any {
  const currency = String(order?.currency || "USD").toUpperCase();
  const alreadyUsd = currency === "USD" && !order?.needs_fx;
  if (alreadyUsd) return order;

  const paidCurrency = String(order?.paid_currency || currency).toUpperCase();
  const paidAmount = Number(order?.paid_amount ?? order?.revenue ?? 0);
  const rate = APPROX_USD_PER[paidCurrency];
  if (!rate || !paidAmount) return order;

  const usd = Math.round((paidAmount / rate) * 100) / 100;
  return {
    ...order,
    revenue: usd,
    currency: "USD",
    paid_amount: paidAmount,
    paid_currency: paidCurrency,
    needs_fx: false,
    usd_is_approx: true,
    // Line prices are in the same currency, so the same rate applies.
    products: (order?.products || []).map((line: any) => {
      const linePaid = Number(line?.paid_price ?? line?.price ?? 0);
      if (!linePaid) return line;
      return {
        ...line,
        price: Math.round((linePaid / rate) * 100) / 100,
        paid_price: linePaid,
        paid_currency: paidCurrency,
        usd_is_approx: true,
      };
    }),
  };
}

/** What ONE order line cost: `price` in USD, and what the buyer paid in
 *  their own currency beside it.
 *
 *  Every foreign order now stores Shopify's USD (`price`) plus the buyer's
 *  amount (`paid_price`, in the order's `paid_currency`). Only an order still
 *  flagged unconverted (`needsFx`) carries its foreign figure in `price`; that
 *  one has no known USD value, so it reports USD 0 rather than a foreign
 *  number passed off as dollars. */
function lineCharge(line: any, order?: { paidCurrency?: string; needsFx?: boolean }) {
  const currency = String(line?.paid_currency || order?.paidCurrency || "USD").toUpperCase();
  const price = Number(line?.price || 0);
  const paid = Number(line?.paid_price || 0);
  if (currency === "USD") return { price, paid_price: price, paid_currency: "USD" };
  if (order?.needsFx && !paid) return { price: 0, paid_price: price, paid_currency: currency };
  return { price, paid_price: paid, paid_currency: currency };
}

function parseTopOrdersValue(value: any): any[] {
  const raw = Array.isArray(value)
    ? value
    : (() => { try { const p = JSON.parse(value || "[]"); return Array.isArray(p) ? p : []; } catch { return []; } })();
  // ONE place, so the chart, the KPIs and the styles sheet cannot disagree.
  return raw.map(normalizeOrderCurrency);
}
function normalizeCustomerStyleCode(value: string): string {
  let code = String(value || "").trim().toUpperCase();
  if (code.startsWith("DD") && code.length > 2) code = code.slice(2);
  return code;
}

function isCustomerStyleCandidate(value: string): boolean {
  const code = normalizeCustomerStyleCode(value.replace(/^[A-Z]{1,4}-/, ""));
  if (!code || code.length < 3) return false;
  if (/^(?:XS|S|M|L|XL|XXL|XXXL|PLUS|PRE|SALE|CUSTOM|SPECIAL|BLACK|WHITE|NAVY|IVORY|PINK|BLUE|GOLD|ROSE|CHARCOAL)$/i.test(code)) return false;
  return /^(?:[A-Z]{1,6})?\d{3,10}[A-Z]{0,5}$/.test(code) || /^[A-Z]{1,8}\d[A-Z0-9]{2,14}$/.test(code);
}

function extractCustomerStyleFromSkuOrTitle(sku: string | undefined, title: string | undefined): string {
  const sources = [sku, title].map(value => String(value || "").trim()).filter(Boolean);
  for (const source of sources) {
    const normalizedSource = source.replace(/#/g, "-");
    const chunks = normalizedSource.split(/[^A-Za-z0-9]+/).map(pt => pt.trim()).filter(Boolean);
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const normalized = normalizeCustomerStyleCode(chunk.replace(/^(?:IM|IA|NY|S|DD)$/i, ""));
      if (isCustomerStyleCandidate(normalized)) return normalized;
      if (/^(?:IM|IA|NY|S|DD)$/i.test(chunk) && chunks[i + 1]) {
        const next = normalizeCustomerStyleCode(chunks[i + 1]);
        if (isCustomerStyleCandidate(next)) return next;
      }
    }
    const compactMatches = normalizedSource.match(/[A-Z]{1,8}\d[A-Z0-9]{2,14}|\d{3,10}[A-Z]{0,5}/gi) || [];
    for (const match of compactMatches) {
      const normalized = normalizeCustomerStyleCode(match);
      if (isCustomerStyleCandidate(normalized)) return normalized;
    }
  }
  return "Unknown Style";
}

function customerOrderStyleHintKey(store: string | undefined, orderName: string | undefined): string {
  return `${String(store || "").trim().toUpperCase()}|${String(orderName || "").trim()}`;
}

function customerProductStyleHintKey(title: string | undefined): string {
  return String(title || "").trim().toLowerCase();
}

function fallbackCustomerStyleLabel(title: string | undefined): string {
  const cleaned = String(title || "").replace(/\s+/g, " ").trim();
  return cleaned || "Unknown Item";
}

function shouldHideIaMissingTopOrders(c: any): boolean {
  if (String(c?.store || "").trim().toUpperCase() !== "IA") return false;
  if (parseTopOrdersValue(c?.shopify_top_orders).length > 0) return false;

  return (
    Number(c?.shopify_revenue_generated || 0) > 0 ||
    Number(c?.total_spend_365d || 0) > 0 ||
    Number(c?.shopify_orders_count || 0) > 0 ||
    Number(c?.frequency || 0) > 0
  );
}
function communicationPreferenceValue(value: string | null | undefined): string {
  return String(value || "").trim();
}

function communicationPreferenceList(value: string | null | undefined): string[] {
  return communicationPreferenceValue(value)
    .split(",")
    .map(item => item.trim())
    .filter(item => item.length > 0 && item.toLowerCase() !== "notes");
}

function parseCommunicationNotes(value: string | null | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function fmt$(n: number | null | undefined): string {
  if (n == null) return "-";
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function timeAgo(d: string | null): string {
  if (!d) return "Never";
  const diff = Date.now() - new Date(d).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/* ── "How many days ago" means CALENDAR days ──────────────────────────────
 * A reach out logged at 23:50 last night is yesterday's, and one logged at
 * 00:10 this morning is today's — 20 minutes apart, and a reader would name
 * them differently. Subtracting timestamps and dividing by 86,400,000 gets
 * both wrong: it calls the first one "0 days" and the second one "0 days" too,
 * and at 09:00 today it calls a 23:50 log yesterday "0" as well.
 *
 * So both sides are collapsed to LOCAL midnight before subtracting. The reader
 * is in their own timezone and "today" is their today, not UTC's. */
function calendarDaysAgo(value: string | null | undefined): number | null {
  const ms = dateMs(value);
  if (!ms) return null;
  const then = new Date(ms);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(new Date()) - midnight(then)) / 86_400_000);
}

/** "Today" / "Yesterday" when that is what the date is, else null. The date
 *  itself is what a reader recognises an OLDER row by; for the two most recent
 *  days the word is both shorter and the thing they actually mean. */
function relativeDayLabel(days: number | null): string | null {
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return null;
}

function dateMs(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/* ── Overview sheet vocabulary ─────────────────────────────────────────────
 * Lifted verbatim from the ShipStation exception grid and the Wholesale OOS
 * queue so the three sheets are ONE design, not three dialects of one. The
 * numbers here (px-2.5 py-1, text-[10px], ring-1 ring-inset, the 0.55/0.06
 * inset highlight pair) are theirs — copying the values rather than
 * approximating them is the whole point of matching a system.
 *
 * Every tone is a light/dark PAIR. The `-50/-200/-700` light triple and the
 * `-500/15 / -500/40 / -400` dark triple are not interchangeable: a pill
 * styled only for dark washes out to unreadable on the light sheet, which is
 * the failure this pairing exists to prevent.
 */
const HEAD_CELL =
  // The header from the Wholesale OOS queue. Sticky lives on the CELL, not the
  // row — Safari ignores it on <tr>.
  //
  // Opaque, and no backdrop-filter. It was `bg-white/85` + `backdrop-blur-md`,
  // which is the same compositor cost as the store chip above but paid by every
  // header cell — ~15 of them, pinned on screen, re-blurring the rows sliding
  // underneath on every single scroll frame. A sticky translucent bar is the
  // worst possible place for a backdrop-filter, because it is the one element
  // guaranteed to be composited for the whole scroll.
  //
  // At 85% the blur was barely legible anyway; a solid bar reads the same and
  // does the job the header actually has, which is to stay readable over
  // whatever scrolls beneath it.
  PRODUCT_TABLE_HEADER_CELL;

const HEAD_PILL =
  "relative inline-flex items-center justify-center whitespace-nowrap rounded-md border px-2.5 py-1 " +
  "text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset transition-colors duration-150 " +
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";

type HeadTone =
  | "identity" | "place" | "comms" | "orders" | "task"
  | "money" | "time" | "risk" | "notes" | "neutral" | "active";

const HEAD_TONE: Record<HeadTone, string> = {
  identity: "border-violet-200 bg-violet-50/80 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  place: "border-sky-200 bg-sky-50/80 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  comms: "border-teal-200 bg-teal-50/80 text-teal-700 ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10",
  orders: "border-amber-200 bg-amber-50/80 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
  task: "border-cyan-200 bg-cyan-50/80 text-cyan-700 ring-cyan-500/10 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300 dark:ring-cyan-400/10",
  money: "border-emerald-200 bg-emerald-50/80 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  time: "border-slate-300 bg-slate-100/80 text-slate-700 ring-slate-500/10 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  risk: "border-red-200 bg-red-50/80 text-red-700 ring-red-500/10 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400 dark:ring-red-400/10",
  notes: "border-rose-200 bg-rose-50/80 text-rose-700 ring-rose-500/10 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10",
  neutral: "border-slate-200 bg-slate-50/80 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  active: "border-indigo-300 bg-indigo-50/90 text-indigo-700 ring-indigo-500/20 dark:border-indigo-400/50 dark:bg-indigo-500/20 dark:text-indigo-300 dark:ring-indigo-400/20",
};

const headPill = (_tone: HeadTone = "neutral") => PRODUCT_TABLE_HEADER_PILL;

/** The Store cell chip. It deliberately echoes the `identity` header plate above
 *  it — same radius, same inset ring, same lift — so the column reads as one
 *  object from header to last row instead of a coloured header over unrelated tags.
 *  `min-w-[3.25rem]` is the fix for the column's real ugliness: store codes are
 *  2-4 characters, so ragged-width chips made a straight column look crooked.
 *  A floor width squares them up without stretching a longer code.
 *  Explicit light/dark foregrounds — indigo-300 on white fails contrast. */
/** The "+N more" badge beside a store or comm chip — one look for both columns. */
const MORE_BADGE =
  "inline-flex h-5 min-w-[1.75rem] items-center justify-center rounded-full border border-slate-200 bg-white px-1.5 text-[10px] font-bold tabular-nums text-slate-500 shadow-sm transition-colors duration-150 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text3";

const STORE_CHIP =
  // Liquid glass, WITHOUT a backdrop-filter.
  //
  // ── Why the blur had to go: it was the scroll jank ──────────────────────
  // `backdrop-blur`/`backdrop-saturate` is a backdrop-filter, and a
  // backdrop-filter is not painted once — the compositor re-samples and
  // re-blurs the content behind it on EVERY frame the element moves. There is
  // one of these chips per row (several on a merged row), so scrolling the
  // sheet asked the compositor to recompute a live blur dozens of times a
  // frame. That is what made the sheet stutter on the way down, and it is why
  // the row windowing above fixed the first paint but not the scrolling.
  //
  // The look is kept: the gradient body, the border, the inset ring, the
  // specular sheen and the shadows below all stay exactly as they were, and
  // they are what actually read as glass at 10px. What is lost is the row
  // colour bleeding through a 20px-tall chip — which was never visible at this
  // size — and what is gained is a sheet that scrolls at frame rate.
  //
  // `transition-colors`, not `transition-all`: `all` animated the shadows and
  // the transform together on every hover, which is more compositing work per
  // pointer move than the effect is worth in a table this dense.
  "group/chip relative isolate inline-flex min-w-[3.25rem] items-center justify-center " +
  "overflow-hidden rounded-[7px] px-2 py-[3px] font-mono text-[10px] font-bold " +
  "uppercase tracking-[0.06em] leading-none transition-colors duration-200 " +
  // The glass body: a vertical falloff so the pane has a lit top and a settled base.
  "bg-gradient-to-b from-violet-400/25 via-violet-500/[0.12] to-violet-600/[0.08] " +
  "border border-white/25 dark:border-white/10 " +
  "ring-1 ring-inset ring-violet-300/25 " +
  "text-violet-700 dark:text-violet-200 " +
  // Depth: an ambient drop plus an inner rim-light along the bottom edge, which is
  // what sells thickness — a pane of glass is lit at the top and glows at the base.
  "shadow-[0_1px_2px_rgba(15,23,42,0.10),0_4px_10px_-3px_rgba(139,92,246,0.25),inset_0_1px_0_rgba(255,255,255,0.85),inset_0_-1px_0_rgba(255,255,255,0.25)] " +
  "dark:shadow-[0_1px_2px_rgba(0,0,0,0.45),0_4px_12px_-3px_rgba(167,139,250,0.35),inset_0_1px_0_rgba(255,255,255,0.16),inset_0_-1px_0_rgba(255,255,255,0.05)] " +
  // The specular sheen across the top half. A pseudo-element, so it needs no extra
  // DOM node per chip in a table that renders hundreds of them.
  "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-1/2 " +
  "before:rounded-t-[7px] before:bg-gradient-to-b before:from-white/50 before:to-white/0 " +
  "dark:before:from-white/20 before:content-[''] " +
  "hover:-translate-y-px " +
  "hover:shadow-[0_2px_4px_rgba(15,23,42,0.12),0_8px_18px_-4px_rgba(139,92,246,0.35),inset_0_1px_0_rgba(255,255,255,0.9),inset_0_-1px_0_rgba(255,255,255,0.3)]";

function SortHeader({
  label,
  active,
  dir,
  onClick,
  align = "left",
  pill = false,
  tone = "neutral",
}: {
  label: string;
  active: boolean;
  dir?: SortDir;
  onClick: () => void;
  align?: "left" | "right" | "center";
  /** Render as a header plate. Opt-in, not the default: the customer-detail
   *  modal uses this same component and was not part of this restyle. */
  pill?: boolean;
  tone?: Exclude<HeadTone, "active">;
}) {
  /* Both arrows on EVERY header, so all sortable columns look alike; the
     active direction is the solid one and the other fades. A lone ↓ on the
     sorted column read as a different kind of header. */
  const arrowTone = (on: boolean) => (active ? (on ? "opacity-100" : "opacity-55") : "opacity-60");
  const arrowStroke = (on: boolean) => (active && on ? 3.25 : 2);

  return (
    <div className={`flex ${align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start"}`}>
      <button
        type="button"
        onClick={onClick}
        className={
          pill
            ? `${headPill(active ? "active" : tone)} cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500`
            : `inline-flex items-center gap-1 rounded px-1.5 py-1 transition-colors ${active ? "text-indigo-300 bg-indigo-500/10" : "text-dark-text3 hover:text-dark-text2 hover:bg-dark-bg3"
            }`
        }
        title={active && dir === "asc" ? `Clear ${label} sort` : `Sort ${label} ${active ? "ascending" : "descending"}`}
      >
        <span>{label}</span>
        <span className="inline-flex items-center -space-x-[2px]" aria-hidden="true">
          <ArrowUp size={11} strokeWidth={arrowStroke(dir === "asc")} className={`transition-opacity duration-150 ${arrowTone(dir === "asc")}`} />
          <ArrowDown size={11} strokeWidth={arrowStroke(dir === "desc")} className={`transition-opacity duration-150 ${arrowTone(dir === "desc")}`} />
        </span>
      </button>
    </div>
  );
}

function CustomerFilterDropdown(props: React.ComponentProps<typeof SkeuoSelect>) {
  return <FilterDropdown value={props.value} onChange={event => props.onChange(event.target.value)} aria-label={props.ariaLabel} className={`input-field ${props.widthClass || "w-[150px]"} h-9`}>
    {props.options.map(option => <option key={option.value} value={option.value}>{option.label}{option.hint ? ` (${option.hint})` : ""}</option>)}
  </FilterDropdown>;
}

export default function CustomerMasterPage({ auth, leadsOnly = false }: Props) {
  const isAdmin = useIsAdmin();

  const location = useLocation();
  const [requestedTab, setTab] = useState(() => leadsOnly ? "new_customer_leads" : new URLSearchParams(location.search).get("tab") || "dashboard");
  // Resolve parked tabs before any effects run, including restored state.
  const tab = leadsOnly ? "new_customer_leads" : isDashboardTabOn([], "customer_master", requestedTab) ? requestedTab : "dashboard";
  const [connectionSheetSubTab, setConnectionSheetSubTab] = useState<"overview" | "wholesale_oos" | "customer_info">("overview");
  /* The Faire enrichment sheet, described where every other source on this
     dashboard is described. The popup's Customer Info card used to carry a
     hard-coded link to this spreadsheet; the source now lives here instead —
     row count, last read and the sheet itself — so it is documented once, in
     the place readers already look for a source. Null until the Connections or
     Connection Sheet tab asks for it: no other tab has any use for it. */
  const [faireSheetStatus, setFaireSheetStatus] = useState<{
    rows: number; synced_at: string | null; sheet_url: string;
    sheet_tab: string; sheet_gid: string; env_var: string; refresh_hours: number;
    /* One entry per store with a directory workbook. Added 16 Sep 2026 when
       TDO, WDO and KOS joined FAIRE: a single total cannot say whether a
       particular sheet was ever read, and a workbook whose share link has been
       revoked is exactly what this card exists to surface. */
    stores?: {
      store: string; label: string; rows: number; synced_at: string | null;
      sheet_url: string; tabs: { gid: string; url: string }[]; env_var: string;
    }[];
  } | null>(null);
  const [faireStatusError, setFaireStatusError] = useState(false);

  const [faireSyncing, setFaireSyncing] = useState(false);
  /* "Sync Now" on the Connections card. The server re-reads the sheet and
     replaces its local copy, then the status is re-read so the row count and
     "Last Read" on the card reflect what just happened rather than what was
     there before. Needs W List edit rights, which is what the endpoint
     enforces — the button is hidden for a read-only viewer instead of failing
     after the press. */
  const syncFaireSheet = useCallback(async () => {
    setFaireSyncing(true);
    try {
      const result = await api.customerDirectory.sync();
      const next = await api.customerDirectory.status();
      setFaireSheetStatus(next);

      /* ── PARTIAL SUCCESS IS THE CASE THAT MATTERS ──────────────────────
         Four workbooks are read now, and they fail independently: a share
         link revoked on one sheet leaves the other three perfectly fine. The
         endpoint therefore returns 200 with a per-store breakdown rather than
         failing the lot, and this has to say so — a flat "synced" toast over
         a KOS sheet that never came back is the kind of success message that
         costs somebody a day of wondering why a card is empty. */
      const failed = Object.keys(result.errors ?? {});
      const stores = Object.values(result.stores ?? {});
      const total = stores.reduce((sum, store) => sum + store.stored, 0);

      if (failed.length && !stores.length) {
        triggerToast(`No directory sheet could be read (${failed.join(", ")}). Check the sheets are shared.`, "error");
      } else if (failed.length) {
        triggerToast(
          `Synced ${total.toLocaleString()} customers from ${stores.length} sheet${stores.length === 1 ? "" : "s"} — ${failed.join(", ")} failed`,
          "warning",
        );
      } else {
        triggerToast(
          `Directories synced — ${total.toLocaleString()} customers across ${stores.length} sheets`,
          "success",
        );
      }
      if (failed.length) console.warn("Directory sync errors:", result.errors);
    } catch (err) {
      console.error("Directory sync failed:", err);
      triggerToast("Could not read the directory sheets. Check they are shared and try again.", "error");
    } finally {
      setFaireSyncing(false);
    }
  }, []);

  /* Read once, and only for the two tabs that show it. A failure is silent:
     these tabs are diagnostics, and a card that says "-" is better than an
     error banner over a page whose real work is elsewhere. */
  useEffect(() => {
    if (tab !== "connections" && tab !== "connection_sheet") return;
    let cancelled = false;
    setFaireStatusError(false);
    api.customerDirectory.status()
      .then(res => { if (!cancelled) { setFaireSheetStatus(res); setFaireStatusError(false); } })
      .catch(() => { if (!cancelled) setFaireStatusError(true); });
    return () => { cancelled = true; };
  }, [tab]);

  // Per-person keys (Settings → Access Control → Configure) and global tab switches (Settings → Menu).
  const { dashboards, verified: menuVerified } = useDashboardMenu();
  const wlDashboard = dashboards.find(item => item.id === "customer_master");
  // Fail closed while the menu loads; detached sheets must never be prefetched.
  const wholesaleOosEnabled = menuVerified && wlDashboard?.tabs?.some(item => item.key === "wholesale_oos" && item.enabled && item.integration_detached === false) === true;
  const customerLeadsEnabled = menuVerified && wlDashboard?.tabs?.some(item => item.key === "new_customer_leads" && item.enabled && item.integration_detached === false) === true;
  const wlAccess = auth.sections?.w_list;
  const wlRole = auth.user?.role;
  const canUseWl = useCallback(
    (key: string) => canUseDashboardFeature(wlDashboard, key, wlRole, wlAccess, dashboards),
    [wlDashboard, wlRole, wlAccess, dashboards],
  );
  const canEditLeads = auth.canEdit("w_list") && canUseWl("can_feature_wl_leads_edit");
  const tabs = useMemo(() => {
    if (leadsOnly) return customerLeadsEnabled && canUseWl("can_feature_wl_leads") ? ["new_customer_leads"] : [];
    const list: string[] = ["dashboard"];
    if (canUseWl("can_feature_wl_first_overview")) list.push("whiteboard");
    if (customerLeadsEnabled && canUseWl("can_feature_wl_leads")) list.push("new_customer_leads");
    if (canUseWl("can_feature_wl_connection_sheet")) list.push("connection_sheet");
    if (canUseWl("can_feature_wl_connections")) list.push("connections");
    return list.filter(key => key === "dashboard" || isDashboardTabOn(dashboards, "customer_master", key));
  }, [auth, canUseWl, dashboards, customerLeadsEnabled, wholesaleOosEnabled, leadsOnly]);

  useEffect(() => {
    if (!leadsOnly && !tabs.includes(tab)) {
      setTab("dashboard");
    }
  }, [tabs, tab, leadsOnly]);

  /* ── the Tools panel ──────────────────────────────────────────
     Same shape as the Designer's: its own persisted layout, opened and
     collapsed through the two window events the rest of the app already
     speaks, so a dialog anywhere can shut it without holding a reference
     to it. It is mounted only on Overview and Whiteboard — the two
     surfaces that can actually receive a tool. */
  const { layout: panelLayout, setLayout: setPanelLayout, saving: panelSaving } =
    usePanelLayout("wlist.panel");
  const [draggedLibId, setDraggedLibId] = useState<string | null>(null);
  const showToolPanel = tab === "dashboard" || tab === "whiteboard";

  useEffect(() => {
    const open = () => setPanelLayout(l => (l.open ? l : { ...l, open: true }));
    const collapse = () => setPanelLayout(l => (l.open ? { ...l, open: false } : l));
    window.addEventListener("openToolPanel", open);
    window.addEventListener("collapseToolPanel", collapse);
    return () => {
      window.removeEventListener("openToolPanel", open);
      window.removeEventListener("collapseToolPanel", collapse);
    };
  }, [setPanelLayout]);

  const addPanelWidget = useCallback(
    (def: WidgetDef, atIndex?: number, settings?: WidgetSettings, title?: string) => {
      const instance: WidgetInstance = {
        uid: `w-${Math.random().toString(36).slice(2, 10)}`,
        id: def.id,
        settings: { ...def.defaults, ...settings },
        title,
      };
      setPanelLayout(l => {
        const existing = l.items.findIndex(w => w.id === def.id);
        if (existing !== -1) {
          if (typeof atIndex !== "number") return { ...l, open: true };
          const items = [...l.items];
          const [moved] = items.splice(existing, 1);
          const to = atIndex > existing ? atIndex - 1 : atIndex;
          items.splice(Math.max(0, Math.min(to, items.length)), 0, moved);
          return { ...l, open: true, items };
        }
        const items = [...l.items];
        items.splice(
          typeof atIndex === "number" ? Math.max(0, Math.min(atIndex, items.length)) : items.length,
          0,
          instance,
        );
        return { ...l, open: true, items };
      });
    },
    [setPanelLayout],
  );
  const [data, setData] = useState<any>(null);
  const [customerMasterFetchedAt, setCustomerMasterFetchedAt] = useState<string | null>(null);
  const [wholesaleOosHeaders, setWholesaleOosHeaders] = useState<string[]>([]);
  const [wholesaleOosFetchedAt, setWholesaleOosFetchedAt] = useState<string | null>(null);
  const [newCustomerLeads, setNewCustomerLeads] = useState<NewCustomerLeadsPayload | null>(null);
  const [newCustomerLeadsLoading, setNewCustomerLeadsLoading] = useState(false);
  const [newCustomerLeadsError, setNewCustomerLeadsError] = useState("");
  const [leadGridError, setLeadGridError] = useState("");
  const [savingLeadCellKey, setSavingLeadCellKey] = useState<string | null>(null);
  const [addingLeadRow, setAddingLeadRow] = useState(false);
  const [leadSessionVisibleHeaderKeys, setLeadSessionVisibleHeaderKeys] = useState<string[]>([]);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadStore, setLeadStore] = useState("");
  const [leadCountry, setLeadCountry] = useState("");
  const [editingLeadRows, setEditingLeadRows] = useState(false);
  const [leadPage, setLeadPage] = useState(1);
  const [leadPageSize, setLeadPageSize] = useState(50);
  const [selectedLead, setSelectedLead] = useState<NewCustomerLead | null>(null);
  const [leadModalTab, setLeadModalTab] = useState<"overview" | "work_order" | "notes">("overview");
  const [showLeadWorkPanel, setShowLeadWorkPanel] = useState(false);
  const [leadWorkOrders, setLeadWorkOrders] = useState<WorkOrderOut[]>([]);
  const [leadWorkOrdersLoading, setLeadWorkOrdersLoading] = useState(false);
  const [selectedLeadWorkOrderId, setSelectedLeadWorkOrderId] = useState<number | null>(null);
  const [leadWorkPanelVersion, setLeadWorkPanelVersion] = useState(0);
  const [stores, setStores] = useState<string[]>([]);
  const [countries, setCountries] = useState<string[]>([]);
  const [assigneeRoster, setAssigneeRoster] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [search, setSearch] = useUserPreferenceState("customerMaster.search", "");
  /* What the table actually queries on. `search` is what the input shows and
     updates on every keystroke; this trails it by 300ms, so typing
     "goldwave" fires one request instead of eight. */
  const [searchQuery, setSearchQuery] = useState(search);
  useEffect(() => {
    const t = window.setTimeout(() => setSearchQuery(search), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  const [store, setStore] = useUserPreferenceState("customerMaster.store", "");
  const [persona, setPersona] = useUserPreferenceState("customerMaster.persona", "");
  const [country, setCountry] = useUserPreferenceState("customerMaster.country", "");
  const [assignee, setAssignee] = useUserPreferenceState("customerMaster.assignee", "");
  const assigneeNames = useMemo(
    () => customerAssigneeNames(assigneeRoster, data?.assignees ?? []),
    [assigneeRoster, data?.assignees],
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useUserPreferenceState("customerMaster.pageSize.v2", 100);
  const [savedSort, setSort] = useUserPreferenceState<CustomerSort>("customerMaster.sort", null);
  // Dashboard sheet column order (drag in the Columns menu), per user like the other sheet prefs.
  const [dashboardColumnOrder, setDashboardColumnOrder] = useUserPreferenceState<string[]>("customerMaster.columnOrder", []);
  const [draggingColumn, setDraggingColumn] = useState<string | null>(null);
  const sort = useMemo(() => normalizeCustomerSort(savedSort), [savedSort]);
  useEffect(() => {
    if (savedSort !== null && sort === null) setSort(null);
  }, [savedSort, sort, setSort]);
  const [expandedCustomerId, setExpandedCustomerId] = useState<number | string | null>(null);

  /* The list is fetched slim — every row carries only its top order, because
     the full history was 84% of the page's bytes and the table reads nothing
     past the first entry. The open customer's real history is fetched once,
     here, and `topOrders` below prefers it whenever it is loaded. */
  const [fullOrders, setFullOrders] = useState<{ key: string; orders: any[] } | null>(null);

  /* ── opening a customer folds both rails ─────────────────────
     The same three events the Designer's details popup fires. `tdo:dialog-open`
     is what Layout listens to in order to collapse the department rail and put
     it back exactly as the user had it afterwards, so the pair must stay
     balanced — hence the cleanup firing the close. Both rails animate to their
     collapsed width (Layout's nav and PanelHost both carry their own
     transition), and because the overlay below is pinned to
     `--tdo-sidebar-w` / `--tdo-right-panel-w` it widens in step with them
     rather than jumping. Neither rail disappears: they fold to 60px and 48px,
     so you can still switch page or grab a tool without closing the customer. */
  const customerDialogOpen = expandedCustomerId !== null;
  useEffect(() => {
    if (!customerDialogOpen) return;
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    window.dispatchEvent(new CustomEvent("collapseToolPanel"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, [customerDialogOpen]);
  useEffect(() => {
    if (!customerDialogOpen) return;
    const frame = window.requestAnimationFrame(() => {
      dialog.ref.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [customerDialogOpen]);

  const [deepSearchStyle, setDeepSearchStyle] = useState("");
  const deepSearchOpenedRef = useRef("");
  const [modalTab, setModalTab] = useState<CustomerDetailTab | "customer_info" | "spend" | "work_order" | "notes">("overview");
  const recordLayout = useBlockLayout(CUSTOMER_DETAIL_TABS);
  const { tabs: recordTabs, inOverview: recordOverview } = useLayoutTabs(recordLayout.layout);
  const [showRecordTabs, setShowRecordTabs] = useState(false);
  const recordTabsButton = useRef<HTMLButtonElement>(null);
  const closeRecordTabs = useCallback(() => {
    setShowRecordTabs(false);
    recordTabsButton.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => { if (!customerDialogOpen) setShowRecordTabs(false); }, [customerDialogOpen]);
  useEffect(() => {
    if (modalTab in CUSTOMER_DETAIL_TABS.blocks && !recordTabs.some(tab => tab.id === modalTab)) setModalTab("overview");
  }, [modalTab, recordTabs]);

  /* Any tool from the panel can become a tab of its own inside the customer
     popup — the Task Tracker's feature, which the W List popup did not have at
     all. Persisted, so a tab someone builds is still there tomorrow; NOT keyed
     per customer, because the tabs are a way of working, not a property of one
     account, and rebuilding them for every customer would make it useless. */
  const [addTabOpen, setAddTabOpen] = useState(false);
  /* Overview Access lives behind the gear now, like SOP's settings. */
  const [accessOpen, setAccessOpen] = useState(false);
  /* Highlights the tab strip while a tool is dragged over it. */
  const [tabStripDrop, setTabStripDrop] = useState(false);


  /* While a tool is being dragged, nearing the top or bottom of whatever the
     pointer is over scrolls it — otherwise a gap that is off-screen when the
     drag starts simply cannot be reached, because HTML5 drag-and-drop does not
     scroll on its own. Declared with the other hooks, above every early return:
     a hook after a conditional return is called on some renders and not others,
     which is what took the SOP page down earlier today. */
  useDragAutoScroll();
  const [privateNotes, setPrivateNotes] = useState<Record<string, string>>({});
  const [privateNoteDraft, setPrivateNoteDraft] = useState<string>("");
  const [savingPrivateNote, setSavingPrivateNote] = useState(false);
  const [agentNoteDraft, setAgentNoteDraft] = useState<string>("");
  const [savingAgentNote, setSavingAgentNote] = useState(false);
  const [expandedOrderName, setExpandedOrderName] = useState<string | null>(null);
  const [expandedStyleTitle, setExpandedStyleTitle] = useState<string | null>(null);
  const [shopifyStyleHints, setShopifyStyleHints] = useState<Record<string, Record<string, string>>>({});
  const styleHintRequestsRef = useRef<Set<string>>(new Set());
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  /* Five years by default. A wholesale relationship is judged over years, not
     the last twelve months, and opening on 1y hid most of a customer's history
     behind a control nobody thought to touch. Still a stored preference, so
     anyone who narrows it keeps their choice. */
  /* "all" exists because a fixed window silently hides history. Measured on
     live data: 161 customers have orders older than the 5-year window, and one
     has ALL 20 of their orders outside it — their Analytics tab would render
     completely empty while Order Details listed twenty orders, which reads as
     a broken page rather than a filter. */
  const [graphPeriod, setGraphPeriod] = useUserPreferenceState<GraphPeriod>("customerMaster.graphPeriod", "5y");
  /* Bars by default: the tab answers "how much in each period", which is a
     magnitude comparison the eye reads best against a common baseline. The
     cumulative curve stays one click away for reading the growth trend. */
  const [graphShape, setGraphShape] = useUserPreferenceState<"bar" | "line">("customerMaster.graphShape", "bar");
  const [graphStore, setGraphStore] = useUserPreferenceState<string>("customerMaster.graphStore", "all");
  const [graphView, setGraphView] = useUserPreferenceState<"revenue" | "styles">("customerMaster.graphView", "revenue");
  const [graphStyleSort, setGraphStyleSort] = useUserPreferenceState<{ key: "spend" | "quantity"; dir: SortDir }>("customerMaster.graphStyleSort", { key: "spend", dir: "desc" });
  const [selectedGraphStyleModal, setSelectedGraphStyleModal] = useState<{ style: string; orders: { store: string; order_name: string; created_at: string; quantity: number }[] } | null>(null);
  /* The Analytics drill-down, inverted: it used to open a STYLE and list the
     orders containing it. Orders are the axis now, so it opens an ORDER and
     lists what was in it — which is the question someone actually has when
     they click a point on an order graph. */
  const [selectedGraphOrderModal, setSelectedGraphOrderModal] = useState<{
    order_name: string; store: string; created_at: string; units: number; items: number; spend: number;
    images?: string[];
    lines: { image?: string; title: string; style: string; sku: string; color: string; size: string; quantity: number; price: number }[];
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{
    customerName: string;
    field: "manager_notes" | "agent_notes";
    value: string;
  } | null>(null);
  const [communicationNoteEditor, setCommunicationNoteEditor] = useState<{
    customerName: string;
    preference: string;
    value: string;
  } | null>(null);
  const [communicationMenuCustomer, setCommunicationMenuCustomer] = useState<string | null>(null);
  /* The dropdown stayed open when you clicked elsewhere in the sheet, so
     scrolling to another customer left a menu floating over unrelated rows.
     Handled once here rather than per row: the control marks itself with
     `data-comm-menu`, and any pointer-down outside one closes it. */
  useEffect(() => {
    if (!communicationMenuCustomer) return;
    const onDown = (event: MouseEvent) => {
      if ((event.target as HTMLElement | null)?.closest("[data-comm-menu]")) return;
      setCommunicationMenuCustomer(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCommunicationMenuCustomer(null);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [communicationMenuCustomer]);
  const [customCommunicationEditor, setCustomCommunicationEditor] = useState<{
    customerName: string;
    value: string;
  } | null>(null);
  const [editingCustomerDetails, setEditingCustomerDetails] = useState(false);
  const [customerDetailsDraft, setCustomerDetailsDraft] = useState<CustomerDetailsDraft>({
    customer_company: "",
    customer_email: "",
    customer_phone: "",
    customer_country: "",
    customer_address: "",
    customer_since_override: "",
  });
  const [savingCustomerDetails, setSavingCustomerDetails] = useState(false);
  /* Renamed box titles, TEAM-SHARED rather than per user. `/api/preferences` is
     scoped to one person; a title is not a personal setting — if one person
     renames "Country" to "Region" and nobody else sees it, two people on a call
     are describing different screens to each other. One row holds the whole
     panel's map of field id -> title, so a rename is a single write. */
  const detailLabels = useSharedLabels("wlist.customerDetails");
  const [customerLinksDraft, setCustomerLinksDraft] = useState<CustomerLinksDraft>({ ...EMPTY_CUSTOMER_LINKS });
  /* Hand-made corrections to the Extra Customer Details boxes, keyed by the
     Faire sheet's own column name. Only corrections live here: a key that is
     absent means the box shows what the sheet says, which is what keeps a
     re-sync able to improve a value nobody has touched. Stored in the same
     `customer_links` blob, so one save writes the whole section. */
  const [extraDetailsDraft, setExtraDetailsDraft] = useState<Record<string, string>>({});
  const extraDetailsInitial = useRef<Record<string, string>>({});
  /* Custom fields live in the SAME stored blob as the link fields, so they are
     seeded and saved alongside them rather than in a parallel store that could
     drift. Kept as their own state because the Link tab's draft has a fixed
     shape and should not grow an arbitrary list. */
  const [customFieldsDraft, setCustomFieldsDraft] = useState<CustomerCustomField[]>([]);

  /* The endpoint preserves omitted fields. Custom edits must not publish an
     unsaved Links draft or overwrite an independently edited contact field. */
  const saveCustomFields = useCallback(async (customerName: string, next: CustomerCustomField[]) => {
    const cleaned = next.filter(field => field.label.trim());
    setCustomFieldsDraft(next);
    try {
      const saved = await api.customerMaster.updateLinks({
        customer_name: customerName,
        customer_ids: customerRowIds(expandedCustomer),
        custom_fields: cleaned.map(field => ({ label: field.label.trim(), value: field.value })),
      });
      saveCustomerPatch(customerName, {
        customer_links: JSON.stringify(saved.customer_links),
      }, [Number(expandedCustomerId)]);
    } catch (err) {
      console.error("Failed to save custom fields:", err);
      triggerToast("Could not save that detail. Please try again.", "error");
    }
  }, [expandedCustomerId]);

  const [savingCustomerLinks, setSavingCustomerLinks] = useState(false);
  const [customerWorkMode, setCustomerWorkMode] = useState<"list" | "assign">("list");
  const [customerWorkOrders, setCustomerWorkOrders] = useState<WorkOrderOut[]>([]);
  const [customerWorkOrdersLoading, setCustomerWorkOrdersLoading] = useState(false);
  /* The Whiteboard binds cards to a subject of its own, so it needs its own
     orders. Borrowing the popup's would have shown one customer's work under
     another's name. */
  const [whiteboardWorkOrders, setWhiteboardWorkOrders] = useState<WorkOrderOut[]>([]);
  const [selectedCustomerWorkOrderId, setSelectedCustomerWorkOrderId] = useState<number | null>(null);
  /* The customer popup's Work side panel and its header WORK button were
     removed: the tab it belonged to is now Reach Outs, so a task-dispatch
     drawer had nothing left to sit beside. Work orders are still reachable
     from the Whiteboard and from the pushable Work Orders card, both of which
     call `renderCustomerWorkSection` untouched. The Lead popup keeps its own
     panel (`showLeadWorkPanel`) — that is a different modal. */
  const [customerAccessUsers, setCustomerAccessUsers] = useState<VisibilityUserRules[]>([]);
  /* Each user's pending W List permission flags (see "Overview Access" below). */
  const [customerAccessDrafts, setCustomerAccessDrafts] = useState<Record<number, Record<string, boolean>>>({});
  const [customerAccessDropdownOpen, setCustomerAccessDropdownOpen] = useState(false);
  /* The Overview Access user list closes on any click outside it, or Escape. */
  const customerAccessDropdownRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!customerAccessDropdownOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!customerAccessDropdownRef.current?.contains(e.target as Node)) setCustomerAccessDropdownOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCustomerAccessDropdownOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [customerAccessDropdownOpen]);
  const [customerAccessSelectedUsers, setCustomerAccessSelectedUsers] = useState<Record<number, boolean>>({});
  const [customerAccessLoading, setCustomerAccessLoading] = useState(false);
  const [customerAccessSaving, setCustomerAccessSaving] = useState(false);
  const [customerAccessSaved, setCustomerAccessSaved] = useState(false);
  const [customerAccessError, setCustomerAccessError] = useState("");

  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "info" | "warning"; title?: string } | null>(null);

  const triggerToast = (message: string, type: "success" | "error" | "info" | "warning" = "success", title?: string) => {
    setToast({ message, type, title });
    const duration = type === "error" ? 8000 : 4000;
    setTimeout(() => {
      setToast(current => current?.message === message ? null : current);
    }, duration);
  };

  const { canViewCustomerDetails, canEditCustomerDetails, canEditNotes, canManageCustomerAccess } = customerMasterAccess(auth, isAdmin);

  useEffect(() => {
    if (!canViewCustomerDetails) {
      setExpandedCustomerId(null);
      setSelectedLead(null);
    }
  }, [canViewCustomerDetails]);

  /* ── Overview Access = the REAL W List permission ─────────────
     This control used to save a separate "customer tabs" preference that
     nothing in the app ever read back, so it looked like it worked and changed
     nobody's access (and it disagreed with Settings, which is what does
     decide it). It now reads and writes the SAME `visibility_rules` row that
     Settings > Access Control edits, through the same endpoint and the same
     stale-write guard (`expected_previous`), so the two can never disagree:

       eye    = W List "View Customer Details (Popup)"  (can_sub_edit_details)
                — whether the user can open a customer popup at all;
       pencil = W List "Edit Access"                     (can_edit)
                — what `customerMasterAccess` requires to edit inside it.

     Admins have every permission implicitly (the server never stores theirs),
     so they show as on and cannot be toggled. */
  type WListAccess = Record<string, boolean>;
  const customerAccessBaseline = useRef<Record<number, WListAccess>>({});

  const ruleFromWList = (user: { role?: string } | undefined, w: WListAccess | undefined): CustomerAccessRule => {
    if (user?.role === "admin") return { can_view: true, can_edit: true };
    const canView = Boolean(w?.can_view && w?.can_sub_edit_details);
    return { can_view: canView, can_edit: canView && Boolean(w?.can_edit) };
  };

  /** The W List flags after setting the eye or the pencil. View is the floor:
   *  editing turns view on; removing view removes the popup (edit goes with it
   *  for the popup, but the dashboard-wide W List edit is only removed by the
   *  pencil itself). */
  const nextWList = (current: WListAccess, field: "can_view" | "can_edit", value: boolean): WListAccess => {
    const next = { ...current };
    if (field === "can_view") {
      next.can_sub_edit_details = value;
      if (value) next.can_view = true;
    } else {
      next.can_edit = value;
      if (value) { next.can_view = true; next.can_sub_edit_details = true; }
    }
    return next;
  };

  const loadCustomerAccessUsers = useCallback(async (force = false) => {
    if (!canManageCustomerAccess) return;
    /* One roster for every customer. Cached at module level with in-flight
       requests deduped; `force` (Retry, or after a save) always refetches. */
    setCustomerAccessLoading(true);
    setCustomerAccessError("");
    try {
      const pending = (!force && ACCESS_USERS_CACHE)
        ? ACCESS_USERS_CACHE
        : (() => {
          const req = api.getVisibility()
            .then(res => { ACCESS_USERS_CACHE = res as VisibilityUserRules[]; return res; })
            .catch(err => { ACCESS_USERS_CACHE = null; throw err; });
          ACCESS_USERS_CACHE = req as any;
          return req;
        })();
      const rows = (await pending) as VisibilityUserRules[];
      const eligible = rows.filter(user => user.is_active !== false);
      customerAccessBaseline.current = Object.fromEntries(
        eligible.map(user => [user.user_id, permissionSnapshot((user.sections as any)?.w_list)]),
      );
      setCustomerAccessUsers(eligible);
      setCustomerAccessDrafts({ ...customerAccessBaseline.current });
      setCustomerAccessSelectedUsers(prev => {
        const ids = new Set(eligible.map(u => Number(u.user_id)));
        return Object.fromEntries(Object.entries(prev).filter(([id, on]) => on && ids.has(Number(id))));
      });
    } catch (e: any) {
      setCustomerAccessError(e.message || "Failed to load access users");
    } finally {
      setCustomerAccessLoading(false);
    }
  }, [canManageCustomerAccess]);

  useEffect(() => {
    if (expandedCustomerId) loadCustomerAccessUsers();
  }, [expandedCustomerId, loadCustomerAccessUsers]);

  const selectedCustomerAccessIds = Object.entries(customerAccessSelectedUsers)
    .filter(([, selected]) => selected)
    .map(([id]) => Number(id));

  const accessUserById = (userId: number) => customerAccessUsers.find(u => Number(u.user_id) === userId);

  const getCustomerAccessUserRule = (userId: number): CustomerAccessRule =>
    ruleFromWList(accessUserById(userId), customerAccessDrafts[userId]);

  const getSelectedCustomerAccessRule = (): CustomerAccessRule => {
    if (selectedCustomerAccessIds.length === 0) return { can_view: false, can_edit: false };
    const rules = selectedCustomerAccessIds.map(getCustomerAccessUserRule);
    return { can_view: rules.every(r => r.can_view), can_edit: rules.every(r => r.can_edit) };
  };

  /** Write W List access for these users, exactly as Settings does. */
  const persistWListAccess = async (userIds: number[], drafts: Record<number, WListAccess>) => {
    const ids = userIds.filter(id => accessUserById(id)?.role !== "admin");
    if (ids.length === 0) return;
    setCustomerAccessSaving(true);
    setCustomerAccessSaved(false);
    setCustomerAccessError("");
    try {
      await api.updateVisibility(ids.map(id => ({
        user_id: id,
        section: "w_list",
        ...drafts[id],
        expected_previous: customerAccessBaseline.current[id] || {},
      })));
      ids.forEach(id => { customerAccessBaseline.current[id] = { ...drafts[id] }; });
      ACCESS_USERS_CACHE = null;
      window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      setCustomerAccessSaved(true);
      setTimeout(() => setCustomerAccessSaved(false), 1800);
    } catch (e: any) {
      /* 409 = someone changed this user's access (e.g. in Settings) since it
         was loaded. Reload the truth rather than overwrite it. */
      setCustomerAccessError(e.message || "Access was not saved");
      await loadCustomerAccessUsers(true);
    } finally {
      setCustomerAccessSaving(false);
    }
  };

  const setSelectedCustomerAllTabsAccess = (field: "can_view" | "can_edit", value: boolean) => {
    setCustomerAccessDrafts(prev => {
      const next = { ...prev };
      selectedCustomerAccessIds.forEach(id => {
        if (accessUserById(id)?.role === "admin") return;
        next[id] = nextWList(prev[id] || {}, field, value);
      });
      return next;
    });
    setCustomerAccessSaved(false);
  };

  const saveCustomerAccessUserRule = async (userId: number, field: "can_view" | "can_edit", value: boolean) => {
    if (accessUserById(userId)?.role === "admin") return;
    const drafts = { ...customerAccessDrafts, [userId]: nextWList(customerAccessDrafts[userId] || {}, field, value) };
    setCustomerAccessDrafts(drafts);
    await persistWListAccess([userId], drafts);
  };

  const saveSelectedCustomerAllTabsAccess = async () => {
    await persistWListAccess(selectedCustomerAccessIds, customerAccessDrafts);
  };

  useEffect(() => {
    setGraphStore("all");
    setGraphView("revenue");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedCustomerId]);





  const handleSaveNotes = async (customerName: string, field: "manager_notes" | "agent_notes", newValue: string) => {
    try {
      await api.customerMaster.updateNotes({
        customer_name: customerName,
        [field]: newValue,
      });
      setData((prev: any) => {
        if (!prev) return prev;
        return {
          ...prev,
          customers: prev.customers.map((cust: any) => {
            if (cust.customer_name.trim().toLowerCase() === customerName.trim().toLowerCase()) {
              return {
                ...cust,
                [field]: newValue,
              };
            }
            return cust;
          }),
        };
      });
    } catch (err) {
      console.error("Failed to save note:", err);
      alert("Failed to save note. Please check permissions or try again.");
    }
  };

  const saveCustomerPatch = (customerName: string, patch: Record<string, any>, customerIds?: number[]) => {
    setData((prev: any) => {
      if (!prev) return prev;
      return {
        ...prev,
        customers: prev.customers.map((cust: any) => {
          if (customerIds ? customerIds.includes(cust.id)
            : cust.customer_name.trim().toLowerCase() === customerName.trim().toLowerCase()) {
            return {
              ...cust,
              ...patch,
            };
          }
          return cust;
        }),
      };
    });
  };

  const handleAddCustomCommunicationPreference = async (
    customerName: string,
    currentValue: string | null | undefined,
    rawValue: string,
  ) => {
    if (!canEditNotes || !auth.canSubEditNotes("w_list")) {
      triggerToast("Insufficient permissions to edit Communication Preferences", "warning", "Access Denied");
      return;
    }
    const customValue = rawValue.trim();
    if (!customValue) return;
    const current = communicationPreferenceList(currentValue);
    if (current.some(item => item.toLowerCase() === customValue.toLowerCase())) {
      setCustomCommunicationEditor(null);
      return;
    }
    const value = [...current, customValue].join(", ");
    try {
      await api.customerMaster.updateNotes({
        customer_name: customerName,
        communication_preference: value,
      });
      saveCustomerPatch(customerName, { communication_preference: value });
      setCustomCommunicationEditor(null);
    } catch (err) {
      console.error("Failed to save custom communication preference:", err);
      triggerToast("Failed to save custom communication preference. Please try again.", "error");
    }
  };

  const handleSaveCustomerLinks = async (customerName: string) => {
    if (!canEditCustomerDetails) {
      triggerToast("Insufficient permissions to edit customer links", "warning", "Access Denied");
      return;
    }
    setSavingCustomerLinks(true);
    try {
      const stored = parseCustomerLinks(expandedCustomer?.customer_links);
      const changes = linkEntryChanges(customerLinksDraft, stored, linkKeysInDetails(expandedCustomer));
      if (Object.keys(changes).length === 0) return;
      const saved = await api.customerMaster.updateLinks({
        customer_name: customerName,
        customer_ids: customerRowIds(expandedCustomer),
        ...changes,
      });
      saveCustomerPatch(customerName, {
        customer_links: JSON.stringify(saved.customer_links),
      }, [Number(expandedCustomerId)]);
      triggerToast("Customer link details saved", "success");
    } catch (err) {
      console.error("Failed to save customer links:", err);
      triggerToast("Failed to save customer link details. Please try again.", "error");
    } finally {
      setSavingCustomerLinks(false);
    }
  };


  useEffect(() => {
    setExpandedOrderName(null);
    setExpandedStyleTitle(null);
    if (modalTab !== "work_order") setCustomerWorkMode("list");
  }, [expandedCustomerId, modalTab]);

  const customerWorkOrderKey = (customerName: string) => `Customer: ${customerName.trim()}`;

  /* The fetch, for ANY customer. It was welded into the popup's loader, which
     is why the Whiteboard had no way to get its own subject's work orders and a
     Work card there came up empty. */
  const fetchWorkOrdersFor = useCallback(async (customerName: string): Promise<WorkOrderOut[]> => {
    const name = customerName.trim();
    if (!name) return [];
    const rows = await api.workOrders.list({ include_archived: false });
    const exactKey = customerWorkOrderKey(name).toLowerCase();
    const nameKey = name.toLowerCase();
    return rows.filter(wo => {
      const imported = String(wo.imported_from || "").toLowerCase();
      const title = String(wo.title || "").toLowerCase();
      return imported === exactKey || imported.includes(nameKey) || title.includes(nameKey);
    });
  }, []);

  const loadCustomerWorkOrders = useCallback(async (customerName: string) => {
    const name = customerName.trim();
    if (!name) return;
    setCustomerWorkOrdersLoading(true);
    try {
      const rows = await api.workOrders.list({ include_archived: false });
      const exactKey = customerWorkOrderKey(name).toLowerCase();
      const nameKey = name.toLowerCase();
      setCustomerWorkOrders(rows.filter(wo => {
        const imported = String(wo.imported_from || "").toLowerCase();
        const title = String(wo.title || "").toLowerCase();
        return imported === exactKey || imported.includes(nameKey) || title.includes(nameKey);
      }));
    } catch (err) {
      console.error("Failed to load customer work orders", err);
      setCustomerWorkOrders([]);
    } finally {
      setCustomerWorkOrdersLoading(false);
    }
  }, []);

  const handleCustomerWorkOrderStatusChange = async (id: number, status: string) => {
    await api.workOrders.updateStatus(id, { status });
    if (expandedCustomer?.customer_name) loadCustomerWorkOrders(expandedCustomer.customer_name);
  };

  const handleCustomerWorkOrderPriorityChange = async (id: number, priority: string) => {
    await api.workOrders.update(id, { priority });
    if (expandedCustomer?.customer_name) loadCustomerWorkOrders(expandedCustomer.customer_name);
  };
  const loadLeadWorkOrders = useCallback(async (lead: NewCustomerLead | null) => {
    if (!lead) return;
    const itemId = leadWorkItemId(lead).trim();
    setLeadWorkOrdersLoading(true);
    try {
      const rows = await api.workOrders.list({ include_archived: false });
      const exactKey = itemId.toLowerCase();
      const nameKey = leadFullName(lead).toLowerCase();
      setLeadWorkOrders(rows.filter(wo => {
        const imported = String(wo.imported_from || "").toLowerCase();
        const title = String(wo.title || "").toLowerCase();
        return imported === exactKey || title.includes(nameKey) || imported.includes(nameKey);
      }));
    } catch (err) {
      console.error("Failed to load lead work orders", err);
      setLeadWorkOrders([]);
    } finally {
      setLeadWorkOrdersLoading(false);
    }
  }, []);

  const handleLeadWorkOrderStatusChange = async (id: number, status: string) => {
    await api.workOrders.updateStatus(id, { status });
    if (selectedLead) loadLeadWorkOrders(selectedLead);
  };

  const handleLeadWorkOrderPriorityChange = async (id: number, priority: string) => {
    await api.workOrders.update(id, { priority });
    if (selectedLead) loadLeadWorkOrders(selectedLead);
  };


  const privateNotesRequested = useRef(false);
  useEffect(() => {
    // Notes are for an open customer or the leads sheet. Loading every note
    // with the directory made the first W List request wait behind it.
    if (privateNotesRequested.current) return;
    if (!expandedCustomerId && tab !== "new_customer_leads") return;
    privateNotesRequested.current = true;
    api.customerMaster.getAllPrivateNotes()
      .then(rows => {
        const map: Record<string, string> = {};
        Object.entries(rows || {}).forEach(([key, row]) => {
          map[key] = String((row as any)?.note || "");
        });
        setPrivateNotes(map);
      })
      .catch(err => console.warn("Failed to load private customer notes", err));
  }, [expandedCustomerId, tab]);

  const openCustomerModal = (id: number | string, tab: "overview" | "spend" | "work_order" | "notes" = "overview") => {
    if (!canViewCustomerDetails) {
      triggerToast("Insufficient permissions to view customer details", "warning", "Access Denied");
      return;
    }
    setExpandedCustomerId(id);
    setModalTab(tab);
  };

  const privateNoteSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedulePrivateNoteSave = (customerKey: string, note: string) => {
    if (!canEditNotes || !customerKey) return;
    if (privateNoteSaveTimer.current) clearTimeout(privateNoteSaveTimer.current);
    privateNoteSaveTimer.current = setTimeout(async () => {
      setSavingPrivateNote(true);
      try {
        await api.customerMaster.upsertPrivateNote({ customer_key: customerKey, note });
        setPrivateNotes(prev => ({ ...prev, [customerKey]: note }));
      } catch (err) {
        console.warn("Failed to save private (manager) note", err);
        triggerToast("Your manager note was not saved. Keep this window open and try typing again.", "error", "Note not saved");
      } finally {
        setSavingPrivateNote(false);
      }
    }, 700);
  };

  const agentNoteSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleAgentNoteSave = (customerName: string, note: string) => {
    if (!customerName) return;
    if (agentNoteSaveTimer.current) clearTimeout(agentNoteSaveTimer.current);
    agentNoteSaveTimer.current = setTimeout(async () => {
      setSavingAgentNote(true);
      try {
        await api.customerMaster.updateNotes({ customer_name: customerName, agent_notes: note });
        saveCustomerPatch(customerName, { agent_notes: note });
      } catch (err) {
        console.warn("Failed to save agent note", err);
        triggerToast("The agent note was not saved. Keep this window open and try typing again.", "error", "Note not saved");
      } finally {
        setSavingAgentNote(false);
      }
    }, 700);
  };
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>(() => ({
    ...DEFAULT_CUSTOMER_COLUMNS,
    ...loadUserColumns<Record<string, boolean>>("customerMaster.visibleColumns", {}),
  }));
  const [leadColumnVisibility, setLeadColumnVisibility] = useState<Record<string, boolean>>(
    () => loadUserColumns("customerMaster.leadColumns", {}),
  );
  const [oosColumnVisibility, setOosColumnVisibility] = useState<Record<string, boolean>>(
    () => loadUserColumns("customerMaster.oosColumns", {}),
  );
  const [deletingColumnId, setDeletingColumnId] = useState<number | null>(null);
  const [columnError, setColumnError] = useState("");
  const [savingCustomCell, setSavingCustomCell] = useState<string | null>(null);

  /** Why the last load failed, if it did. Empty means it did not. */
  const [loadError, setLoadError] = useState("");

  // Sync
  const [syncing, setSyncing] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const syncStreamRef = useRef<EventSource | null>(null);
  const syncPollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncMountedRef = useRef(true);
  useEffect(() => {
    syncMountedRef.current = true;
    return () => {
      syncMountedRef.current = false;
      syncStreamRef.current?.close();
      if (syncPollRef.current) clearTimeout(syncPollRef.current);
    };
  }, []);
  const [syncStep, setSyncStep] = useState("");
  const [syncPct, setSyncPct] = useState(0);


  /* One height and one type scale for every control on the filter bar. Passed
     rather than repeated, so the row cannot drift out of alignment the next
     time a filter is added. */
  const FILTER_SIZE = "h-9 text-xs";

  /* ── Reached out, as a window rather than a sort ───────────────────────
     The column can already be sorted, and sorting answers "who is most
     overdue". This answers a different question — "show me only the ones that
     need chasing" — and the two are wanted together: sort by Last Reach Out
     AND hide everyone contacted this month.

     Kept CLIENT-SIDE deliberately. The value is already on every row the page
     carries, so filtering here costs one pass over at most a few hundred rows
     and no round trip; pushing it to the server would mean a new query
     parameter and a refetch on every change of a control people flick between.

     "" = everyone. "never" is its own option rather than the far end of the
     range, because a customer nobody has ever contacted is not "contacted a
     long time ago" — they are a different list, and usually the one being
     looked for. */
  const [reachedOut, setReachedOut] = useState("");
  /* Which row's date list is open, by row key. One at a time: two menus over a
     dense sheet is a way to lose track of which row you are reading. */
  const [openReachDates, setOpenReachDates] = useState<string | null>(null);

  /* The server sends the days as one comma-separated string, newest first — one
     small field per row rather than a request per row when a menu opens. Split
     here, once, so neither the cell nor the filter parses it twice. */
  /* ── Keeping the Reach Out column honest ───────────────────────────────
     The list is fetched once; the log is written in the popup. Without this,
     logging a reach out left the row reading "Never" until the page was
     reloaded — which is exactly how it presented: two entries in the tab, and
     "Never" in the column beside it.

     The popup hands back the summary it just rendered, and the row is patched
     in place. Not a refetch: fifty rows are already in hand and one of them
     moved, and a reload would cost a request, lose the scroll position, and
     still land later than this does.

     Patch the exact customer IDs in the server's identity scope. Each row keeps
     its own saved preferences, including unrelated manual selections. */
  const applyReachOutSummary = useCallback(
    (summary: ReachOutLogSummary) => {
      const ids = new Set(summary.customerIds);
      if (!ids.size) return;
      const preferences = new Map(summary.customerPreferences?.map(customer => [customer.id, customer.communication_preference]));
      setData((prev: any) => {
        if (!prev?.customers) return prev;
        let touched = false;
        const customers = prev.customers.map((cust: any) => {
          if (!ids.has(cust.id)) return cust;
          touched = true;
          return {
            ...cust,
            ...(preferences.has(cust.id) ? { communication_preference: preferences.get(cust.id) } : {}),
            reach_out_channels: summary.channels,
            last_reach_out_at: summary.lastAt,
            reach_out_count: summary.count,
            reach_out_unverified_count: summary.unverifiedCount ?? 0,
            /* The same comma-separated shape the server sends, so the cell and
               the filter parse one format whatever produced it. */
            reach_out_days: summary.days.length ? summary.days.join(",") : null,
          };
        });
        return touched ? { ...prev, customers } : prev;
      });
    },
    [],
  );

  /* ── Every day this customer was contacted, IN THE VIEWER'S TIMEZONE ─────
   * The server sends a comma-separated list of reach-out stamps. Each is put
   * through `viewerDay`, which is the ONLY place a stamp becomes a date in
   * this app — the log tab's own summary goes through the same helper.
   *
   * Why it cannot just be a string split any more: the server used to cut the
   * day off the front of the stamp in SQL, which is the day the person who
   * LOGGED it was having. With the team split between the USA and India those
   * are different dates for the same instant, so an evening's work in Delhi
   * was filed on tomorrow for a reader in Los Angeles and "Today" missed it.
   * SQLite cannot know the reader's zone; the browser can, so the conversion
   * belongs here.
   *
   * Handles a bare `YYYY-MM-DD` unchanged, which is what `applyReachOutSummary`
   * writes back and what a legacy row reduces to — so a mixed list is fine.
   */
  const reachOutDays = useCallback(
    (value: string | null | undefined): string[] =>
      viewerDaysOf(String(value || "").split(",")),
    [],
  );

  /* REMOVED: the drafted-orders filter. Kept out of the query below too, so the
     list endpoint is asked one fewer thing. The server still carries the
     `drafts` parameter and the indexed `draft_order_count` column — nothing was
     torn out of the backend, so this is one line to put back if it is wanted
     again.
  ORIGINAL NOTE: "" = everyone, "__has_drafts__" = only customers who have paid a
     wholesale draft, "__no_drafts__" = only those who never have. Backed by an indexed
     integer column that the sync maintains, NOT by pattern-matching the order
     JSON — a draft cannot be recognised by a simple pattern (real titles run
     from "Draft Order D735" to "MISSING PAYMENT OF THE ORDER D557"), and the
     naive test costs correctness: 1,761 orders have no SKU but only 27 are
     drafts. */
  /* How many customers have EVER placed a drafted order. Fetched once so the
     control can say what it will find before it is switched on. */

  const listRequestRef = useRef(0);
  const listCompletionRef = useRef<Promise<void> | null>(null);
  const visibleCustomersRef = useRef<any[]>([]);
  visibleCustomersRef.current = data?.customers || [];
  const load = useCallback(async (quiet = false) => {
    if (leadsOnly) { setLoading(false); return; }
    const requestId = ++listRequestRef.current;
    let finish!: () => void;
    const completion = new Promise<void>(resolve => { finish = resolve; });
    listCompletionRef.current = completion;
    if (!quiet) setLoading(true);
    setLoadError("");
    try {
      const offset = (page - 1) * pageSize;
      /* Only the customer page is refetched here. `stores()` and
         `countries()` are fixed option lists that do not depend on the
         filters — they used to ride along on this same effect, so every
         keystroke, page turn and filter change fetched all three. They now
         load once, in the effect below. */
      const res = await api.customerMaster.list({
        store, persona, country, assignee, search: searchQuery,
        limit: pageSize, offset, slim: true, group_by_identity: true,
        sort_by: sort?.key, sort_dir: sort?.dir,
      }, quiet ? { cache: "no-store" } : {});
      if (requestId !== listRequestRef.current) return;
      visibleCustomersRef.current = res.customers || [];
      setData(res);
      setCustomerMasterFetchedAt(new Date().toISOString());
    } catch (e) {
      if (requestId !== listRequestRef.current) return;
      console.error(e);
      setCustomerMasterFetchedAt(null);
      /* This used to end at `console.error`. A request that timed out and a
         query that genuinely matched nothing then looked identical on screen —
         an empty table and "0 shown", with the reason only in the devtools
         console. The list call runs on the default 45s timeout, so a slow page
         failed silently and looked like missing data. Say what happened. */
      setLoadError(
        e instanceof Error && /timed out/i.test(e.message)
          ? "That took too long and was cancelled. Try a smaller page size, or narrow the filters."
          : e instanceof Error ? e.message : "Could not load customers.",
      );
    } finally {
      if (requestId === listRequestRef.current) setLoading(false);
      if (listCompletionRef.current === completion) listCompletionRef.current = null;
      finish();
    }
  }, [store, persona, country, assignee, searchQuery, page, pageSize, sort, leadsOnly]);

  useEffect(() => {
    load();
    return () => { listRequestRef.current += 1; };
  }, [load]);

  useEffect(() => {
    if (leadsOnly) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    let disposed = false;
    let running = false;
    let queued = false;
    const update = async () => {
      const current = ++generation;
      const requestId = listRequestRef.current;
      const ids = visibleCustomersRef.current.map(customer => customer.id);
      // These choices can change page membership, so they need directory pagination.
      if (assignee || sort?.key === "last_reach_out_at" || !ids.length || ids.length > 2000) {
        await load(true);
        return;
      }
      try {
        const result = await api.customerMaster.reachOutSummaries(ids);
        if (current !== generation || requestId !== listRequestRef.current) return;
        const updates = new Map(result.customers.map(customer => [customer.id, customer]));
        setData((prev: any) => prev?.customers ? { ...prev, customers: prev.customers.map((customer: any) => ({ ...customer, ...updates.get(customer.id) })) } : prev);
      } catch { /* Preserve the last successful page; focus or the next event retries. */ }
    };
    const drain = async () => {
      if (running || disposed) return;
      running = true;
      try {
        while (queued && !disposed) {
          // A focus/revision event must not open another slow directory request
          // while the current page is loading. Events during that wait merge
          // into one refresh; events during its request queue one follow-up.
          while (listCompletionRef.current && !disposed) await listCompletionRef.current;
          if (disposed) return;
          queued = false;
          await update();
        }
      } finally { running = false; }
    };
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      // An accepted update makes the active summary stale immediately, even
      // while its replacement is waiting for the debounce or request queue.
      generation++;
      clearTimeout(timer);
      timer = setTimeout(() => { queued = true; void drain(); }, 150);
    };
    window.addEventListener("tdo:reach-outs-updated", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      queued = false;
      generation++;
      clearTimeout(timer);
      window.removeEventListener("tdo:reach-outs-updated", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, assignee, sort?.key, leadsOnly]);

  /* The filter option lists — fetched once per mount. */
  useEffect(() => {
    if (leadsOnly) return;
    let cancelled = false;
    Promise.all([api.customerMaster.stores(), api.customerMaster.countries()])
      .then(([storeList, countryList]) => {
        if (cancelled) return;
        setStores(storeList);
        setCountries(countryList);
      })
      .catch(() => { /* the filters just stay empty; the table still loads */ });
    return () => { cancelled = true; };
  }, [leadsOnly]);
  useEffect(() => {
    let cancelled = false;
    api.customerMaster.listTeamMembers().then(({ members }) => {
      if (!cancelled) setAssigneeRoster([...members.map(member => member.name), signedInName(), "Customer"]);
    }).catch(() => { /* Saved authors remain available from the list response. */ });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { setPage(1); }, [store, persona, country, assignee, searchQuery]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get("search") || params.get("style");
    if (!q) return;
    setSearch(q);
    setDeepSearchStyle(q);
    deepSearchOpenedRef.current = "";
    setPage(1);
    setTab("dashboard");
  }, [location.search]);

  useEffect(() => {
    if (!wholesaleOosEnabled || (tab !== "connections" && tab !== "connection_sheet")) return;
    api.templateSheet.forSheet("wholesale_oos").get()
      .then((res) => {
        setWholesaleOosHeaders(res.headers || []);
        setWholesaleOosFetchedAt(new Date().toISOString());
      })
      .catch(() => {
        setWholesaleOosHeaders([]);
        setWholesaleOosFetchedAt(null);
      });
  }, [wholesaleOosEnabled, tab]);

  const loadNewCustomerLeads = useCallback(async (forceRefresh = false) => {
    if (!customerLeadsEnabled) return;
    setNewCustomerLeadsLoading(true);
    setNewCustomerLeadsError("");
    try {
      const res = await api.customerMaster.newCustomerLeads(forceRefresh);
      setNewCustomerLeads(res);
    } catch (err: any) {
      setNewCustomerLeads(null);
      setNewCustomerLeadsError(err?.message || "Failed to load new customer leads.");
    } finally {
      setNewCustomerLeadsLoading(false);
    }
  }, [customerLeadsEnabled]);

  useEffect(() => {
    if (!customerLeadsEnabled || tab !== "new_customer_leads") return;
    loadNewCustomerLeads(false);
  }, [loadNewCustomerLeads, customerLeadsEnabled, tab]);

  useEffect(() => {
    saveUserColumns("customerMaster.visibleColumns", visibleColumns);
  }, [visibleColumns]);
  useEffect(() => {
    saveUserColumns("customerMaster.leadColumns", leadColumnVisibility);
  }, [leadColumnVisibility]);
  useEffect(() => {
    saveUserColumns("customerMaster.oosColumns", oosColumnVisibility);
  }, [oosColumnVisibility]);
  useEffect(() => {
    setColumnMenuOpen(false);
  }, [tab]);

  const customColumns: CustomerCustomColumn[] = data?.custom_columns ?? [];
  const customColumnKey = (id: number) => `custom:${id}`;
  const isColumnVisible = (key: string) => visibleColumns[key] !== false;
  const visibleCustomColumns = customColumns.filter(col => isColumnVisible(customColumnKey(col.id)));
  /* Every column the sheet can show, built-ins plus anything the team added —
     so the count on the Columns button tells the truth on a sheet that has had
     columns added to it, rather than quietly reporting 9. */
  const allColumnKeys = useMemo(
    () => [...CUSTOMER_COLUMNS.map(c => c.key as string), ...customColumns.map(c => customColumnKey(c.id))],
    [customColumns],
  );
  const visibleColumnCount = CUSTOMER_COLUMNS.filter(col => isColumnVisible(col.key)).length;
  const visibleTableColumnCount = visibleColumnCount + visibleCustomColumns.length + (auth.canEdit("w_list") ? 1 : 0);
  const toggleColumn = (key: string) => {
    setVisibleColumns(prev => {
      const currentlyVisible = prev[key] !== false;
      const nextVisibleCount = CUSTOMER_COLUMNS.filter(col => col.key === key ? !currentlyVisible : prev[col.key] !== false).length
        + customColumns.filter(col => customColumnKey(col.id) === key ? !currentlyVisible : prev[customColumnKey(col.id)] !== false).length;
      if (currentlyVisible && nextVisibleCount <= 0) {
        return prev;
      }
      return { ...prev, [key]: !currentlyVisible };
    });
  };
  const resetColumns = () => setVisibleColumns(DEFAULT_CUSTOMER_COLUMNS);

  const addColumn = async (name: string) => {
    setColumnError("");
    await api.customerMaster.addColumn({ name });
    await load();
  };

  const deleteColumn = async (column: CustomerCustomColumn) => {
    if (deletingColumnId !== null || !auth.canEdit("w_list")) return;
    if (!window.confirm(`Delete column "${column.name}" from W List Overview?`)) return;
    setDeletingColumnId(column.id);
    setColumnError("");
    try {
      await api.customerMaster.deleteColumn(column.id);
      setVisibleColumns(prev => {
        const next = { ...prev };
        delete next[customColumnKey(column.id)];
        return next;
      });
      await load();
    } catch (err: any) {
      setColumnError(err?.message || "Failed to delete column.");
    } finally {
      setDeletingColumnId(null);
    }
  };

  const saveCustomValue = async (customerId: number, columnId: number, value: string) => {
    const key = `${customerId}:${columnId}`;
    if (savingCustomCell === key) return;
    setSavingCustomCell(key);
    setColumnError("");
    try {
      await api.customerMaster.updateColumnValue(columnId, { customer_id: customerId, value });
      setData((prev: any) => {
        if (!prev) return prev;
        return {
          ...prev,
          customers: prev.customers.map((cust: any) => {
            if (Number(cust.id) !== Number(customerId)) return cust;
            return {
              ...cust,
              custom_values: {
                ...(cust.custom_values || {}),
                [String(columnId)]: value,
              },
            };
          }),
        };
      });
    } catch (err: any) {
      setColumnError(err?.message || "Failed to save cell.");
    } finally {
      setSavingCustomCell(null);
    }
  };

  function startSync() {
    if (syncing) return;
    setSyncing(true);
    setSyncStep("Starting...");
    setSyncPct(0);
    // force=true so manual button always bypasses the 24h cache guard
    const es = api.customerMaster.streamSync(true, store || undefined);
    syncStreamRef.current = es;
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        setSyncStep(d.step || "");
        setSyncPct(d.pct || 0);
        if (d.done) {
          es.close();
          setSyncing(false);
          load();
          // Problems stay in the server log; under the button we only report success.
          setSyncStep(
            d.result?.error || Object.keys(d.result?.errors || {}).length
              ? ""
              : d.result?.skipped
                ? `Data already fresh - last synced ${d.result?.hours_since_sync?.toFixed(1) ?? "?"}h ago`
                : `Done - ${d.result?.rows_synced ?? 0} customers synced`
          );
          if (!d.result?.error && !Object.keys(d.result?.errors || {}).length) {
            setTimeout(() => { setSyncStep(""); setSyncPct(0); }, 6000);
          }
        }
      } catch { }
    };
    es.onerror = () => {
      es.close();
      setSyncStep("Sync is running...");
      const check = async () => {
        if (!syncMountedRef.current) return;
        try {
          const status = await api.customerMaster.syncStatus();
          if (!syncMountedRef.current) return;
          if (status.live.running) {
            setSyncStep(status.live.step || "Sync is running...");
            syncPollRef.current = setTimeout(check, 5000);
            return;
          }
          setSyncing(false);
          setSyncStep("");
          setSyncPct(0);
          load();
        } catch {
          setSyncing(false);
          setSyncStep("");
          setSyncPct(0);
        }
      };
      syncPollRef.current = setTimeout(check, 1500);
    };
  }

  const rawCustomers: any[] = data?.customers ?? [];


  /* Filtered on the SERVER, so it covers every row and every page rather than
     the hundred already on screen — and it has to be, because the list payload
     is `slim` and carries no order history for the client to inspect. */
  const customers: any[] = rawCustomers;
  /* Days since the last logged reach out, or null when there has never been
     one. NULL and "a long time ago" are different answers — a customer nobody
     has ever contacted is not overdue, they are untouched — so this returns
     null rather than Infinity and every reader handles it explicitly. */
  const daysSinceReachOut = useCallback(
    (value: string | null | undefined): number | null => calendarDaysAgo(value),
    [],
  );

  /* ── Who was contacted inside a date range ────────────────────────────
     Matched against EVERY day a customer was logged as contacted on, not just
     the latest. "Last contacted on" is a different question, and answering it
     here would quietly drop anyone who was contacted in the range AND again
     since — which is most of the people the filter is looking for. */
  const contactedWithin = useCallback(
    (customer: any, start: string, end: string) =>
      reachOutDays(customer.reach_out_days).some(day => day >= start && day <= end),
    [reachOutDays],
  );

  /* What each preset would find, for the strip's tooltips. Counted from the
     page in hand — the same rows the strip is about to filter — so pressing a
     chip never comes back empty for a reason the reader cannot see, and counted
     exactly the way the filter counts, off the same helper. */
  const reachOutCounts = useMemo(() => {
    const today = todayISO();
    const counts: Record<string, number> = {
      today: customers.filter(c => contactedWithin(c, today, today)).length,
      yesterday: customers.filter(c => contactedWithin(c, daysAgoISO(1), daysAgoISO(1))).length,
    };
    for (const preset of DATE_PRESETS) {
      counts[String(preset.days)] =
        customers.filter(c => contactedWithin(c, daysAgoISO(preset.days - 1), today)).length;
    }
    return counts;
  }, [customers, contactedWithin]);

  const visibleCustomers = useMemo(() => {
    const range = parseReachOutRange(reachedOut);
    if (!range) return customers;
    return customers.filter(c => contactedWithin(c, range.start, range.end));
  }, [customers, reachedOut, contactedWithin]);

  const totalCustomers: number = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCustomers / pageSize));
  const pageStart = totalCustomers === 0 ? 0 : (page - 1) * pageSize + 1;
  const canAssignTask = auth.canEdit("products") || auth.canEdit("work_orders");


  const personas = useMemo(() => ["Retail/Wholesale Hybrid", "Mother of the Bride", "Prom/Graduation"], []);



  // The server pages complete identities; keep the same order after aggregation.
  const groupedCustomers = useMemo(
    () => sortCustomers(groupOverviewCustomers(visibleCustomers), sort),
    [visibleCustomers, customColumns, sort],
  );
  const pageEnd = Math.min((page - 1) * pageSize + groupedCustomers.length, totalCustomers);


  // Store records stay separate until an explicit shared identity is available.

  /* ── Overview render window ────────────────────────────────────────────────
     THE LAG. The page used to ask for 500 customers at once, and every row here paints ~15 cells,
     several of which are their own stateful control (communication menu, notes
     editors, task pickers). 500 rows was therefore ~7,500 cells and hundreds of
     live controls built on the first paint, then rebuilt on every filter
     keystroke — which is what made the sheet janky on live.

     Fixed with the SAME incremental window the Wholesale OOS queue already
     uses, rather than a new virtualisation dependency: render 40 rows, and grow
     by 40 whenever a sentinel row nears the viewport. No library added, no
     second pattern introduced, and the DOM stays small.

     Rows are still all fetched and all sorted/filtered — only PAINTING is
     deferred, so counts, sorting and search continue to see the whole page. */
  const OVERVIEW_WINDOW = 40;
  const [overviewLimit, setOverviewLimit] = useState(OVERVIEW_WINDOW);
  const overviewSentinelRef = useRef<HTMLTableRowElement | null>(null);

  useEffect(() => {
    setOverviewLimit(OVERVIEW_WINDOW);
  }, [searchQuery, store, persona, country, sort, groupedCustomers.length]);



  const pagedCustomers = useMemo(
    () => groupedCustomers.slice(0, overviewLimit),
    [groupedCustomers, overviewLimit],
  );
  const hasMoreOverview = pagedCustomers.length < groupedCustomers.length;

  useEffect(() => {
    if (!hasMoreOverview || typeof IntersectionObserver === "undefined") return;
    const node = overviewSentinelRef.current;
    if (!node) return;
    // 400px of lead-in so the next slice is already painted by the time the
    // reader gets there — growing the window at the moment it becomes visible
    // is what makes an infinite list feel like it stutters.
    const io = new IntersectionObserver(
      entries => { if (entries.some(e => e.isIntersecting)) setOverviewLimit(n => n + OVERVIEW_WINDOW); },
      { rootMargin: "400px 0px" },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [hasMoreOverview, pagedCustomers.length]);


  // Derive the expanded customer object for the popup modal
  const expandedCustomer = useMemo(() => {
    if (!expandedCustomerId) return null;
    return groupedCustomers.find((c, i) => {
      const rowKey = c._merged ? `merged-${c.customer_name}-${i}` : (c.id ?? `${c.store}-${c.customer_name}-${i}`);
      return rowKey === expandedCustomerId;
    }) || null;
  }, [expandedCustomerId, groupedCustomers]);

  /* The Whiteboard and the pushable Work Orders card still render the work
     list, so it is loaded whenever a customer is open rather than on a tab
     that no longer shows it. */
  useEffect(() => {
    if (expandedCustomer?.customer_name) {
      loadCustomerWorkOrders(expandedCustomer.customer_name);
    }
  }, [expandedCustomer?.customer_name, loadCustomerWorkOrders]);

  useEffect(() => {
    if (!expandedCustomer) return;
    const requests: {
      key: string;
      store: string;
      orderName: string;
      products: { title?: string; sku?: string; variant_title?: string; product_id?: string | number | null; variant_id?: string | number | null }[];
    }[] = [];
    topOrders(expandedCustomer).forEach((order: any) => {
      const products = Array.isArray(order?.products) ? order.products : [];
      const storeCode = String(order?._store || expandedCustomer.store || "").trim().toUpperCase();
      const hasUnknownStyle = products.some((p: any) => extractCustomerStyleFromSkuOrTitle(p?.sku, p?.title) === "Unknown Style");
      const shouldResolveIaStyles = storeCode === "IA" && products.some((p: any) => p?.product_id || p?.variant_id || p?.title);
      if (!hasUnknownStyle && !shouldResolveIaStyles) return;
      const orderName = String(order?.order_name || "").trim();
      if (!storeCode || !orderName) return;
      const key = customerOrderStyleHintKey(storeCode, orderName);
      if (styleHintRequestsRef.current.has(key) || shopifyStyleHints[key]) return;
      styleHintRequestsRef.current.add(key);
      requests.push({
        key,
        store: storeCode,
        orderName,
        products: products.map((p: any) => ({
          title: p?.title,
          sku: p?.sku,
          variant_title: p?.variant_title,
          product_id: p?.product_id,
          variant_id: p?.variant_id,
        })),
      });
    });
    if (requests.length === 0) return;

    let cancelled = false;
    requests.forEach(async ({ key, store, orderName, products }) => {
      try {
        const res = await api.customerMaster.resolveOrderStyleHints(store, orderName, products);
        const hints: Record<string, string> = {};
        (res.products || []).forEach((product) => {
          const style = product.style || extractCustomerStyleFromSkuOrTitle(product.sku, product.title);
          if (style && style !== "Unknown Style" && isCustomerStyleCandidate(style)) {
            hints[customerProductStyleHintKey(product.title)] = style;
          }
        });
        if (!cancelled && Object.keys(hints).length > 0) {
          setShopifyStyleHints(prev => ({ ...prev, [key]: { ...(prev[key] || {}), ...hints } }));
        }
      } catch (error) {
        styleHintRequestsRef.current.delete(key);
        console.warn("Failed to resolve customer order style", store, orderName, error);
      }
    });

    return () => { cancelled = true; };
  }, [expandedCustomer, shopifyStyleHints]);
  const expandedCustomerNameForNote = expandedCustomer?.customer_name?.trim() || "";
  useEffect(() => {
    setPrivateNoteDraft(privateNotes[expandedCustomerNameForNote] ?? "");
    setAgentNoteDraft(expandedCustomer?.agent_notes ?? "");
    setEditingCustomerDetails(false);
    setSavingCustomerDetails(false);
    setSavingCustomerLinks(false);
    setCustomerLinksDraft(parseCustomerLinks(expandedCustomer?.customer_links));
    setExtraDetailsDraft(parseExtraDetails(expandedCustomer?.customer_links));
    setCustomFieldsDraft(parseCustomFields(expandedCustomer?.customer_links));
    setCustomerDetailsDraft({
      customer_company: expandedCustomer?.customer_company || "",
      customer_email: expandedCustomer?.customer_email || "",
      customer_phone: expandedCustomer?.customer_phone || "",
      /* NOT `|| displayCountry(...)`. That fallback is a GUESS parsed out of the
         address; seeding the input with it meant pressing Save wrote the guess
         into the column as though a human had typed it. The derived value is
         still SHOWN (as a placeholder) but only a real edit is ever stored. */
      customer_country: expandedCustomer?.customer_country || "",
      customer_since_override: expandedCustomer?.customer_since_override || "",
      customer_address: expandedCustomer?.customer_address || "",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedCustomerId, expandedCustomerNameForNote]);

  const startEditingCustomerDetails = (customer: any) => {
    if (!canEditCustomerDetails) {
      triggerToast("Insufficient permissions to edit customer details", "warning", "Access Denied");
      return;
    }
    const initial = { ...parseExtraDetails(customer.customer_links) };
    for (const field of customerExtraFieldDefs(customer)) {
      if (field.extraKey && initial[field.extraKey] === undefined) {
        initial[field.extraKey] = String(field.value || "");
      }
    }
    extraDetailsInitial.current = initial;
    setExtraDetailsDraft(initial);
    setCustomerDetailsDraft({
      customer_company: customer?.customer_company || "",
      customer_email: customer?.customer_email || "",
      customer_phone: customer?.customer_phone || "",
      /* NOT `|| displayCountry(...)`. That fallback is a GUESS parsed out of the
         address; seeding the input with it meant pressing Save wrote the guess
         into the column as though a human had typed it. The derived value is
         still SHOWN (as a placeholder) but only a real edit is ever stored. */
      customer_country: customer?.customer_country || "",
      customer_since_override: customer?.customer_since_override || "",
      customer_address: customer?.customer_address || "",
    });
    setEditingCustomerDetails(true);
  };

  const cancelEditingCustomerDetails = () => {
    if (!expandedCustomer) return;
    /* The Extra Customer Details boxes are part of this form, so Cancel has to
       undo them as well. It did not, and a cancelled edit survived in the draft
       and was written by the NEXT save — a change somebody had explicitly
       backed out of, saved later without them touching it. */
    setExtraDetailsDraft(parseExtraDetails(expandedCustomer.customer_links));
    setCustomerLinksDraft(parseCustomerLinks(expandedCustomer.customer_links));
    setCustomerDetailsDraft({
      customer_company: expandedCustomer.customer_company || "",
      customer_email: expandedCustomer.customer_email || "",
      customer_phone: expandedCustomer.customer_phone || "",
      /* NOT `|| displayCountry(...)`. That fallback is a GUESS parsed out of the
         address; seeding the input with it meant pressing Save wrote the guess
         into the column as though a human had typed it. The derived value is
         still SHOWN (as a placeholder) but only a real edit is ever stored. */
      customer_country: expandedCustomer.customer_country || "",
      customer_since_override: expandedCustomer.customer_since_override || "",
      customer_address: expandedCustomer.customer_address || "",
    });
    setEditingCustomerDetails(false);
  };

  const saveCustomerDetails = async () => {
    if (!expandedCustomer?.customer_name || savingCustomerDetails) return;
    if (!canEditCustomerDetails) {
      triggerToast("Insufficient permissions to edit customer details", "warning", "Access Denied");
      return;
    }
    setSavingCustomerDetails(true);
    try {
      /* ── Only the fields somebody changed ─────────────────────────────
         These values are now stored as overrides the sync never touches (see
         the `/details` route). Posting every field, as this used to, turned
         each untouched box into a permanent copy of whatever it happened to
         show — including values the Shopify tables filled in — and froze the
         customer against every future sync. A field is sent only when its
         draft differs from what the box was showing when Edit was pressed. */
      const detailKeys = [
        "customer_company", "customer_email", "customer_phone",
        "customer_country", "customer_address", "customer_since_override",
      ] as const;
      const patch = Object.fromEntries(
        detailKeys
          .filter(key => customerDetailsDraft[key].trim() !== String(expandedCustomer[key] || "").trim())
          .map(key => [key, customerDetailsDraft[key].trim()]),
      );
      if (Object.keys(patch).length) {
        await api.customerMaster.updateDetails({
          customer_name: expandedCustomer.customer_name,
          customer_ids: customerRowIds(expandedCustomer),
          ...patch,
        });
      }
      /* The Extra Customer Details boxes live in `customer_links`, not in a
         `customer_master` column — so one press of Save writes both. Sent
         together and awaited together: a details save that succeeded while the
         extras failed would leave the section half-saved with nothing on screen
         to say which half. */
      /* ── Only real CHANGES are stored ─────────────────────────────────
         Pressing Edit seeds every box with what it is showing, which for an
         untouched box is the sheet's own value. Saving all of that back wrote a
         "correction" for every field on the card — and a correction always
         wins, so the next sheet sync could no longer improve any of them. One
         press of Edit → Save quietly froze the whole customer.

         So a value identical to what the sheet currently says is NOT stored. It
         stays absent, which is what keeps the box following the sheet. */
      const sheetValues = new Map<string, string>([
        ...Object.entries(directoryDetails?.business || {}),
        ...Object.entries(directoryDetails?.links || {}),
        ...(directoryDetails?.input_address ? [["input_address", directoryDetails.input_address] as [string, string]] : []),
        ...(directoryForCustomer(expandedCustomer, directoryDetails)?.recipient?.facts || []).map(fact => [fact.key, fact.value] as [string, string]),
      ] as [string, string][]);
      const storedExtras = parseExtraDetails(expandedCustomer.customer_links);
      const extras = extraDetailsAfterEdit(
        extraDetailsDraft, extraDetailsInitial.current, storedExtras, sheetValues,
      );
      const storedLinks = parseCustomerLinks(expandedCustomer.customer_links);
      const linkPatch = Object.fromEntries(
        Object.entries(customerLinksDraft).filter(([key, value]) =>
          value !== storedLinks[key as keyof CustomerLinksDraft]),
      );
      const extrasChanged = JSON.stringify(extras) !== JSON.stringify(storedExtras);
      if (Object.keys(linkPatch).length || extrasChanged) {
        await api.customerMaster.updateLinks({
          customer_name: expandedCustomer.customer_name,
          customer_ids: customerRowIds(expandedCustomer),
          ...linkPatch,
          ...(extrasChanged ? { extra_details: extras } : {}),
        });
      }
      // Reload effective values after clearing overrides (including Shopify fallbacks).
      await load();
      setEditingCustomerDetails(false);
      triggerToast("Customer details saved", "success");
    } catch (err) {
      console.error("Failed to save customer details", err);
      triggerToast("Failed to save customer details. Please try again.", "error");
    } finally {
      setSavingCustomerDetails(false);
    }
  };

  function toggleSort(key: CustomerSortKey) {
    setPage(1);
    setSort(prev => nextCustomerSort(prev, key));
  }

  function toggleGraphStyleSort(key: "spend" | "quantity") {
    setGraphStyleSort(prev => {
      if (prev.key === key) return { key, dir: prev.dir === "desc" ? "asc" : "desc" };
      return { key, dir: "desc" };
    });
  }
  function revenueDaily(c: any): any[] {
    if (Array.isArray(c?.shopify_revenue_daily)) return c.shopify_revenue_daily;
    try {
      const parsed = JSON.parse(c?.shopify_revenue_daily || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function topOrders(c: any): any[] {
    const key = customerHistoryKey(c);
    const loaded = fullOrders;
    /* The open customer's fully-fetched history still wins, and is never
       cached — it is one row and it changes on its own schedule. */
    if (key && loaded && loaded.key === key) return loaded.orders;
    if (!c || typeof c !== "object") return parseTopOrdersValue(c?.shopify_top_orders);
    const hit = TOP_ORDERS_CACHE.get(c);
    if (hit) return hit;
    const parsed = parseTopOrdersValue(c.shopify_top_orders);
    TOP_ORDERS_CACHE.set(c, parsed);
    return parsed;
  }

  /* Pull the open customer's full order history once. Kept out of the list
     payload on purpose — see `slim` on the list call. */
  const expandedHistoryKey = customerHistoryKey(expandedCustomer);
  useEffect(() => {
    if (!expandedCustomer?.customer_name) { setFullOrders(null); return; }
    const key = expandedHistoryKey;
    setFullOrders(null);
    let cancelled = false;
    api.customerMaster.customerOrders(String(expandedCustomer.customer_name).trim(), customerRowIds(expandedCustomer))
      .then(res => { if (!cancelled) setFullOrders({ key, orders: res.orders || [] }); })
      .catch(() => { /* the slim top order the row already carries still shows */ });
    return () => { cancelled = true; };
  }, [expandedHistoryKey]);

  /* Order Details is its own fetch, not a slice of `fullOrders`. The shape it
     needs — line items flattened, refunds joined, money rolled up — is built
     by the backend, so re-deriving it here from the raw blob would duplicate
     that logic in a component that also has to lay it out.
   *
   * It must open INSTANTLY, so three things stack:
   *   1. PREFETCH — the request fires when the popup opens, not when the tab
   *      is clicked, and rides alongside the existing `/orders` call. By the
   *      time anyone reaches for the tab the answer is usually already here,
   *      so the click renders synchronously.
   *   2. SESSION CACHE — a module-level Map keyed by customer, so reopening a
   *      customer (or closing and returning) is a render, not a round trip.
   *      It is module-level rather than state on purpose: it must survive this
   *      component unmounting when the user navigates away and back.
   *   3. IN-FLIGHT DEDUPE — the same Map holds the pending promise, so the
   *      prefetch and a fast tab click share one request instead of racing
   *      and firing two.
   * The server adds a fourth layer with its own 300s Redis TTL. */
  /* The live value of "who is open", readable from inside an async callback.
     Reading `expandedCustomer` there would close over the value at request
     time and could not tell that the popup has since moved on. */
  const expandedCustomerRef = useRef<string>("");
  useEffect(() => {
    expandedCustomerRef.current = expandedHistoryKey;
  }, [expandedHistoryKey]);

  /* Which folds are open is a per-customer fact, so it must not survive into
     the next one: an order key from the previous customer matches nothing here,
     and a style fold left open would open a different style's row. */
  useEffect(() => {
    setExpandedOrderKeys(new Set());
    setExpandedStyleKeys(new Set());
    setOrderCardSort(null);
  }, [expandedHistoryKey]);

  /* Full-size product view. Thumbnails are 36px — enough to recognise a dress,
     not to judge it — so a click opens the real image rather than relying on a
     hover zoom that was both fiddly and clipped by its own scroll container. */
  /* Two ways to read the same history. Orders answers "when did they buy and
     for how much"; Styles answers "what did they buy". The tab used to be
     style-only, then order-only — both were asked for, so both are here behind
     one toggle instead of one replacing the other. */
  const [graphMode, setGraphMode] = useState<"orders" | "styles">("orders");
  /* Styles-bought sheet controls. Order is what the sheet is read for first
     ("what did they buy lately"), so it leads and defaults to Latest; the date
     range narrows to a span of interest and is empty — meaning no narrowing —
     until someone sets it. */
  const [styleSheetSort, setStyleSheetSort] = useState<"latest" | "oldest" | "units">("latest");
  /* Clicking a Style Bought header sorts by that column: the first click gives
     the "most" end (highest price, most units, latest date; A→Z for Style), the
     second reverses it. It overrides the dropdown's order while set; picking an
     order in the dropdown clears it, so the two can never disagree. */
  const [styleColSort, setStyleColSort] = useState<{ key: "style" | "stock" | "date" | "price" | "qty"; dir: "asc" | "desc" } | null>(null);
  /* One chosen order date, "" meaning all of them. A from/to pair asked people
     to know the dates before they could filter by them; the dropdown lists the
     days this customer actually ordered on, so every option returns rows. */
  const [styleSheetDay, setStyleSheetDay] = useState("");

  /* ── Drafted orders ────────────────────────────────────────────
     A paid wholesale draft reaches Shopify as ONE custom line — "Draft Order
     D735", quantity 1, at the full total — so the sheet can only describe 47
     garments as a single $3,213 dress. Clicking the draft opens the whole
     order in its own dialog instead.

     Keyed `STORE::REF::ORDER` because a reference is unique only within a
     store AND one draft is often paid by more than one order (a deposit and a
     balance), each with its own payment history. */
  const [draftModal, setDraftModal] = useState<{ store: string; ref: string; orderName: string } | null>(null);
  const [draftPayloads, setDraftPayloads] = useState<Record<string, DraftModalState>>({});
  /* Requested keys, tracked outside state on purpose. React 18 invokes a state
     updater twice in development, so guarding the fetch inside `setState` would
     fire two requests per click. A ref is checked once, synchronously. */
  const draftRequested = useRef<Set<string>>(new Set());

  const draftKeyOf = useCallback(
    (store: string, ref: string, orderName: string) => `${store}::${ref}::${orderName || ""}`,
    [],
  );

  const loadDraft = useCallback((store: string, ref: string, orderName: string, force = false) => {
    if (!store || !ref) return;
    const key = `${store}::${ref}::${orderName || ""}`;
    if (!force && draftRequested.current.has(key)) return;
    draftRequested.current.add(key);
    setDraftPayloads(prev => ({ ...prev, [key]: { loading: true, error: "", data: null } }));
    api.customerMaster.draftOrder(store, ref, orderName)
      .then(data => setDraftPayloads(prev => ({ ...prev, [key]: { loading: false, error: "", data } })))
      .catch((err: any) => {
        draftRequested.current.delete(key);
        setDraftPayloads(prev => ({
          ...prev,
          [key]: { loading: false, error: String(err?.message || err || "Could not load this draft."), data: null },
        }));
      });
  }, []);

  /* ── Drafted items open INSIDE the sheet ───────────────────
     A drafted order used to open a dialog carrying items, payments, refunds
     and shipping. The director's call: the pieces are what the Styles Bought
     sheet is FOR, so they belong in it — as rows, in the sheet's own columns —
     and the payment and shipping histories are not wanted here at all.

     So this is an expansion, not a navigation: the draft row unfolds in place
     and its garments appear underneath it in the same six columns, which is
     also why nothing is lost by dropping the dialog — every column the dialog
     showed for an ITEM already exists on this sheet. */
  const [expandedDrafts, setExpandedDrafts] = useState<Set<string>>(new Set());

  const toggleDraftRow = useCallback((store: string, ref: string, orderName: string) => {
    if (!store || !ref) return;
    const key = `${store}::${ref}::${orderName || ""}`;
    setExpandedDrafts(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    /* Fetched on FIRST open only — `loadDraft` keeps its own requested-set, so
       collapsing and reopening costs nothing. */
    loadDraft(store, ref, orderName);
  }, [loadDraft]);

  /* Warm every draft this customer has the moment their popup opens. The
     endpoint answers from `app.db` alone and returns index entries for drafts
     it has not cached yet, warming those server-side — so by the time anyone
     clicks one it is normally already on disk and the dialog paints with no
     request at all. */
  useEffect(() => {
    const name = String(expandedCustomer?.customer_name || "").trim();
    if (!name) return;
    let cancelled = false;
    api.customerMaster.draftOrders(name, customerRowIds(expandedCustomer))
      .then(res => {
        if (cancelled) return;
        setDraftPayloads(prev => {
          const next = { ...prev };
          (res.drafts || []).forEach(entry => {
            if (!entry?.draft) return;   // index-only: still warming server-side
            const key = `${entry.store}::${entry.draft_ref}::${entry.order_name || ""}`;
            next[key] = { loading: false, error: "", data: entry };
            draftRequested.current.add(key);
          });
          return next;
        });
      })
      .catch(() => { /* a cold prefetch is not an error; the click will fetch */ });
    return () => { cancelled = true; };
  }, [expandedHistoryKey]);

  /* Thumbnails were loading the FULL product photo and letting the browser
     scale it to 56px. A Shopify dress shot is routinely 1-2 MB, so a single
     order with thirty lines pulled tens of megabytes to render a strip of
     postage stamps — which is why the images felt slow.

     Shopify's CDN resizes on demand via `&width=`, so asking for the size we
     actually draw turns each thumbnail into a few KB. Requested at 2x the CSS
     size so it stays sharp on retina. Non-Shopify URLs pass through untouched,
     and the LIGHTBOX always uses the original, because that is the one place
     the full-resolution image is the point. */
  const thumbUrl = useCallback((url: string | null | undefined, cssPx: number) => {
    const raw = String(url || "");
    if (!raw || !/cdn\.shopify\.com/i.test(raw)) return raw;
    if (/[?&]width=/i.test(raw)) return raw;
    return `${raw}${raw.includes("?") ? "&" : "?"}width=${Math.round(cssPx * 2)}`;
  }, []);

  const [imagePeek, setImagePeek] = useState<ImagePeek | null>(null);
  const [lightbox, setLightbox] = useState<CustomerImage | null>(null);
  const closeImagePeek = useCallback(() => setImagePeek(null), []);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const showImagePeek = useCallback((src: string, element: HTMLElement) => {
    setImagePeek({ src, anchor: element.getBoundingClientRect() });
  }, []);
  useEffect(() => {
    setImagePeek(null);
    setLightbox(null);
  }, [expandedCustomerId, modalTab, tab]);

  /* ── The order drill-down's own state ──────────────────────────────────
     Restored with the nested Order Details view. The flat sheet that replaced
     it in the 14 Sep rewrite needed none of this — it had no levels to open —
     so it went with it, and comes back with it.

     Which order cards are expanded. Collapsed by DEFAULT: a customer with 21
     orders and 518 items rendered every line at once, which is thousands of
     table rows the reader has to scroll past to reach the order they wanted.
     A Set of keys rather than a flag per order, so the state does not have to
     be rebuilt when the order list changes. */
  const [expandedOrderKeys, setExpandedOrderKeys] = useState<Set<string>>(new Set());
  /* The INNER level of the drill-down. An order is opened, and inside it each
     style stays collapsed until asked for — a 24-item wholesale order was 24
     near-identical rows differing only by size, which is a list to scroll past
     rather than read. Keyed `${orderKey}::${style}` so two orders containing
     the same style expand independently. */
  /* How the order cards are ordered. Null means the server's own order, which
     is newest first — the right default for "what happened lately".

     One piece of state for the whole list, not one per column: two columns
     sorted at once is not a thing a table can do, and modelling it as if it
     were is how sort state ends up contradicting what is on screen. */
  const [orderCardSort, setOrderCardSort] = useState<
    { key: "order" | "date" | "qty" | "price"; dir: "asc" | "desc" } | null
  >(null);
  const [expandedStyleKeys, setExpandedStyleKeys] = useState<Set<string>>(new Set());
  const toggleStyleExpanded = useCallback((key: string) => {
    setExpandedStyleKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  const toggleOrderExpanded = useCallback((key: string) => {
    setExpandedOrderKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  const [orderDetails, setOrderDetails] = useState<CustomerOrderDetailsResponse | null>(null);
  /* What the Faire enrichment sheet knows about the open customer. Null for
     every account the sheet has never covered, which is most of them — the
     cards draw nothing in that case rather than an empty box. */
  const [directoryDetails, setDirectoryDetails] = useState<CustomerDirectoryDetails | null>(null);
  const [orderDetailsState, setOrderDetailsState] = useState<"idle" | "loading" | "error">("idle");

  const loadOrderDetails = useCallback((customer: any) => {
    const key = String(customer?.customer_name || "").trim();
    const cacheKey = customerHistoryKey(customer);
    if (!key || !cacheKey) return;

    const cached = cachedOrderDetails(cacheKey);
    if (cached && !(cached instanceof Promise)) {
      /* Synchronous hit — set straight from cache so the tab paints on the
         same frame as the click, with no loading state in between. */
      setOrderDetails(cached);
      setOrderDetailsState("idle");
      return;
    }

    const pending = cached instanceof Promise
      ? cached
      : (() => {
        const request = api.customerMaster.orderDetails(key, customerRowIds(customer))
          .then(res => {
            ORDER_DETAILS_CACHE.set(cacheKey, res);
            ORDER_DETAILS_EXPIRES.set(cacheKey, Date.now() + 300_000);
            return res;
          })
          .catch(err => { ORDER_DETAILS_CACHE.delete(cacheKey); throw err; });
        if (ORDER_DETAILS_CACHE.size >= 100) {
          const oldest = ORDER_DETAILS_CACHE.keys().next().value;
          if (oldest !== undefined) {
            ORDER_DETAILS_CACHE.delete(oldest);
            ORDER_DETAILS_EXPIRES.delete(oldest);
          }
        }
        ORDER_DETAILS_CACHE.set(cacheKey, request);
        return request;
      })();

    setOrderDetailsState(prev => (prev === "idle" ? "loading" : prev));
    pending
      .then(res => {
        /* The popup may have moved on while this was in flight — never let a
           late response paint one customer's orders under another's name. */
        if (expandedCustomerRef.current !== cacheKey) return;
        setOrderDetails(res);
        setOrderDetailsState("idle");
      })
      .catch(() => {
        if (expandedCustomerRef.current !== cacheKey) return;
        setOrderDetailsState("error");
      });
  }, []);

  /* One small read per customer, alongside the order history. Deliberately not
     folded into the customer list: it would be ~3,400 rows of enrichment carried
     on every page of a list where only one customer is ever open.

     THE STORE IS SENT WITH THE NAME, and that is not a refinement. Four stores
     have directory sheets now, and names collide across them — 114 of KOS's 432
     customers share a name with a different person in WDO. Looking up on the
     name alone would hand back whichever row was found first and hang a
     stranger's storefront, phone number and Instagram on somebody's card. The
     list row already carries `store`, so this costs nothing to get right.

     A failure here is silent on purpose. The enrichment is extra context, not
     the page — a sheet that cannot be reached must not put an error banner over
     a customer's orders and notes. */
  useEffect(() => {
    const name = String(expandedCustomer?.customer_name || "").trim();
    const store = String(expandedCustomer?.store || "").trim();
    if (!name) {
      setDirectoryDetails(null);
      return;
    }
    /* Every customer_master row behind this W List row: a merged customer is
       one row per store, and each store's directory must be checked against
       its own row. Sending only the primary id is what made every multi-store
       customer fail the identity check. */
    const ids = customerRowIds(expandedCustomer);
    let live = true;
    setDirectoryDetails(null);
    api.customerDirectory
      .get(name, store, ids)
      .then(res => { if (live) setDirectoryDetails(res.details ?? null); })
      .catch(() => { if (live) setDirectoryDetails(null); });
    return () => { live = false; };
  }, [expandedCustomer?.id, expandedCustomer?.customer_name, expandedCustomer?.store]);

  /* The Faire sheet used to be ADOPTED into the Link fields here — its
     Instagram, website, Facebook and TikTok written onto the record the moment
     the popup opened. That is gone: the sheet's values are their own boxes in
     Extra Customer Details now, seeded from the sheet and corrected by hand,
     and nothing writes to a customer's record without somebody pressing Save. */

  /* Prefetch on open, and serve instantly from cache when we already have it. */
  useEffect(() => {
    const key = String(expandedCustomer?.customer_name || "").trim();
    if (!key) {
      setOrderDetails(null);
      setOrderDetailsState("idle");
      return;
    }
    const cached = cachedOrderDetails(expandedHistoryKey);
    if (cached && !(cached instanceof Promise)) {
      setOrderDetails(cached);
      setOrderDetailsState("idle");
    } else {
      /* A different customer invalidates outright — showing one person's
         orders under another's name for even one frame is worse than a
         spinner. */
      setOrderDetails(null);
      setOrderDetailsState("loading");
    }
    loadOrderDetails(expandedCustomer);
  }, [expandedHistoryKey, loadOrderDetails]);

  const topOrdersContainStyle = useCallback((customer: any, style: string) => {
    const needle = style.trim().toLowerCase();
    if (!needle) return false;
    const pattern = new RegExp(`(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
    return topOrders(customer).some((order: any) => {
      const orderText = [
        order.order_name,
        order.created_at,
        order.financial_status,
        ...(order.products || []).flatMap((product: any) => [
          product.title,
          product.variant_title,
          product.sku,
        ]),
      ].join(" ");
      return pattern.test(orderText);
    });
  }, []);

  useEffect(() => {
    const style = deepSearchStyle.trim();
    if (!canViewCustomerDetails || !style || loading || groupedCustomers.length === 0) return;
    if (deepSearchOpenedRef.current === style.toLowerCase()) return;
    const matchIndex = groupedCustomers.findIndex(customer => topOrdersContainStyle(customer, style));
    if (matchIndex < 0) return;
    const customer = groupedCustomers[matchIndex];
    const rowKey = customer._merged
      ? `merged-${customer.customer_name}-${matchIndex}`
      : (customer.id ?? `${customer.store}-${customer.customer_name}-${matchIndex}`);
    setExpandedCustomerId(rowKey);
    setModalTab("overview");
    deepSearchOpenedRef.current = style.toLowerCase();
    window.setTimeout(() => setExpandedStyleTitle(style.toUpperCase()), 0);
  }, [canViewCustomerDetails, deepSearchStyle, groupedCustomers, loading, topOrdersContainStyle]);

  const getDailyDataForStore = useCallback((customer: any, storeFilter: string) => {
    if (!customer) return [];
    if (!customer._merged) {
      return revenueDaily(customer);
    }
    const dailyMap = new Map<string, { date: string; revenue: number; orders: number }>();
    const rowsToProcess = storeFilter === "all"
      ? customer._rows
      : customer._rows.filter((r: any) => r.store === storeFilter);

    rowsToProcess.forEach((row: any) => {
      const rowDaily = revenueDaily(row);
      rowDaily.forEach(item => {
        if (item.date) {
          const existing = dailyMap.get(item.date);
          if (existing) {
            existing.revenue += item.revenue || 0;
            existing.orders += item.orders || 0;
          } else {
            dailyMap.set(item.date, {
              date: item.date,
              revenue: item.revenue || 0,
              orders: item.orders || 0,
            });
          }
        }
      });
    });
    return Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, []);

  const get30DaysDailyData = useCallback((customer: any, storeFilter: string) => {
    const rawData = getDailyDataForStore(customer, storeFilter);
    const revenueMap = new Map<string, number>();
    rawData.forEach(item => {
      if (item.date) {
        revenueMap.set(item.date, (revenueMap.get(item.date) || 0) + (item.revenue || 0));
      }
    });

    const data30: { name: string; revenue: number }[] = [];
    const now = new Date();

    for (let i = 29; i >= 0; i--) {
      const d = new Date();
      d.setDate(now.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const label = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

      data30.push({
        name: label,
        revenue: Math.round(revenueMap.get(dateStr) || 0),
      });
    }

    return data30;
  }, [getDailyDataForStore]);

  const getMonthlyRevenueData = useCallback((customer: any, storeFilter: string) => {
    const rawData = getDailyDataForStore(customer, storeFilter);
    const monthlyMap = new Map<string, number>();

    const now = new Date();
    const monthsList: { monthKey: string; label: string }[] = [];

    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = d.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
      monthsList.push({ monthKey, label });
    }

    rawData.forEach(item => {
      if (item.date) {
        const monthKey = item.date.slice(0, 7);
        monthlyMap.set(monthKey, (monthlyMap.get(monthKey) || 0) + (item.revenue || 0));
      }
    });

    return monthsList.map(m => ({
      name: m.label,
      revenue: Math.round(monthlyMap.get(m.monthKey) || 0),
    }));
  }, [getDailyDataForStore]);



  const getYearlyRevenueData = useCallback((customer: any, storeFilter: string) => {
    const rawData = getDailyDataForStore(customer, storeFilter);
    const yearlyMap = new Map<string, number>();

    const now = new Date();
    const yearsList: { yearKey: string; label: string }[] = [];

    for (let i = 4; i >= 0; i--) {
      const year = String(now.getFullYear() - i);
      yearsList.push({ yearKey: year, label: year });
    }

    rawData.forEach(item => {
      if (item.date) {
        const yearKey = String(item.date).slice(0, 4);
        yearlyMap.set(yearKey, (yearlyMap.get(yearKey) || 0) + (item.revenue || 0));
      }
    });

    return yearsList.map(y => ({
      name: y.label,
      revenue: Math.round(yearlyMap.get(y.yearKey) || 0),
    }));
  }, [getDailyDataForStore]);
  const getOrderEventsForGraph = useCallback((customer: any, storeFilter: string, period: GraphPeriod, styleFilter: string = "all") => {
    const rowsToRead = customer?._merged && Array.isArray(customer._rows)
      ? (storeFilter === "all" ? customer._rows : customer._rows.filter((row: any) => row.store === storeFilter))
      : [customer];

    const now = new Date();
    now.setHours(23, 59, 59, 999);
    const startDate = new Date(now);
    const windowDays = GRAPH_PERIOD_DAYS[period];
    if (windowDays) {
      startDate.setDate(now.getDate() - (windowDays - 1));
      startDate.setHours(0, 0, 0, 0);
    } else if ((period === "1y" || period === "6m")) {
      startDate.setMonth(now.getMonth() - 11, 1);
      startDate.setHours(0, 0, 0, 0);
    } else {
      startDate.setFullYear(now.getFullYear() - 4, 0, 1);
      startDate.setHours(0, 0, 0, 0);
    }

    const events: { orderName: string; amount: number; date: string; bucket: string; store?: string }[] = [];

    rowsToRead.forEach((row: any) => {
      topOrders(row).forEach((order: any) => {
        const date = String(order.created_at || order.date || "").slice(0, 10);
        if (!date) return;
        const parsed = new Date(`${date}T00:00:00`);
        if (Number.isNaN(parsed.getTime())) return;
        if (parsed < startDate || parsed > now) return;

        const bucket = period === "5y" || period === "all"
          ? String(parsed.getFullYear())
          : (period === "1y" || period === "6m")
            ? parsed.toLocaleDateString("en-US", { month: "short", year: "2-digit" })
            : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });

        let amount = Number(order.revenue || order.total || order.amount || 0);
        if (styleFilter !== "all") {
          const orderStore = String(order?._store || row?.store || "").trim().toUpperCase();
          amount = Array.isArray(order.products)
            ? order.products.reduce((sum: number, product: any) => {
              const hintedStyle = shopifyStyleHints[customerOrderStyleHintKey(orderStore, order?.order_name)]?.[customerProductStyleHintKey(product?.title)];
              let styleKey = product?.style_number || hintedStyle || extractCustomerStyleFromSkuOrTitle(product?.sku || product?.variant_title, product?.title);
              if (styleKey === "Unknown Style") {
                styleKey = fallbackCustomerStyleLabel(product?.title);
              }
              if (styleKey !== styleFilter) return sum;
              return sum + ((Number(product?.quantity) || 0) * (Number(product?.price) || 0));
            }, 0)
            : 0;
          if (amount <= 0) return;
        }

        events.push({
          orderName: String(order.order_name || order.name || "Order"),
          amount,
          date,
          bucket,
          store: row?.store,
        });
      });
    });

    return events.sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);
  }, [shopifyStyleHints]);



  const leadHeaders = newCustomerLeads?.headers || [];
  const leadRows = newCustomerLeads?.rows || [];
  const leadCell = (value?: string) => {
    const clean = String(value || "").trim();
    return clean || <span className="text-dark-text3">-</span>;
  };
  const leadHeaderKey = (header: string) => header.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const getLeadValue = (lead: NewCustomerLead, header: string) => String(lead.raw?.[header] || "").trim();
  const findLeadHeader = (wanted: string) => leadHeaders.find(header => leadHeaderKey(header) === leadHeaderKey(wanted)) || wanted;
  const leadPrimaryHeaderNames = ["Store", "First Name", "Last Name", "Email", "Phone", "Country", "Contacted", "language", "Notes"];
  const leadPrimaryHeaders = leadPrimaryHeaderNames.map(findLeadHeader);
  const leadPrimaryHeaderKeys = new Set(leadPrimaryHeaders.map(leadHeaderKey));
  const leadExtraVisibleHeaders = leadHeaders.filter(header => leadSessionVisibleHeaderKeys.includes(leadHeaderKey(header)) && !leadPrimaryHeaderKeys.has(leadHeaderKey(header)));
  const leadDefaultHeaders = [...leadPrimaryHeaders, ...leadExtraVisibleHeaders];
  const leadAvailableHeaders = [...leadPrimaryHeaders, ...leadHeaders.filter(header => !leadPrimaryHeaderKeys.has(leadHeaderKey(header)))];
  const leadColumnKey = (header: string) => `header:${header}`;
  const leadColumnDefaults: Record<string, boolean> = {
    row: true,
    ...Object.fromEntries(leadAvailableHeaders.map(header => [leadColumnKey(header), leadDefaultHeaders.includes(header)])),
  };
  const isLeadColumnVisible = (key: string) => leadColumnVisibility[key] ?? leadColumnDefaults[key] ?? false;
  const leadVisibleHeaders = leadAvailableHeaders.filter(header => isLeadColumnVisible(leadColumnKey(header)));
  const leadDetailHeaders = leadHeaders.filter(header => !leadPrimaryHeaderKeys.has(leadHeaderKey(header)));
  const leadFullName = (lead: NewCustomerLead | null) => {
    if (!lead) return "Lead";
    const first = getLeadValue(lead, findLeadHeader("First Name"));
    const last = getLeadValue(lead, findLeadHeader("Last Name"));
    return [first, last].filter(Boolean).join(" ") || getLeadValue(lead, findLeadHeader("Email")) || `Lead row ${lead.sheet_row}`;
  };
  const leadWorkItemId = (lead: NewCustomerLead | null) => lead ? `New Customer Lead: ${leadFullName(lead)}` : "New Customer Lead";
  const leadWorkDescription = (lead: NewCustomerLead | null) => {
    if (!lead) return "Create a customer lead task.";
    const lines = leadDefaultHeaders.map(header => `${header}: ${getLeadValue(lead, header) || "-"}`);
    return `Create a customer lead task for ${leadFullName(lead)}.\n${lines.join("\n")}`;
  };
  const leadNoteKey = (lead: NewCustomerLead | null, kind: "manager" | "agent") => lead ? `${leadWorkItemId(lead)}:${kind}` : "";
  const splitLeadLinks = (value: string) => String(value || "").split(/[\s,]+/).map(part => part.trim()).filter(part => /^https?:\/\//i.test(part));
  const renderLeadDetailValue = (header: string, value: string) => {
    const links = splitLeadLinks(value);
    if (links.length > 0 || leadHeaderKey(header).includes("order_link")) {
      if (links.length === 0) return <span className="text-dark-text3">-</span>;
      return (
        <div className="space-y-1">
          {links.map((link, idx) => (
            <a
              key={`${link}-${idx}`}
              href={link}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-full cursor-pointer items-center gap-1 break-all text-dark-accent underline underline-offset-2 transition-colors duration-150 hover:text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
            >
              <span>{link}</span>
              <ExternalLink size={11} className="shrink-0" />
            </a>
          ))}
        </div>
      );
    }
    return value || <span className="text-dark-text3">-</span>;
  };
  const leadColumnWeight = (header: string) => {
    const key = leadHeaderKey(header);
    if (key === "store") return 6;
    if (key === "first_name" || key === "last_name") return 9;
    if (key === "email" || key === "notes") return 16;
    if (key === "phone" || key === "country") return 11;
    if (key === "contacted" || key === "language") return 9;
    return 10;
  };
  const leadTableWeight = leadVisibleHeaders.reduce((total, header) => total + leadColumnWeight(header), isLeadColumnVisible("row") ? 4 : 0);
  const leadColumnTone = (header: string) => {
    const key = leadHeaderKey(header);
    if (key === "store" || key === "email") return "blue";
    if (key === "first_name" || key === "last_name" || key === "phone") return "teal";
    if (key === "country") return "green";
    if (key === "contacted") return "terracotta";
    return "gold";
  };
  /* The Overview's header tones, by what a column MEANS — so a Leads header
     wears exactly the plate the same kind of column wears on Overview. */
  const leadHeadTone = (header: string): HeadTone => {
    const key = leadHeaderKey(header);
    // Store's header is amber so it stands apart from its indigo store chips.
    if (key === "store") return "orders";
    if (key === "first_name" || key === "last_name") return "identity";
    if (key === "email" || key === "phone") return "comms";
    if (key === "country") return "place";
    if (key === "contacted") return "task";
    if (key === "language" || key === "notes") return "notes";
    return "neutral";
  };
  const activeTableColumns: { key: string; label: string; tone: HeadTone }[] = tab === "dashboard"
    ? CUSTOMER_COLUMNS
    : tab === "new_customer_leads"
      ? [{ key: "row", label: "Row", tone: "neutral" }, ...leadAvailableHeaders.map(header => ({
        key: leadColumnKey(header), label: leadHeaderKey(header) === "language" ? "Language" : header, tone: leadHeadTone(header),
      }))]
      : tab === "wholesale_oos"
        ? WHOLESALE_OOS_COLUMNS.map(column => ({ key: column.key, label: column.label, tone: "neutral" }))
        : [];
  const activeColumnKeys = tab === "dashboard" ? allColumnKeys : activeTableColumns.map(column => column.key);
  const isActiveColumnVisible = (key: string) => tab === "dashboard" ? isColumnVisible(key)
    : tab === "new_customer_leads" ? isLeadColumnVisible(key) : oosColumnVisibility[key] !== false;
  const toggleActiveColumn = (key: string) => {
    if (tab === "dashboard") toggleColumn(key);
    else if (tab === "new_customer_leads") {
      setLeadColumnVisibility(previous => toggleColumnVisibility(previous, activeColumnKeys, key, leadColumnDefaults));
    } else if (tab === "wholesale_oos") {
      setOosColumnVisibility(previous => toggleColumnVisibility(previous, activeColumnKeys, key));
    }
  };
  const resetActiveColumns = () => {
    if (tab === "dashboard") resetColumns();
    else if (tab === "new_customer_leads") setLeadColumnVisibility({});
    else if (tab === "wholesale_oos") setOosColumnVisibility({});
  };
  /* Icon and tone for a lead field, echoing the matching Customer Details
     tile (Email cyan, Phone emerald, Country rose, Company indigo…). */
  const leadFieldLook = (header: string): { icon: React.ReactNode; tone: string } => {
    const h = header.toLowerCase();
    if (h.includes("email")) return { icon: <Mail size={10} />, tone: "cyan" };
    if (h.includes("phone")) return { icon: <Phone size={10} />, tone: "emerald" };
    if (h.includes("country")) return { icon: <MapPin size={10} />, tone: "rose" };
    if (h.includes("company")) return { icon: <Building2 size={10} />, tone: "indigo" };
    if (h.includes("city")) return { icon: <MapPin size={10} />, tone: "sky" };
    if (h.includes("region") || h.includes("state") && !h.includes("status")) return { icon: <MapPin size={10} />, tone: "violet" };
    if (h.includes("postal") || h.includes("zip")) return { icon: <MapPin size={10} />, tone: "amber" };
    if (h.includes("date")) return { icon: <Calendar size={10} />, tone: "amber" };
    if (h.includes("status")) return { icon: <Check size={10} />, tone: "emerald" };
    if (h.includes("order count")) return { icon: <Package size={10} />, tone: "indigo" };
    if (h.includes("link")) return { icon: <ExternalLink size={10} />, tone: "cyan" };
    return { icon: <FileText size={10} />, tone: "sky" };
  };
  const openLead = (lead: NewCustomerLead) => {
    if (!canUseWl("can_feature_wl_lead_popup")) {
      triggerToast("You don't have access to lead details", "warning", "Access Denied");
      return;
    }
    setSelectedLead(lead);
    setLeadModalTab("overview");
    setShowLeadWorkPanel(false);
  };
  const updateLeadCellLocal = (sheetRow: number, header: string, value: string) => {
    setNewCustomerLeads(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map(row => row.sheet_row === sheetRow ? { ...row, raw: { ...(row.raw || {}), [header]: value } } : row),
      };
    });
    setSelectedLead(prev => prev && prev.sheet_row === sheetRow ? { ...prev, raw: { ...(prev.raw || {}), [header]: value } } : prev);
  };

  const saveLeadCell = async (lead: NewCustomerLead, header: string, value: string) => {
    const nextValue = value.trim();
    const previousValue = getLeadValue(lead, header);
    if (nextValue === previousValue) return;

    const cellKey = `${lead.sheet_row}:${header}`;
    setLeadGridError("");
    setSavingLeadCellKey(cellKey);
    updateLeadCellLocal(lead.sheet_row, header, nextValue);
    try {
      await api.customerMaster.updateNewCustomerLeadCell({ sheet_row: lead.sheet_row, header, value: nextValue });
    } catch (err: any) {
      updateLeadCellLocal(lead.sheet_row, header, previousValue);
      setLeadGridError(err?.message || "Failed to update lead cell.");
    } finally {
      setSavingLeadCellKey(current => current === cellKey ? null : current);
    }
  };

  const addLeadRow = async () => {
    if (addingLeadRow) return;
    setLeadGridError("");
    setAddingLeadRow(true);
    try {
      const defaultStoreHeader = findLeadHeader("Store");
      await api.customerMaster.addNewCustomerLeadRow({ [defaultStoreHeader]: leadStore || "New" });
      await loadNewCustomerLeads(true);
    } catch (err: any) {
      setLeadGridError(err?.message || "Failed to add lead row.");
    } finally {
      setAddingLeadRow(false);
    }
  };

  const addLeadColumnByName = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setLeadGridError("");
    try {
      await api.customerMaster.addNewCustomerLeadColumn(trimmed);
      setLeadSessionVisibleHeaderKeys(prev => Array.from(new Set([...prev, leadHeaderKey(trimmed)])));
      setLeadColumnVisibility(prev => ({ ...prev, [leadColumnKey(trimmed)]: true }));
      await loadNewCustomerLeads(true);
    } catch (err: any) {
      setLeadGridError(err?.message || "Failed to add lead column.");
      throw err;
    }
  };

  const renderEditableLeadCell = (lead: NewCustomerLead, header: string) => {
    const value = getLeadValue(lead, header);
    const key = leadHeaderKey(header);
    const cellKey = `${lead.sheet_row}:${header}`;
    const saving = savingLeadCellKey === cellKey;
    const pillTone = LEAD_CELL_TONES[leadColumnTone(header)];
    const inputClassName = `lead-cell-input h-7 w-full min-w-0 rounded-md border px-2 text-center text-[11px] outline-none transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${key === "store" || key === "phone" ? "font-mono" : ""}`;

    if (!editingLeadRows || key === "first_name" || !canEditLeads) {
      if (!value || /^[-–—]$/.test(value)) return <span className="text-[11px] text-dark-text3">{value || "-"}</span>;
      /* Same as the Overview sheet: the store is its glass chip, everything
         else is plain text — colour lives in the headers, not in every cell. */
      if (key === "store") return <span className={STORE_CHIP}><span className="relative z-10">{value}</span></span>;
      /* The popup's field pill (`SECTION_TONE`), in a colour deliberately
         DIFFERENT from the column's header (director, 11 Sep), so a header
         never blends into the data under it. Header -> data:
         names violet->emerald, email teal->indigo, phone teal->orange,
         country sky->rose, contacted cyan->amber, language rose->sky,
         notes rose->violet. */
      const LEAD_PILL_TONE: Record<string, string> = {
        first_name: "emerald", last_name: "emerald",
        email: "indigo", phone: "orange", country: "rose",
        contacted: "amber", language: "sky", notes: "violet",
      };
      return (
        <span
          className={`inline-flex max-w-full items-center justify-center rounded-md border px-2.5 py-1 text-[11.5px] font-semibold ${key === "phone" ? "tabular-nums" : ""} ${SECTION_TONE[LEAD_PILL_TONE[key] ?? "sky"]
            }`}
          title={value}
        >
          <span className="truncate">{value}</span>
        </span>
      );
    }

    return (
      <input
        key={`${cellKey}:${value}`}
        defaultValue={value}
        placeholder="-"
        disabled={saving || !canEditLeads}
        data-lead-tone={pillTone}
        className={inputClassName}
        aria-label={`${header} for ${leadFullName(lead)}`}
        title={value || header}
        onClick={event => event.stopPropagation()}
        onBlur={(event) => saveLeadCell(lead, header, event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.value = value;
            event.currentTarget.blur();
          }
        }}
      />
    );
  };
  const storeHeader = leadHeaders.find(header => header.trim().toLowerCase() === "store") || "Store";
  const countryHeader = leadHeaders.find(header => header.trim().toLowerCase() === "country") || "Country";
  const leadStoreOptions = Array.from(new Set(leadRows.map(lead => getLeadValue(lead, storeHeader)).filter(Boolean))).sort();
  const leadCountryOptions = Array.from(new Set(leadRows.map(lead => getLeadValue(lead, countryHeader)).filter(Boolean))).sort();
  const filteredLeadRows = leadRows.filter(lead => {
    if (leadStore && getLeadValue(lead, storeHeader) !== leadStore) return false;
    if (leadCountry && getLeadValue(lead, countryHeader) !== leadCountry) return false;
    const q = leadSearch.trim().toLowerCase();
    if (!q) return true;
    return leadHeaders.some(header => getLeadValue(lead, header).toLowerCase().includes(q));
  });
  const leadTotalPages = Math.max(1, Math.ceil(filteredLeadRows.length / leadPageSize));
  const visibleLeadRows = filteredLeadRows.slice((leadPage - 1) * leadPageSize, leadPage * leadPageSize);
  useEffect(() => {
    setLeadPage(1);
  }, [leadSearch, leadStore, leadCountry, leadPageSize]);
  // Editing a cell or refreshing the sheet should keep the current page.
  useEffect(() => {
    setLeadPage(current => Math.min(current, leadTotalPages));
  }, [leadTotalPages]);

  useEffect(() => {
    if (selectedLead) loadLeadWorkOrders(selectedLead);
  }, [selectedLead, loadLeadWorkOrders]);

  /* ── the two Overview surfaces ────────────────────────────────
     One persisted record with two lists: `overview1` is the Whiteboard tab,
     `overview2` is the popup's own Overview. Shared with the Designer's hook
     because the shape — which component, where, how big — is the same problem
     and there is no reason for a second copy of it. */
  /* Section titles as spatial pills, per the company design system: a header
     is a labelled chip with its own tone, not flat uppercase text floating
     over a rule. One helper so every section on these tabs is the same object
     and a new section cannot invent its own header treatment. */
  const sectionTitlePill = (
    icon: React.ReactNode,
    label: string,
    tone: keyof typeof SECTION_TONE | string = "indigo",
  ) => (
    <span
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border px-3 py-1 text-[10px] font-bold uppercase tracking-wider shadow-sm ${SECTION_TONE[tone] ?? SECTION_TONE.indigo
        }`}
    >
      {icon}
      {label}
    </span>
  );

  /* Column headers must not look like the cells beneath them. The header pill
     and the data chip were both light-tinted, so a Colour header and a colour
     value were the same object at different sizes and the eye had nothing to
     latch the top of the table onto. Headers are now SOLID and ringed — one
     saturated treatment for the whole row — while the values keep the light
     tint. Same hue family, opposite weight: they read as a header band without
     introducing another colour language. */
  /* Headers keep the SAME light tint as the data chips. A previous attempt
     made them solid saturated blocks, which turned the header row into a strip
     of dark slabs — louder than anything it labelled. The separation is done
     with weight and a header band instead: wider tracking, a border, and an
     opaque bar behind the row. Colour stays a category cue, not a volume
     control. */
  /* `2025-03-19` is precise but hard to scan and wraps to two lines in a
     narrow column, which is what made the Analytics rows look ragged.
     `19 Mar 2025` reads at a glance and never wraps. Falls back to the raw
     string rather than printing "Invalid Date". */
  const prettyDate = (value: string | null | undefined) => {
    const raw = String(value || "").slice(0, 10);
    if (!raw) return "-";
    const parsed = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return raw;
    return parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  };

  /* Column headers as spatial pills — tinted per column, but ELEVATED rather
     than merely coloured. The data chips below are flat: a plain border and a
     wash of colour. A header adds an inset ring, a drop shadow and a stronger
     border, so it reads as a raised label sitting above the surface even when
     it shares its column's hue. That is the distinction the earlier all-grey
     version was reaching for and got by draining the colour instead.

     Fixed height and `whitespace-nowrap` keep every header on one line: a
     sortable label like "Spend ▼" was wrapping and making its cell taller than
     its neighbours. */
  const HEADER_TONE: Record<string, string> = {
    indigo: "border-indigo-300 bg-indigo-50 text-indigo-700 ring-indigo-500/15 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/10",
    sky: "border-sky-300 bg-sky-50 text-sky-700 ring-sky-500/15 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
    violet: "border-violet-300 bg-violet-50 text-violet-700 ring-violet-500/15 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
    emerald: "border-emerald-300 bg-emerald-50 text-emerald-700 ring-emerald-500/15 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/10",
    amber: "border-amber-300 bg-amber-50 text-amber-700 ring-amber-500/15 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
    rose: "border-rose-300 bg-rose-50 text-rose-700 ring-rose-500/15 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10",
    cyan: "border-cyan-300 bg-cyan-50 text-cyan-700 ring-cyan-500/15 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300 dark:ring-cyan-400/10",
    slate: "border-slate-300 bg-slate-100 text-slate-700 ring-slate-500/10 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  };
  const columnHeaderPill = (label: string, tone: string = "slate") => (
    <span
      className={`inline-flex h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-md border px-3 text-[9px] font-bold uppercase tracking-[0.09em] shadow-sm ring-1 ring-inset backdrop-blur-sm ${HEADER_TONE[tone] ?? HEADER_TONE.slate
        }`}
    >
      {label}
    </span>
  );
  /* The same pill, carrying a FIGURE instead of a heading. A totals row is a
     summary band like the header, not another row of data, so it is allowed the
     headings' palette — and taking each figure's tone from its own column is
     what ties the two ends of the sheet together. Normal tracking and
     `tabular-nums`, because letter-spacing meant for small caps pulls digits
     apart and stops the total from sitting square under its column. */
  const columnTotalPill = (value: string, tone: string = "slate") => (
    <span
      className={`inline-flex h-[24px] items-center justify-center whitespace-nowrap rounded-md border px-3 text-[11px] font-bold tabular-nums shadow-sm ring-1 ring-inset backdrop-blur-sm ${HEADER_TONE[tone] ?? HEADER_TONE.slate
        }`}
    >
      {value}
    </span>
  );

  /* ── The store a row belongs to ────────────────────────────────────────
     One hue per store, so a sheet mixing four of them is read by colour before
     it is read by letter — which is the whole reason this is a pill and not
     grey text under the order number.

     Drawn from HEADER_TONE rather than a palette of its own: the headings and
     the totals row already speak in those six hues, and a seventh vocabulary on
     the same sheet is how a table stops looking designed. `IA` is an old code
     for the same store as `IM`, folded here so one shop never appears as two. */
  const STORE_TONE: Record<string, string> = {
    TDO: "indigo", WDO: "violet", KOS: "rose", IM: "sky", FAIRE: "amber",
  };
  const storePill = (store: string | null | undefined) => {
    const code = String(store || "").trim().toUpperCase();
    if (!code) return null;
    const tone = STORE_TONE[code === "IA" ? "IM" : code] ?? "slate";
    return (
      <span
        className={`inline-flex h-[17px] shrink-0 items-center rounded-md border px-1.5 text-[9px] font-bold uppercase tracking-[0.06em] ring-1 ring-inset ${HEADER_TONE[tone] ?? HEADER_TONE.slate
          }`}
        title={`Ordered on ${code}`}
      >
        {code}
      </span>
    );
  };

  /* A field label, as a tinted pill rather than grey micro-caps. Colour is
     carried by the LABEL, not the tile, so a dense grid stays scannable
     without six competing pastel backgrounds fighting the values inside
     them. */
  const fieldLabelPill = (icon: React.ReactNode | null, label: string, tone: string) => (
    <span
      className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-[3px] text-[9px] font-bold uppercase tracking-wider ${SECTION_TONE[tone] ?? SECTION_TONE.indigo
        }`}
    >
      {icon} {label}
    </span>
  );

  /* The Customer Details section, exactly as it has always looked — header
     plate, the rule, Assign Task / Edit, and the six pastel fields. It is a
     RENDERER now rather than markup welded into the tab, so the movable card
     can draw the real thing: same state, same handlers, same editing. There is
     one implementation, so the card cannot drift from what people know. */
  /* ── The customer's own facts, as ONE box ──────────────────────
     What used to be "Contact Details" plus a second, read-only "Profile &
     Segmentation" block is now a single section. The split was defensible when
     the lower half held six system-derived facts, but it had drifted: Store and
     Last Synced are plumbing rather than facts about a person, Persona and
     Health Status are imported and empty for most of the base, and the two
     genuinely useful ones — Country and Customer Since — were stranded in a
     read-only block where nobody could correct them.

     So: one grid, eight tiles, and the two rescued fields are now EDITABLE.
     Read-only tiles living in an editable grid is not a new idea here — City
     and State have always done exactly that — so edit mode already knows how to
     render a tile that cannot be typed into.

     `customerDetailFieldDefs` is the single source of truth for what a
     customer's details ARE. The tab's grid, every per-field card in the
     registry and the pushed Customer Details card all render from this one
     list, so adding a field later is one entry here rather than nine edits in
     four files — and none of those surfaces can drift from the others. */
  /* ── The same company name, written more fully ────────────────────────
     Returns the sheet's spelling when it is the SAME name as the one on the
     record — every word of one is in the other, and what differs is a trade
     word ("Boutique", "Ltd") or a couple of words at most.

     NOTHING IS DRAWN FROM THIS. It exists only so that variant can be kept out
     of Extra Customer Details: a box reading "Ever After Bridal Boutique" a
     line under a Company box reading "Ever After Boutique" is the duplication
     that section exists to remove. A genuinely different name is not this, and
     still gets its own box. */
  const fullerCompanyName = (c: any): string | null => {
    const recorded = String(c?.customer_company || "").trim();
    const details = directoryForCustomer(c, directoryDetails);
    if (!recorded || !details) return null;
    const candidates = [details.business?.place_title, details.business?.website_business_name]
      .map(v => String(v || "").trim())
      .filter(Boolean);
    const words = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const recordedWords = words(recorded);
    const flat = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    for (const candidate of candidates) {
      if (flat(candidate) === flat(recorded)) continue;          // identical, nothing to offer
      const candidateWords = words(candidate);
      const covered = recordedWords.every(word => candidateWords.includes(word))
        || candidateWords.every(word => recordedWords.includes(word));
      /* "Fuller", not "different": at most three words apart in either
         direction, or it is another business and belongs in its own box. */
      if (covered && Math.abs(candidateWords.length - recordedWords.length) <= 3) {
        return candidate;
      }
    }
    return null;
  };

  const customerDetailFieldDefs = (c: any) => {
    const daysBetween = (from: string | null | undefined, to: Date = new Date()) => {
      if (!from) return null;
      const start = new Date(`${String(from).slice(0, 10)}T00:00:00`);
      if (Number.isNaN(start.getTime())) return null;
      return Math.max(0, Math.round((to.getTime() - start.getTime()) / 86_400_000));
    };
    /* The synced date and the hand-typed override are deliberately kept apart.
       `registered_at` is refreshed from Shopify customer creation time on sync,
       so anything typed into it would be silently reverted; the override is a
       column the sync never touches, and clearing it hands the field back to
       the sync. */
    const syncedSince = c?.source_registered_at || c?.registered_at || null;
    const sinceOverride = String(c?.customer_since_override || "").slice(0, 10) || null;
    const effectiveSince = sinceOverride || syncedSince;
    const tenure = daysBetween(effectiveSince);
    /* Country has a real column but is blank for 4,423 of 11,676 customers, so
       a value is still DERIVED from the address for display. It is offered as
       a placeholder, never as the input's value: seeding the box with a guess
       is how a guess ends up saved as though someone had typed it. */
    /* Customer Details reads the record ONLY. Every box is filled by the
       Shopify/Faire sync into `customer_master` (or typed by a person); the
       directory sheets feed Extra Customer Details and nothing here. */
    const profile = c;

    const cityStateSource = cityStateProfile(c, c);

    const derivedCountry = displayCountry(cityStateSource);

    return [
      /* ── The fuller trading name, INSIDE the Company box ────────────────
         The sheet often carries a longer version of the same name: "Ever After
         Boutique" on the record, "Ever After Bridal Boutique" on the shop's own
         page. Twenty-nine customers had a pair like that.

         It is NOT a second box. A box headed "Storefront" saying almost the
         words already in "Company" is the duplication this whole section exists
         to remove — so the fuller name is offered where the name lives, as a
         note under the Company value, and the reader decides whether to adopt
         it. Nothing is written to the record without somebody pressing Save. */
      {
        id: "company", icon: <Building2 size={10} />, label: "Company",
        key: "customer_company" as const, value: profile?.customer_company, tone: "indigo",
        /* Marked when the name came from a sheet: either it filled an empty
           box, or the storefront rule completed the synced name ("Alexa
           Avenue" -> "Alexa Avenue Boutique"). The rule's case shows the name
           it replaced on hover. */
        found: Boolean(c?.customer_company_override_auto),
        valueTitle: c?.customer_company_override_auto && c?.customer_company_synced
          ? `Completed from the store's storefront name. Was: ${c.customer_company_synced}`
          : undefined,
        /* No note here. The sheet's fuller spelling of the same name — "Ever
           After Bridal Boutique" against a company of "Ever After Boutique" —
           used to be printed under this value as a suggestion. It reads as a
           second, competing name inside the one box that is supposed to answer
           "what is this company called", and it is not new information: it is
           the same shop, spelt out. It is still used, silently, to keep that
           near-duplicate out of Extra Customer Details. */
      },
      {
        id: "email", icon: <Mail size={10} />, label: "Email", key: "customer_email" as const, value: profile?.customer_email, tone: "cyan",
      },
      {
        id: "phone", icon: <Phone size={10} />, label: "Phone", key: "customer_phone" as const, value: formatUsPhone(profile?.customer_phone), tone: "emerald",
      },
      {
        id: "address", icon: <MapPin size={10} />, label: "Address", key: "customer_address" as const, value: formatAddress(profile?.customer_address), tone: "amber", multiline: true, size: "lg" as const,
      },
      /* City and State are parsed out of the address, so they follow wherever
         the address came from — and are marked when that was the sheet. */
      { id: "city", icon: <MapPin size={10} />, label: "City", value: displayCity(cityStateSource), tone: "sky", readOnly: true, size: "sm" as const },
      { id: "state", icon: <MapPin size={10} />, label: "State", value: displayState(cityStateSource), tone: "violet", readOnly: true, size: "sm" as const },
      { id: "zip", icon: <MapPin size={10} />, label: "Postal Code", value: displayZip(cityStateSource), tone: "sky", readOnly: true, size: "sm" as const },
      {
        id: "country", icon: <MapPin size={10} />, label: "Country", key: "customer_country" as const,
        value: profile?.customer_country || derivedCountry,
        placeholder: derivedCountry || "Not set",
        size: "sm" as const,
        tone: "rose",
      },
      {
        id: "since", icon: <Calendar size={10} />, label: "Customer Since", key: "customer_since_override" as const,
        value: effectiveSince ? prettyDate(effectiveSince) : null,
        /* The raw ISO date is what an editor types into; the pretty one is what
           a reader sees. Kept as separate keys so neither has to be re-parsed. */
        editValue: sinceOverride || "",
        inputType: "date" as const,
        placeholder: syncedSince ? String(syncedSince).slice(0, 10) : "",
        hint: tenure != null ? `${tenure.toLocaleString()} days` : null,
        note: sinceOverride
          ? `Edited — the synced first order is ${syncedSince ? prettyDate(syncedSince) : "unknown"}. Clear to use it again.`
          : null,
        tone: "amber", mono: true,
      },
    ] as CustomerDetailField[];
  };

  /* ── Extra Customer Details ────────────────────────────────────────────
     A sub-section of Customer Details, drawn from the same tile as every box
     above it — same look, same edit mode, same Save.

     WHAT GOES IN IT
       1. THE FAIRE SHEET, minus everything the customer record already says.
       2. THE LINK SECTION'S OWN FIELDS — both read the same `customer_links`
          storage, so a value typed there appears here automatically. One value,
          two views, never a copy that can drift.

     A box is drawn only when it has something in it: half these columns are
     empty for any given shop, and a grid of "Not set" boxes buries the two that
     are filled.

     WHAT AN EDIT DOES
     A Link field writes back to its own key. A sheet column writes a CORRECTION
     under `extra_details`, keyed by the sheet's column name — so an untouched
     box keeps improving when the sheet is re-synced, and a corrected one holds
     its correction. */
  const EXTRA_LINK_FIELDS: {
    key: keyof CustomerLinksDraft; id: string; label: string;
    icon: React.ReactNode; tone: string; isUrl?: boolean; multiline?: boolean; size?: "sm" | "md" | "lg";
  }[] = [
      { key: "second_email", id: "second_email", label: "Second Email", icon: <Mail size={10} />, tone: "cyan" },
      { key: "second_phone", id: "second_phone", label: "Second Phone", icon: <Phone size={10} />, tone: "emerald" },
      { key: "instagram_link", id: "instagram_link", label: "Instagram", icon: <ExternalLink size={10} />, tone: "rose", isUrl: true },
      { key: "website_link", id: "website_link", label: "Website", icon: <Globe size={10} />, tone: "indigo", isUrl: true },
      { key: "facebook_link", id: "facebook_link", label: "Facebook", icon: <ExternalLink size={10} />, tone: "sky", isUrl: true },
      { key: "tiktok_link", id: "tiktok_link", label: "TikTok", icon: <ExternalLink size={10} />, tone: "violet", isUrl: true },
      { key: "other_link", id: "other_link", label: "Other Link", icon: <ExternalLink size={10} />, tone: "amber", isUrl: true },
      { key: "other_address", id: "other_address", label: "Other Address", icon: <MapPin size={10} />, tone: "orange", multiline: true, size: "lg" },
    ];

  /* One entry per column the sheet can fill, in the order a shop is read: who
     they are, how to reach them, where they are, then where to find them
     online. `size` follows the rule the fields above use — an address is a
     sentence, a name is not. */
  const EXTRA_SHEET_FIELDS: {
    key: string; label: string; icon: React.ReactNode; tone: string;
    isUrl?: boolean; multiline?: boolean; size?: "sm" | "md" | "lg";
  }[] = [
      { key: "place_title", label: "Storefront", icon: <Building2 size={10} />, tone: "indigo" },
      { key: "website_business_name", label: "Business Name", icon: <Building2 size={10} />, tone: "violet" },
      { key: "place_phone", label: "Storefront Phone", icon: <Phone size={10} />, tone: "emerald" },
      { key: "public_phones", label: "Public Phones", icon: <Phone size={10} />, tone: "emerald" },
      { key: "public_emails", label: "Public Emails", icon: <Mail size={10} />, tone: "cyan" },
      { key: "place_address", label: "Storefront Address", icon: <MapPin size={10} />, tone: "amber", multiline: true, size: "lg" },
      { key: "public_addresses", label: "Public Addresses", icon: <MapPin size={10} />, tone: "orange", multiline: true, size: "lg" },
      { key: "input_address", label: "Address On The Sheet", icon: <MapPin size={10} />, tone: "rose", multiline: true, size: "lg" },
      { key: "website_url", label: "Website", icon: <Globe size={10} />, tone: "indigo", isUrl: true },
      { key: "contact_page_url", label: "Contact Page", icon: <ExternalLink size={10} />, tone: "sky", isUrl: true },
      { key: "about_page_url", label: "About Page", icon: <ExternalLink size={10} />, tone: "sky", isUrl: true },
      { key: "instagram_url", label: "Instagram", icon: <ExternalLink size={10} />, tone: "rose", isUrl: true },
      { key: "facebook_url", label: "Facebook", icon: <ExternalLink size={10} />, tone: "sky", isUrl: true },
      { key: "tiktok_url", label: "TikTok", icon: <ExternalLink size={10} />, tone: "violet", isUrl: true },
      { key: "linkedin_url", label: "LinkedIn", icon: <ExternalLink size={10} />, tone: "sky", isUrl: true },
      { key: "pinterest_url", label: "Pinterest", icon: <ExternalLink size={10} />, tone: "rose", isUrl: true },
      { key: "youtube_url", label: "YouTube", icon: <ExternalLink size={10} />, tone: "rose", isUrl: true },
      { key: "x_url", label: "X", icon: <ExternalLink size={10} />, tone: "violet", isUrl: true },
    ];

  const customerExtraFieldDefs = (c: any): CustomerDetailField[] => {
    const links = parseCustomerLinks(c?.customer_links);
    const stored = parseExtraDetails(c?.customer_links);
    const details = directoryForCustomer(c, directoryDetails);
    const fromSheet = new Map<string, string>([
      ...Object.entries(details?.business || {}),
      ...Object.entries(details?.links || {}),
      /* The address the enrichment run was GIVEN. Normally a copy of the one on
         the record; where it differs it is a second address nobody else has
         recorded, and it was previously read by nothing at all. */
      ...(details?.input_address ? [["input_address", details.input_address] as [string, string]] : []),
    ].filter(([, value]) => String(value || "").trim()) as [string, string][]);

    /* ── Everything the record already holds, split into individual facts ──
       `customer_email` and `customer_phone` can each hold SEVERAL values on a
       customer who exists in more than one store — the merge joins them with
       commas. Comparing against the joined string matched none of them, so a
       public email the record already had was drawn as new. */
    /* Read the BARE record, not `withDirectoryProfile`. That helper fills an
       empty box from the directory sheet, and it existed here so a value the
       sheet supplied would not be offered twice — once in the box above and
       once down here. Customer Details no longer displays any sheet value, so
       reading it through the sheet would suppress a fact from this section
       that is now shown nowhere: 37 phones, 11 emails, 56 addresses and 31
       company names were in exactly that state. */
    const known = c;
    const freshParts = createExtraDetailsFilter(known, fullerCompanyName(known));

    const out: CustomerDetailField[] = [];

    /* Hand-typed first: a value somebody entered outranks a scraped one, and it
       is also the one they are most likely to be looking for. */
    for (const field of EXTRA_LINK_FIELDS) {
      const value = freshParts(String(links[field.key] || "").trim());
      if (!value) continue;
      out.push({
        id: `extra.${field.id}`, icon: field.icon, label: field.label, tone: field.tone,
        value, linkKey: field.key, isUrl: field.isUrl, multiline: field.multiline, size: field.size,
        found: true,
      });
    }

    for (const field of EXTRA_SHEET_FIELDS) {
      const correction = String(stored[field.key] || "").trim();
      // Corrections take precedence but still pass through display deduplication.
      const raw = correction || String(fromSheet.get(field.key) || "").trim();
      if (!raw) continue;
      const value = freshParts(raw);
      if (!value) continue;
      out.push({
        id: `extra.${field.key}`, icon: field.icon, label: field.label, tone: field.tone,
        value, extraKey: field.key, isUrl: field.isUrl,
        multiline: field.multiline, size: field.size, found: true,
      });
    }
    for (const fact of recipientFactsForCustomer(c, details, freshParts, stored)) {
      const isAddress = fact.kind === "address" || fact.kind === "address_line2" || fact.kind === "address_line3";
      out.push({
        id: `extra.${fact.key}`, label: fact.label, value: fact.value, extraKey: fact.key,
        icon: fact.kind === "phone" ? <Phone size={10} /> : fact.kind === "email" ? <Mail size={10} />
          : isAddress ? <MapPin size={10} /> : <Building2 size={10} />,
        tone: isAddress ? "amber" : "cyan", multiline: isAddress, size: isAddress ? "lg" : "md", found: true,
      });
    }
    /* ── The order the boxes are drawn in ──────────────────────────────
       Customer Details reads "who they are, then where they are", and this
       sub-section follows it: names, then the ways to reach them, then the
       links, then the addresses. Sorted rather than left in source order,
       because the source order is "hand-typed fields first, then the sheet's
       columns" — which interleaves a phone between two links.

       Addresses last and on their own row: they are the only multi-line values
       here, and a tall box in the middle of a row leaves a hole beside it. */
    const GROUP: Record<string, number> = { text: 0, phone: 1, email: 2, url: 3, address: 4 };
    return out
      .map((field, index) => ({ field, index }))
      .sort((a, b) => {
        const rank = (item: typeof a) =>
          GROUP[item.field.multiline ? "address" : FACT.kindOf(String(item.field.value || ""))] ?? 0;
        return rank(a) - rank(b) || a.index - b.index;   // stable within a group
      })
      .map(item => item.field);
  };

  const linkKeysInDetails = (customer: any): string[] =>
    customerExtraFieldDefs(customer).flatMap(field => field.linkKey ? [field.linkKey] : []);

  /* One tile. Drawn by the tab AND by the single-field cards in the registry,
     which is what stops a pushed "Email" card from being a lookalike that
     slowly stops matching the real thing. */
  const renderCustomerDetailTile = (c: any, field: CustomerDetailField) => {
    const editable = editingCustomerDetails && !field.readOnly
      && (!!field.key || !!field.linkKey || !!field.extraKey);
    /* One tile, three possible homes for the value being edited — a
       `customer_master` column, a Link field, or a correction to a sheet
       column. The tile does not care which; it reads and writes whichever one
       the field names, which is what lets the Extra Customer Details boxes be
       the same object as the Company and Email boxes above them. */
    const draftValue = field.key
      ? customerDetailsDraft[field.key as keyof CustomerDetailsDraft]
      : field.linkKey
        ? customerLinksDraft[field.linkKey]
        : field.extraKey
          ? (extraDetailsDraft[field.extraKey] ?? "")
          : "";
    const writeDraft = (next: string) => {
      if (field.key) setCustomerDetailsDraft(prev => ({ ...prev, [field.key as keyof CustomerDetailsDraft]: next }));
      else if (field.linkKey) setCustomerLinksDraft(prev => ({ ...prev, [field.linkKey as keyof CustomerLinksDraft]: next }));
      else if (field.extraKey) setExtraDetailsDraft(prev => ({ ...prev, [field.extraKey as string]: next }));
    };

    return (
      <div
        key={field.id}
        /* Sized to the value it holds: the address grows twice as much as an
           ordinary field, one-word City/State/Country stay compact. Flex basis
           (not grid spans) so each row always fills its width and a narrow
           card simply wraps. */
        /* A link is given a wider basis than a plain value: truncated at 200px
           almost every URL becomes an ellipsis, which names nothing. */
        style={{ flex: field.size === "lg" ? "2 1 300px" : field.size === "sm" ? "1 1 130px" : field.isUrl ? "1 1 260px" : "1 1 200px" }}
        /* `relative` so the New Found marker can be pinned to the corner
           without taking part in the header's layout. See it below. */
        className="relative min-w-0 rounded-md border border-dark-border bg-dark-bg2 p-3 transition-colors duration-150 hover:border-dark-border2"
      >
        {/* ── The New Found marker ────────────────────────────────────────
            OUT OF FLOW, deliberately. The first version put a bordered pill
            with an icon in this row behind `justify-between`, and on a 200px
            tile it ate ~95px of a row the label pill needed: "Storefront
            Phone" and "Public Emails" broke onto two lines and the whole
            section's headers stopped aligning. A decoration that re-flows the
            content it decorates is a bug, not a style — so it is pinned to the
            corner and the row is laid out as if it were not there. The only
            accommodation is `pr-9` below, which reserves its width.

            A DOT AND ONE WORD. Six loud badges down a row of six tiles is
            noise, and noise is what stops being read — the tag has to mark the
            box without competing with the value inside it. The full phrase is
            said once, in the section header, with a count; here it is a mark.
            No icon: a decorative glyph at 9px is mud, and the dot already does
            the whole job of "something here". */}
        {field.found && !editingCustomerDetails && (
          <span
            className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 text-[8px] font-bold uppercase tracking-[0.08em] text-emerald-600/70 dark:text-emerald-400/70"
            title="New found — a connected source supplied a fact missing from the customer record"
          >
            <span className="h-[3px] w-[3px] rounded-full bg-emerald-500" />
            New
          </span>
        )}

        <div className={`mb-2 flex items-center gap-1.5 ${field.found && !editingCustomerDetails ? "pr-9" : ""}`}>
          <div className="flex min-w-0 items-center gap-1.5">
            {/* The label is renameable, but ONLY while the section is in edit
              mode. A title that turns into a text box on a stray click is a
              trap on a screen people mostly read; behind Edit it is a
              deliberate act, and it sits beside the value it names. */}
            {editingCustomerDetails ? (
              <RenameBox
                id={`field.${field.id}`}
                fallback={field.label}
                labels={detailLabels}
                tone="subheader"
                icon={field.icon}
                size="field"
              />
            ) : (
              fieldLabelPill(field.icon, detailLabels.get(`field.${field.id}`, field.label), "subheader")
            )}
            {field.readOnly && editingCustomerDetails && (
              <span className="text-[9px] font-medium text-dark-text3" title={field.hint || undefined}>
                read only
              </span>
            )}
          </div>
        </div>

        {editable ? (
          field.multiline ? (
            <textarea
              value={draftValue}
              onChange={event => writeDraft(event.target.value)}
              disabled={savingCustomerDetails}
              rows={4}
              className={`${field.size === "lg" ? "min-h-[112px]" : "min-h-[88px]"} w-full resize-none rounded-md border border-dark-border bg-dark-bg2/70 px-2.5 py-2 text-[12px] font-semibold leading-relaxed text-dark-text outline-none transition-colors duration-150 focus:border-indigo-400/60 disabled:opacity-50`}
            />
          ) : (
            <>
              <input
                type={field.inputType || "text"}
                value={field.inputType === "date" ? (draftValue || "") : draftValue}
                placeholder={field.placeholder || undefined}
                onChange={event => writeDraft(event.target.value)}
                disabled={savingCustomerDetails}
                className="w-full rounded-md border border-dark-border bg-dark-bg2/70 px-2.5 py-2 text-[12px] font-semibold leading-relaxed text-dark-text outline-none transition-colors duration-150 placeholder:font-normal placeholder:text-dark-text3/70 focus:border-indigo-400/60 disabled:opacity-50"
              />
              {/* Clearing is the documented way back to the synced value, so it
                  is offered as a control rather than left as folklore. */}
              {field.key === "customer_since_override" && draftValue && (
                <button
                  type="button"
                  onClick={() => setCustomerDetailsDraft(prev => ({ ...prev, customer_since_override: "" }))}
                  className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[9px] font-semibold text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                >
                  <RotateCcw size={9} /> Use the synced date
                </button>
              )}
            </>
          )
        ) : (
          <>
            <div
              title={field.valueTitle || undefined}
              className={`min-w-0 text-[12px] font-semibold leading-relaxed text-dark-text ${field.isUrl ? "" : "whitespace-pre-line break-words"
                } ${field.mono ? "font-mono tracking-tight" : ""}`}
            >
              {/* A URL is a thing you open, so it opens. Shown without its
                  scheme and trailing slash — the box is 200px wide and
                  "https://" is 8 characters of nothing. */}
              {field.value
                ? field.isUrl && /^https?:\/\//i.test(String(field.value))
                  ? (
                    /* ONE line, truncated. A Shopify or UTM-tagged link is 90
                       characters long: wrapped, it turned a 200px box into a
                       four-line block and the row of boxes beside it into a
                       ragged staircase. The whole link is still there — on
                       hover, and in the link itself. */
                    <a
                      href={String(field.value)}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={String(field.value)}
                      className="block cursor-pointer truncate underline decoration-dotted underline-offset-2 transition-colors duration-150 hover:text-indigo-600 dark:hover:text-indigo-300"
                    >
                      {String(field.value).replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "")}
                    </a>
                  )
                  : field.value
                : <span className="font-normal text-dark-text3">Not set</span>}
            </div>
            {field.note && (
              <div className="mt-1 text-[9px] font-medium text-amber-700 dark:text-amber-400">{field.note}</div>
            )}
          </>
        )}
      </div>
    );
  };

  /* Per-field slots for the registry. Each single-field card draws the tile
     from here, so "Email" on the Whiteboard IS the Email tile from the tab. */
  const customerDetailFieldSlots = (c: any): Record<string, React.ReactNode> =>
    Object.fromEntries(
      customerDetailFieldDefs(c).map(field => [field.id, renderCustomerDetailTile(c, field)]),
    );

  const renderCustomerDetailsSection = (c: any, cardActions?: React.ReactNode, layoutControls?: React.ReactNode) => (
    <>
      <div data-customer-details-header className="mb-3 flex flex-wrap items-center gap-2">
        {editingCustomerDetails ? (
          <RenameBox
            id="section.customerDetails"
            fallback="Customer Details"
            labels={detailLabels}
            tone="orange"
            icon=<Building2 size={11} />
            size="section"
          />
        ) : (
          sectionTitlePill(<Building2 size={11} />, detailLabels.get("section.customerDetails", "Customer Details"), "orange")
        )}
        <div className="h-px min-w-[16px] flex-1 bg-dark-border" />
        {editingCustomerDetails && (
          <span className="text-[9px] font-medium text-dark-text3">Titles can be renamed — they change for everyone</span>
        )}
        <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto [&>button]:shrink-0">
          {layoutControls}
          {canEditCustomerDetails && (
            editingCustomerDetails ? (
              <>
                <button
                  type="button"
                  onClick={saveCustomerDetails}
                  disabled={savingCustomerDetails}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 text-[10px] font-bold text-emerald-700 transition-colors duration-150 hover:bg-emerald-500/15 disabled:opacity-50 dark:text-emerald-300"
                >
                  <Check size={12} /> {savingCustomerDetails ? "Saving" : "Save"}
                </button>
                <button
                  type="button"
                  onClick={cancelEditingCustomerDetails}
                  disabled={savingCustomerDetails}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg3/60 px-2.5 text-[10px] font-bold text-dark-text2 transition-colors duration-150 hover:text-dark-text disabled:opacity-50"
                >
                  <X size={12} /> Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => startEditingCustomerDetails(c)}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-2.5 text-[10px] font-bold text-indigo-700 transition-colors duration-150 hover:bg-indigo-500/15 dark:text-indigo-300"
              >
                <Pencil size={12} /> Edit
              </button>
            )
          )}
          {cardActions}
        </div>
      </div>

      {/* `auto-fit` rather than fixed breakpoints: this grid renders both in a
          full-width tab and inside a movable card that can be dragged to any
          width, so the columns answer to their container, not the viewport. */}
      {/* Two full-width rows: who they are (company, email, phone, since), then
          where they are (address, city, state, country). */}
      {(() => {
        const fields = customerDetailFieldDefs(c);
        const isPlace = (f: { size?: string }) => f.size === "lg" || f.size === "sm";
        return (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-3">{fields.filter(f => !isPlace(f)).map(f => renderCustomerDetailTile(c, f))}</div>
            <div className="flex flex-wrap gap-3">{fields.filter(isPlace).map(f => renderCustomerDetailTile(c, f))}</div>
          </div>
        );
      })()}

      {/* ── Extra Customer Details ───────────────────────────────────────
          A sub-section, not a second section: it sits INSIDE Customer Details,
          under the same header and the same Edit button, because everything in
          it is the same kind of fact as the boxes above — just the ones that
          did not fit the eight fixed columns.

          Drawn with `renderCustomerDetailTile`, the very same tile, so a
          Storefront Phone box and the Phone box above it are one object with
          two values rather than two designs that will drift apart. Editing,
          renaming the label, the "Not set" treatment and the save all come with
          it for free.

          Nothing is drawn when there is nothing to draw — a heading over an
          empty row reads as something broken. */}
      {(() => {
        const extras = customerExtraFieldDefs(c);
        if (extras.length === 0) return null;
        const isPlace = (f: { size?: string }) => f.size === "lg" || f.size === "sm";
        return (
          <div className="mt-4 border-t border-dark-border/60 pt-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {fieldLabelPill(<ExternalLink size={10} />, detailLabels.get("section.extraDetails", "Extra Customer Details"), "cyan")}
              {/* A "6 new found" count sat here briefly and was removed: the
                  corner markers already say it, per box, where the reader is
                  looking — and a running total beside the title is a number
                  nobody asked for. The pill and the rule, nothing else. */}
              <div className="h-px min-w-[16px] flex-1 bg-dark-border" />
            </div>
            <div className="flex flex-col gap-3">
              {/* Two rows, the same split the block above uses: the short values
                  flow across the first, the addresses take the second. Mixing
                  them left a 130px box sitting beside a 4-line address with
                  empty space under it. */}
              <div className="flex flex-wrap gap-3">{extras.filter(f => !isPlace(f)).map(f => renderCustomerDetailTile(c, f))}</div>
              {extras.some(isPlace) && (
                <div className="flex flex-wrap gap-3">{extras.filter(isPlace).map(f => renderCustomerDetailTile(c, f))}</div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ── Recommendation was drawn here, and is not any more (16 Sep 2026) ──
          It read as advice about this shop and was not: `customer_master.
          recommendation` comes from the Wholesale List sheet's own column, and
          across 2,429 customers it holds SIX distinct sentences — 1,159 of them
          share "Launch win-back outreach with curated assortment reminder"
          word for word. It is a rule-derived label, like Health Status, and
          presenting one canned line as though it had been written about this
          customer is worse than showing nothing.

          It also landed directly under Extra Customer Details, so it read as
          one more thing the directory sheet had turned up. It is not from any
          directory sheet.

          REMOVED FROM THE UI ONLY. The column, its sync and its data are all
          untouched — nothing has been deleted and nothing needs re-syncing. If
          it is wanted again, it is this block back, and the value is still
          sitting on `c.recommendation`. */}
    </>
  );

  /* The Order Details tab body, as a renderer — same shape as the Customer
     Details and Analytics sections above, so it can be lifted into the
     registry later without being rewritten.

     Radius follows the company system deliberately: `rounded-md` on every
     container and control, `rounded-full` reserved for status pills. Money,
     order numbers and SKUs are monospace so columns of digits line up and an
     order number reads as an identifier rather than prose. */
  /* ONE Reach Outs renderer, used by the tab and by both pinned cards, so a
     pinned "Reach Outs" IS the tab rather than a second copy of it. `variant`
     is the only difference: "channels" draws just the How To Reach Them strip.
     Defined here because the props it needs are the page's own handlers. */
  const renderReachOutsSection = (c: any, variant: "full" | "channels" | "log" = "full") => (
    <ReachOutsBody
      key={`${c.id}:${variant}`}
      customerId={Number(c.id)}
      customerKey={(c?.customer_name || "").trim()}
      currentUserName={signedInName()}
      onLogChanged={applyReachOutSummary}
      canEdit={canEditCustomerDetails}
      onToast={(message, type) => triggerToast(message, type)}
      preferredChannels={c.communication_preference}
      variant={variant}
    />
  );

  /* ── Stock, read on its own clock ──────────────────────────────────────
     The styles this popup is about to draw, derived at component level so the
     hook below is a real hook and not something buried inside
     `renderCustomerAnalyticsSection` — that is an ordinary callback, and a hook
     called from it would break the rules of hooks the first time the sheet was
     conditionally rendered. */
  const stockStyles = useMemo(() => {
    const seen = new Set<string>();
    for (const order of orderDetails?.orders || []) {
      for (const line of order.lines || []) {
        const key = String((line as any).style_number || "").trim().toUpperCase();
        if (key) seen.add(key);
      }
    }
    return Array.from(seen);
  }, [orderDetails]);

  /* Refreshed independently of the order-history cache, which has no expiry —
     see `useStyleStock` for why stock could otherwise be an hour stale with no
     way to notice. Only while a popup is actually open. */
  const liveStock = useStyleStock(stockStyles, null, Boolean(expandedCustomerId));

  /* Stock for one style. The live read wins; the map the order-details response
     carried is the fallback for the first paint and for a failed refresh.
     Keyed upper-case, because that is how the index is built and the sheet's
     own style strings are not normalised. */
  const stockFor = useCallback(
    (style: string | null | undefined) => {
      const key = String(style || "").trim().toUpperCase();
      if (!key) return null;
      return liveStock.stock[key] ?? orderDetails?.stock_by_style?.[key] ?? null;
    },
    [orderDetails, liveStock.stock],
  );

  /* How old the number is, said plainly. "Live" would be a lie: the freshest
     source is an hourly sync and the broadest is refreshed far less often, so
     the age is shown and the reader decides whether to trust it. */
  const stockAge = (asOf: string | null | undefined) => {
    const parsed = asOf ? new Date(String(asOf).replace(" ", "T")) : null;
    if (!parsed || Number.isNaN(parsed.getTime())) return "age unknown";
    const days = Math.floor((Date.now() - parsed.getTime()) / 86_400_000);
    if (days <= 0) return "updated today";
    if (days === 1) return "updated yesterday";
    if (days < 30) return `updated ${days} days ago`;
    const months = Math.round(days / 30);
    return `updated about ${months} month${months === 1 ? "" : "s"} ago`;
  };

  /* ── RESTORED: the nested order drill-down ────────────────────────────
     Orders, then styles inside an order, then the SKU-level lines inside a
     style — colour, size, quantity, price, and the return marker where there
     is one.

     The 14 Sep rewrite replaced all of it with one flat sheet: every line of
     every order as its own row, with the order's facts copied down onto it.
     That sheet sorts and filters across order boundaries, which the nested view
     cannot do — but it also lost the thing this tab is mostly used for, which
     is reading ONE order: what was in it, which styles, how many of each size.
     A 518-line customer became 518 rows to scroll, and the structure that used
     to answer "what did they buy in March" at a glance was gone.

     So this is the pre-rewrite view, restored verbatim from 1ac2dab (11 Sep),
     including its own expand/collapse state above. */
  const renderCustomerOrderDetailsSectionContent = () => {
    const details = orderDetails;
    const summary = details?.summary;
    const money = (value: number, currency = summary?.currency || "USD") =>
      `${currency === "USD" ? "$" : ""}${Number(value || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      })}`;

    const returnTone: Record<string, string> = {
      none: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
      partial: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      full: "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300",
    };
    const returnLabel: Record<string, string> = {
      none: "No return", partial: "Partially returned", full: "Fully returned",
    };

    if (orderDetailsState === "loading" && !details) {
      return null;
    }
    if (orderDetailsState === "error") {
      return (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-4 py-8 text-center">
          <AlertTriangle size={20} className="mx-auto mb-2 text-amber-600 dark:text-amber-400" />
          <div className="text-[12px] font-semibold text-amber-800 dark:text-amber-300">Could not load order details</div>
          <div className="mt-1 text-[11px] text-amber-700/80 dark:text-amber-400/80">The order history could not be reached. Reopen the tab to try again.</div>
        </div>
      );
    }
    if (!details || !summary || details.orders.length === 0) {
      return (
        <div className="rounded-md border border-dashed border-dark-border bg-dark-bg2 px-4 py-10 text-center">
          <Package size={22} className="mx-auto mb-2 text-dark-text3" />
          <div className="text-[12px] font-semibold text-dark-text2">No orders on record</div>
          <div className="mt-1 text-[11px] text-dark-text3">This customer has no synced Shopify order history.</div>
        </div>
      );
    }


    return (
      <div className="flex min-h-0 flex-col gap-4">
        {/* Section header, as a spatial pill like every other section on these
            tabs — with the live counts beside it so the tab identifies itself
            without costing a second row of chrome. */}
        <div className="flex flex-wrap items-center gap-2">
          {sectionTitlePill(<Package size={11} />, "Order Details", "violet")}
          {summary.has_unconverted_orders && (
            <span className="text-[10px] text-amber-600 dark:text-amber-400">Some order amounts await USD conversion.</span>
          )}
          <span className="text-[10px] text-dark-text3">
            {summary.orders_count} order{summary.orders_count === 1 ? "" : "s"} · {summary.units_count} item{summary.units_count === 1 ? "" : "s"}
          </span>
          <div className="h-px min-w-[16px] flex-1 bg-dark-border" />
          <span className="inline-flex items-center gap-1.5 text-[10px] text-dark-text3">
            <Calendar size={10} /> {prettyDate(summary.first_order_date)} — {prettyDate(summary.last_order_date)}
            {summary.lifetime_days != null && <span className="font-mono">({summary.lifetime_days}d)</span>}
          </span>
        </div>

        {/* The "Most Bought" panel was removed on request.

            It ranked every variant this customer had ever reordered — units,
            price each, total spent, order count, last bought — plus a top-sizes
            strip. Useful, but it is a REFERENCE table sitting on top of the
            thing the tab is for, and it pushed the first order card below the
            fold on every open. The same facts are reachable by reading the
            orders themselves, which is what people came here to do. */}

        {/* ── The header band over the order cards ──────────────────────
            The cards are a table that happens to be drawn as rows of cards, and
            until now they had no headings: four columns of figures — order
            number, date, item counts, money — that the reader had to recognise
            by position alone, and no way to reorder them.

            Each pill sits at the SAME width and offset as the value beneath it, so
            the band reads as the top of the column rather than a caption
            floating above it. The widths below are the card's own — 86 / 130 /
            150 and the 92px money column — and the two must stay in step: if a
            zone changes width there, it changes here.

            Colours are the ones the inner tables already use for the same kind
            of fact, so Qty is indigo here and indigo three levels down. */}
        {(() => {
          const SORTS: [label: string, key: NonNullable<typeof orderCardSort>["key"], tone: string, cls: string][] = [
            ["Order", "order", "violet", "w-[86px] shrink-0"],
            ["Date", "date", "amber", "w-[130px] shrink-0"],
            ["Qty", "qty", "indigo", "w-[150px] shrink-0"],
          ];
          /* Click cycles desc → asc → off. The third press matters: without it
             a reader who sorted by price has no way back to "newest first"
             short of closing the popup. */
          const press = (key: NonNullable<typeof orderCardSort>["key"]) =>
            setOrderCardSort(prev =>
              !prev || prev.key !== key
                ? { key, dir: "desc" }
                : prev.dir === "desc"
                  ? { key, dir: "asc" }
                  : null,
            );
          /* Drawn exactly as the Styles Bought sheet draws its headers: the
             pill KEEPS its own colour whether or not it is the active sort —
             the colour identifies the column, it is not a selection state —
             and the direction is carried by an arrow beside it. Grey-when-
             inactive was the wrong signal: it made four permanent columns look
             like three disabled ones. */
          /* `alignRight` is for Price alone, and it does two things at once.

             The money column under it is right-aligned (the figures line up on
             their last digit, which is the only way a column of amounts can be
             compared), so a left-aligned heading sat a whole column-width away
             from the numbers it names.

             Its sort arrow also moves to the LEFT of the pill. Drawn on the
             right it would hang past the column's edge into the store column
             beside it — the arrow is absolutely positioned, so it takes no
             space and nothing would push back. */
          const head = (
            label: string,
            key: NonNullable<typeof orderCardSort>["key"],
            tone: string,
            cls: string,
            alignRight = false,
          ) => {
            const active = orderCardSort?.key === key ? orderCardSort.dir : null;
            const arrowSide = alignRight
              ? "right-full mr-1"
              : "left-full ml-1";
            return (
              <div key={key} className={`${cls}${alignRight ? " flex justify-end" : ""}`}>
                <button
                  type="button"
                  aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
                  onClick={() => press(key)}
                  title={`Sort orders by ${label.toLowerCase()}`}
                  className={`group/sort relative inline-flex cursor-pointer items-center rounded-md transition-opacity duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${active ? "" : "opacity-90 hover:opacity-100"}`}
                >
                  {columnHeaderPill(label, tone)}
                  {active === "asc" ? <ArrowUp size={11} className={`absolute ${arrowSide} top-1/2 -translate-y-1/2 text-dark-text2`} />
                    : active === "desc" ? <ArrowDown size={11} className={`absolute ${arrowSide} top-1/2 -translate-y-1/2 text-dark-text2`} />
                      : <ArrowUpDown size={11} className={`absolute ${arrowSide} top-1/2 -translate-y-1/2 text-dark-text3 opacity-50 transition-opacity duration-150 group-hover/sort:opacity-100`} />}
                </button>
              </div>
            );
          };
          return (
            <div className="flex items-center gap-x-2.5 px-4 pb-1">
              {/* Matches the chevron each card carries, so every column below
                  starts where its heading does. */}
              <span className="w-[13px] shrink-0" />
              {SORTS.map(([label, key, tone, cls]) => head(label, key, tone, cls))}
              <div className="ml-auto flex shrink-0 items-center gap-4">
                {head("Price", "price", "emerald", "w-[92px]", true)}
                {/* The store/sequence column carries no heading — it is the
                    quietest fact on the row and sorting by it answers nothing
                    the Order column does not. */}
                <span className="hidden w-[92px] lg:inline" />
              </div>
            </div>
          );
        })()}

        {/* One card per order. A single flat table of every line across every
            order would lose the thing people navigate by — which order it was.

            Newest first by default; the header band above re-orders them. The
            copy is deliberate — `details.orders` is the API's array and sorting
            it in place would mutate the cached response, so a re-render or a
            second reader of the same object would see an order it did not
            ask for. */}
        {[...details.orders].sort((a, b) => {
          if (!orderCardSort) return 0;
          const sign = orderCardSort.dir === "asc" ? 1 : -1;
          switch (orderCardSort.key) {
            /* `numeric` so #1389 sorts before #1411 rather than by character —
               these are numbers wearing text, and Faire's are not numbers at
               all, which localeCompare handles in the same call. */
            case "order": return sign * String(a.order_name).localeCompare(String(b.order_name), undefined, { numeric: true, sensitivity: "base" });
            case "date": return sign * String(a.created_at || "").localeCompare(String(b.created_at || ""));
            case "qty": return sign * (Number(a.units_count || 0) - Number(b.units_count || 0));
            case "price": return sign * (Number(a.net_total || 0) - Number(b.net_total || 0));
            default: return 0;
          }
        }).map(order => {
          const orderKey = `${order.store || ""}-${order.order_name}`;
          const isOpen = expandedOrderKeys.has(orderKey);
          /* Refund lines that actually carry figures — the return breakdown
             shown when the order is opened. */
          const refundedLines = order.lines.filter(line => line.refunded);
          /* No `overflow-hidden` here: a clipping ancestor would cut off the
             image hover preview that intentionally overflows this card. */
          return (
            <div key={orderKey} className="rounded-md border border-dark-border bg-dark-bg2">
              <button
                type="button"
                onClick={() => toggleOrderExpanded(orderKey)}
                aria-expanded={isOpen}
                className={`flex w-full cursor-pointer flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-3 text-left transition-colors duration-150 hover:bg-dark-bg3/60 ${isOpen ? "border-b border-dark-border bg-dark-bg3/40" : ""}`}
              >
                {/* Six competing pills became one. Every fact on this row used
                  to wear a bordered, tinted chip — order number, store, date,
                  sequence, status, item count — so nothing stood out and the
                  row read as a wall of badges.

                  Colour is now spent only where it carries meaning: the RETURN
                  STATUS, which is the one thing a reader scans a list of orders
                  for. Everything else is plain text at three weights, grouped
                  into fixed zones so the eye tracks straight down a column
                  instead of hunting along each row. */}
                <ChevronRight size={13} className={`shrink-0 text-dark-text3 transition-transform duration-150 ${isOpen ? "rotate-90" : ""}`} />

                {/* Identity */}
                <span className="w-[86px] shrink-0 font-mono text-[13px] font-bold tracking-tight text-dark-text">
                  {order.order_name}
                </span>

                {/* When */}
                <span className="w-[130px] shrink-0 whitespace-nowrap text-[11px] text-dark-text2">
                  {prettyDate(order.created_at)}
                  {order.days_since_order != null && (
                    <span className="ml-1 text-[10px] text-dark-text3">· {order.days_since_order}d</span>
                  )}
                </span>

                {/* What was in it */}
                <span className="w-[150px] shrink-0 whitespace-nowrap text-[11px] text-dark-text3">
                  <span className="font-semibold text-dark-text2">{order.units_count}</span> item{order.units_count === 1 ? "" : "s"}
                  <span className="mx-1 opacity-50">·</span>
                  <span className="font-semibold text-dark-text2">{order.items_count}</span> product{order.items_count === 1 ? "" : "s"}
                </span>

                {/* The one thing worth a colour */}
                <span className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${returnTone[order.return_status] || returnTone.none}`}>
                  {order.return_status === "none" ? <Check size={9} /> : <RotateCcw size={9} />}
                  {returnLabel[order.return_status] || order.return_status}
                </span>

                {/* Money, right-aligned so the column of figures lines up */}
                <div className="ml-auto flex shrink-0 items-baseline gap-4 text-right">
                  {order.refunded_amount > 0 && (
                    <span className="font-mono text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                      -{money(order.refunded_amount, order.currency)}
                    </span>
                  )}
                  <span className="w-[92px] font-mono text-[13px] font-bold text-emerald-700 dark:text-emerald-400">
                    {order.needs_fx ? "USD pending" : money(order.net_total, order.currency)}
                  </span>
                  {/* Store and sequence sit here as the quietest facts on the
                    row — present for anyone who needs them, silent otherwise. */}
                  <span className="hidden w-[92px] whitespace-nowrap text-[9px] text-dark-text3 lg:inline">
                    {order.store}{order.sequence != null && ` · ${order.sequence}/${summary.orders_count}`}
                  </span>
                </div>
              </button>

              {isOpen && order.return_status !== "none" && (
                /* Return details, inside the opened order — never on the
                   collapsed header, which is a summary. When refund lines exist
                   they are itemised with amount, date and reason; when they do
                   not, one factual line says why instead of leaving the reader
                   to wonder. */
                <div className="border-b border-dark-border bg-rose-500/[0.04] px-3 py-2.5">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-[3px] text-[9px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                      <RotateCcw size={9} /> Return details
                    </span>
                    <span className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-[3px] text-[9px] font-bold uppercase tracking-wider text-dark-text2">
                      {returnLabel[order.return_status]}
                    </span>
                  </div>

                  {/* The three dates and figures a returned order is actually
                    read for, labelled rather than left to be inferred from
                    position. `Returned on` is the latest refund date across
                    the order's lines — a partial return can span several. */}
                  <div className="mb-2 grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
                    {/* Only tiles that actually carry a value. A box reading
                      "Not recorded" is worse than no box: same space, same
                      pull on the eye, no answer. Refund amounts and dates
                      exist only for orders the refund sync has covered, so for
                      the rest these two simply do not render and the order
                      still shows what IS known. */}
                    {(([
                      { label: "Ordered on", value: prettyDate(order.created_at), hint: order.days_since_order != null ? `${order.days_since_order} days ago` : null, mono: false },
                      refundedLines.some(line => line.refund_date)
                        ? {
                          label: "Returned on",
                          value: prettyDate(refundedLines.map(line => line.refund_date).filter(Boolean).sort().slice(-1)[0]),
                          hint: null,
                          mono: false,
                        }
                        : null,
                      order.refunded_amount > 0
                        ? {
                          label: "Refunded",
                          value: money(order.refunded_amount, order.currency),
                          hint: `of ${money(order.order_total, order.currency)} paid`,
                          mono: true,
                        }
                        : null,
                      { label: "Kept (net)", value: order.needs_fx ? "USD conversion pending" : money(order.net_total, order.currency), hint: null, mono: true },
                    ].filter(Boolean)) as { label: string; value: string; hint: string | null; mono: boolean }[]).map(fact => (
                      <div key={fact.label} className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1.5">
                        <div className="text-[8.5px] font-bold uppercase tracking-wider text-dark-text3">{fact.label}</div>
                        <div className={`mt-0.5 truncate text-[11px] font-bold text-dark-text ${fact.mono ? "font-mono" : ""}`}>{fact.value}</div>
                        {fact.hint && <div className="truncate text-[9px] text-dark-text3">{fact.hint}</div>}
                      </div>
                    ))}
                  </div>

                  {refundedLines.length > 0 ? (
                    <div className="space-y-1">
                      {refundedLines.map((line, index) => (
                        <div key={`${orderKey}-ref-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-[10px]">
                          <span className="font-mono font-bold text-rose-700 dark:text-rose-300">{money(line.refunded_amount, order.currency)}</span>
                          <span className="min-w-0 max-w-[280px] truncate font-semibold text-dark-text" title={line.title}>{line.title}</span>
                          {line.color && (
                            <span className="rounded-md border border-amber-500/25 bg-amber-500/10 px-1.5 py-[1px] text-[9px] font-bold text-amber-800 dark:text-amber-300">
                              {line.color}{line.size ? ` / ${line.size}` : ""}
                            </span>
                          )}
                          {line.refund_date && (
                            <span className="inline-flex items-center gap-1 font-mono text-[9px] text-dark-text3">
                              <Calendar size={8} /> {prettyDate(line.refund_date)}
                            </span>
                          )}
                          <span className={`min-w-0 flex-1 truncate ${line.refund_reason ? "font-semibold text-dark-text2" : "italic text-dark-text3"}`}>
                            Reason: {line.refund_reason || "not recorded in Shopify"}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              {/* ── Order -> style -> variants ─────────────────────────
                A wholesale order is not a list of 24 different things; it is a
                handful of styles bought in a run of sizes. The flat table
                showed 24 near-identical rows whose only difference was the
                size, with the full product name repeated on every one — a list
                to scroll past rather than read.

                So an opened order now shows one row per STYLE, collapsed. The
                name is gone: the picture says what it is far faster, and the
                style number is the identifier people actually quote. Opening a
                style reveals its variants — the colours, sizes, SKUs and
                prices — which is the only place that detail is genuinely
                needed. */}
              {isOpen && (
                <div className="space-y-2.5 p-4">
                  {(() => {
                    const groups = new Map<string, {
                      key: string; style: string; title: string; image: string;
                      units: number; spend: number; refunded: number; lines: typeof order.lines;
                    }>();
                    order.lines.forEach(line => {
                      const styleKey = String(line.style_number || line.title || "").trim() || "unknown";
                      const group = groups.get(styleKey) || {
                        key: `${orderKey}::${styleKey}`,
                        style: line.style_number || "",
                        title: line.title || styleKey,
                        image: "",
                        units: 0, spend: 0, refunded: 0, lines: [] as typeof order.lines,
                      };
                      group.units += line.quantity;
                      group.spend += line.line_total;
                      group.refunded += line.refunded_amount;
                      if (!group.image && line.image_url) group.image = line.image_url;
                      group.lines.push(line);
                      groups.set(styleKey, group);
                    });

                    return Array.from(groups.values())
                      .sort((a, b) => b.units - a.units)
                      .map(group => {
                        const styleOpen = expandedStyleKeys.has(group.key);
                        const groupHasReturns = group.lines.some(line => line.refunded);
                        return (
                          <div key={group.key} className="rounded-md border border-dark-border bg-dark-bg">
                            {/* A `<div role="button">`, not a `<button>`. The
                              image used to be nested INSIDE the toggle button —
                              interactive content inside a button is invalid
                              HTML, and it is why clicking the photo did not
                              reliably open it. The row is now a plain container
                              that behaves as a button, so the image can be its
                              own control beside it rather than inside it. */}
                            <div
                              role="button"
                              tabIndex={0}
                              aria-expanded={styleOpen}
                              onClick={() => toggleStyleExpanded(group.key)}
                              onKeyDown={event => {
                                if (event.target !== event.currentTarget) return;
                                if (event.key !== "Enter" && event.key !== " ") return;
                                event.preventDefault();
                                toggleStyleExpanded(group.key);
                              }}
                              className={`flex w-full cursor-pointer items-center gap-4 px-4 py-3 text-left transition-colors duration-150 hover:bg-dark-bg3/60 ${styleOpen ? "border-b border-dark-border bg-dark-bg3/40" : ""}`}
                            >
                              <ChevronRight size={12} className={`shrink-0 text-dark-text3 transition-transform duration-150 ${styleOpen ? "rotate-90" : ""}`} />

                              {group.image ? (
                                <button
                                  type="button"
                                  aria-label={`Enlarge ${group.title}`}
                                  aria-haspopup="dialog"
                                  className="shrink-0 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
                                  onMouseEnter={event => showImagePeek(group.image, event.currentTarget)}
                                  onMouseLeave={closeImagePeek}
                                  onFocus={event => showImagePeek(group.image, event.currentTarget)}
                                  onBlur={closeImagePeek}
                                  onClick={event => {
                                    event.stopPropagation();
                                    closeImagePeek();
                                    setLightbox({ src: group.image, title: group.title });
                                  }}
                                >
                                  <img
                                    src={thumbUrl(group.image, 56)}
                                    alt={group.title}
                                    loading="lazy"
                                    className="h-14 w-14 cursor-zoom-in rounded-md object-cover ring-1 ring-dark-border transition-all duration-150 hover:-translate-y-0.5 hover:shadow-lg hover:ring-2 hover:ring-indigo-400/60"
                                  />
                                </button>
                              ) : (
                                <span className="grid h-14 w-14 shrink-0 place-items-center rounded-md bg-dark-bg3 text-dark-text3"><Package size={16} /></span>
                              )}

                              {/* Custom Shopify lines ("Sample", "Deposit") have no
                                style number; show their title instead of a dash. */}
                              {group.style ? (
                                <span className="shrink-0 rounded-md border border-violet-500/25 bg-violet-500/10 px-2 py-0.5 font-mono text-[12px] font-bold text-violet-700 dark:text-violet-300">
                                  {group.style}
                                </span>
                              ) : (
                                <span className="min-w-0 truncate text-[12px] font-semibold text-dark-text" title={group.title}>
                                  {group.title || "Custom item"}
                                </span>
                              )}

                              <span className="text-[10px] text-dark-text3">
                                {group.lines.length} variant{group.lines.length === 1 ? "" : "s"}
                              </span>

                              {/* ── The style row's two figures ─────────────────
                                These were a number with an 8px word stacked
                                under it — "2" over "QTY" — which is a chart
                                label, not a table value: two lines of type per
                                figure, neither aligned to anything, and the
                                labels so small they read as smudges.

                                They are label-and-value chips now, the same
                                split-pill the rest of this popup uses (the top
                                sizes chips, the reach-out counts): the name in
                                a tinted cell, the figure beside it behind a
                                divider, in the colour that column already owns
                                — Qty indigo and Total emerald, matching the
                                headers three rows down. One line, aligned, and
                                readable at a glance. */}
                              <div className="ml-auto flex shrink-0 items-center gap-2">
                                <span className="inline-flex items-stretch overflow-hidden rounded-md border border-indigo-500/30 text-[10px] font-bold">
                                  <span className="bg-indigo-500/10 px-2 py-0.5 uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Qty</span>
                                  <span className="border-l border-indigo-500/30 bg-indigo-500/[0.04] px-2 py-0.5 font-mono tabular-nums text-indigo-700 dark:text-indigo-300">
                                    {group.units}
                                  </span>
                                </span>
                                <span className="inline-flex items-stretch overflow-hidden rounded-md border border-emerald-500/30 text-[10px] font-bold">
                                  <span className="bg-emerald-500/10 px-2 py-0.5 uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Total</span>
                                  <span className="border-l border-emerald-500/30 bg-emerald-500/[0.04] px-2 py-0.5 font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                                    {money(group.spend, order.currency)}
                                  </span>
                                </span>
                                {group.refunded > 0 && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[9px] font-bold text-rose-700 dark:text-rose-300">
                                    <RotateCcw size={9} /> {money(group.refunded, order.currency)}
                                  </span>
                                )}
                              </div>
                            </div>

                            {styleOpen && (
                              <div className="overflow-x-auto rounded-b-md">
                                <ColorableTable id="CustomerMasterPage-1"><table className="w-full min-w-[520px] table-fixed border-collapse text-left">
                                  {/* Percentages, not `auto`. An `auto` first
                                    column swallowed all the slack, so SKU sat
                                    hard left while every other header was
                                    pushed into a cluster on the right with a
                                    void between them. Proportional widths keep
                                    each header directly over its own data. */}
                                  {/* The Return column only exists when this
                                    order actually has refund lines. Shopify's
                                    refund sync covers TDO, so for every other
                                    store the column was a header over a column
                                    of dashes — a promise of information the
                                    data cannot keep. Dropping it entirely is
                                    more honest than showing it empty, and the
                                    remaining columns widen to fill the space. */}
                                  <colgroup>
                                    {(groupHasReturns
                                      ? ["30%", "18%", "12%", "10%", "15%", "15%"]
                                      : ["36%", "22%", "14%", "12%", "16%"]
                                    ).map((w, i) => (
                                      <col key={i} style={{ width: w }} />
                                    ))}
                                  </colgroup>
                                  <thead>
                                    <tr>
                                      {/* PRICE, not Total. Every row in this table is one variant of one style
                                        in one order, and its quantity is almost always 1 —
                                        so "total" and "price" were the same number wearing
                                        the heading that answers the rarer question. The
                                        line total still exists where it means something:
                                        summed on the style row above, and on the order
                                        header above that. */}
                                      {([["SKU", "cyan"], ["Colour", "amber"], ["Size", "sky"], ["Qty", "indigo"], ["Price", "emerald"], ...(groupHasReturns ? [["Return", "rose"]] : [])] as [string, string][]).map(([label, tone]) => (
                                        <th key={label} className="border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center align-middle">
                                          {columnHeaderPill(label, tone)}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {group.lines.map((line, lineIndex) => (
                                      <tr
                                        key={`${group.key}-${line.sku || lineIndex}`}
                                        className="border-t border-dark-border/50 transition-colors duration-150 hover:bg-dark-bg3/50 h-10"
                                      >
                                        <td className="px-2 py-2 text-center">
                                          {line.sku ? (
                                            <span
                                              className={`inline-block max-w-full truncate rounded-md px-1.5 py-[1px] font-mono text-[10px] font-semibold ${line.sku_derived
                                                  ? "border border-dashed border-cyan-500/40 text-cyan-700/80 dark:text-cyan-300/80"
                                                  : "border border-cyan-500/25 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300"
                                                }`}
                                              title={line.sku_derived ? `${line.sku} — derived from this product's SKU pattern` : line.sku}
                                            >
                                              {line.sku}
                                            </span>
                                          ) : (
                                            <span className="text-[10px] text-dark-text3">-</span>
                                          )}
                                        </td>
                                        <td className="px-2 py-2 text-center">
                                          {line.color
                                            ? <span className="inline-block max-w-full truncate rounded-md border border-amber-500/25 bg-amber-500/10 px-1.5 py-[1px] text-[10px] font-bold text-amber-800 dark:text-amber-300">{line.color}</span>
                                            : <span className="text-[10px] text-dark-text3">-</span>}
                                        </td>
                                        <td className="px-2 py-2 text-center">
                                          {line.size
                                            ? <span className="rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 py-[1px] font-mono text-[10px] font-bold text-sky-700 dark:text-sky-300">{line.size}</span>
                                            : <span className="text-[10px] text-dark-text3">-</span>}
                                        </td>
                                        <td className="px-2 py-2 text-center font-mono text-xs font-bold text-dark-text">{line.quantity}</td>
                                        <td className="px-2 py-2 text-center">
                                          {/* The unit price is the figure now. The line total
                                            is shown underneath ONLY when the two differ —
                                            i.e. when more than one was bought — so a row
                                            never prints the same number twice. */}
                                          <div className="font-mono text-[11px] font-bold text-dark-text">{money(line.unit_price, order.currency)}</div>
                                          {line.quantity > 1 && (
                                            <div className="font-mono text-[9px] text-dark-text3">{money(line.line_total, order.currency)} total</div>
                                          )}
                                        </td>
                                        {groupHasReturns && (
                                          <td className="px-2 py-2 text-center">
                                            {line.refunded ? (
                                              <div className="inline-flex flex-col items-center gap-0.5">
                                                <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-1.5 py-[1px] font-mono text-[10px] font-bold text-rose-700 dark:text-rose-300">
                                                  <RotateCcw size={9} /> {money(line.refunded_amount, order.currency)}
                                                </span>
                                                {line.refund_date && (
                                                  <span className="font-mono text-[9px] text-dark-text3">{prettyDate(line.refund_date)}</span>
                                                )}
                                              </div>
                                            ) : (
                                              <span className="text-[10px] text-dark-text3">-</span>
                                            )}
                                          </td>
                                        )}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table></ColorableTable>
                              </div>
                            )}
                          </div>
                        );
                      });
                  })()}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderCustomerOrderDetailsSection = () => (
    <PageLoadingBoundary loading={orderDetailsState === "loading" && !orderDetails} compact skeleton={<PageSkeleton name="Order details" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-4"><SkBlock width={150} height={20} /><div className="flex gap-3">{[86, 130, 150, 92].map(width => <SkBlock key={width} width={width} height={26} />)}</div><div className="space-y-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-3 rounded-md border border-dark-border p-4"><SkBlock width={13} height={13} /><SkBlock width={86} height={12} /><SkBlock width={130} height={12} /><SkBlock width={150} height={18} /><SkBlock width={92} height={12} className="ml-auto" /></div>)}</div></div></PageSkeleton>}>
      {renderCustomerOrderDetailsSectionContent()}
    </PageLoadingBoundary>
  );

  /* The Analytics tab body, as a renderer.
     It was an inline IIFE in the tab, and the Overview board was handed
     `analyticsSlot: null` — so a pushed Analytics card had literally
     nothing to draw and came up blank. One implementation, called from
     both places, so the card shows exactly what the tab shows.
     Takes `c` because the Whiteboard binds cards to their own customer. */
  const renderCustomerAnalyticsSectionContent = (c: any, part: "all" | "chart" | "styles" = "all") => {
    /* ── Nothing is drawn from half the data ────────────────
       This tab is built ENTIRELY from `/order-details`, and it
       had no loading state — Order Details had one, Analytics
       never did. So while that request was in flight the whole
       model was computed from `orderDetails = null` and the tab
       rendered a real chart with no bars, a Styles Bought sheet
       with no rows and KPI tiles reading $0, then snapped to the
       truth when the response landed.

       That is both complaints at once: "Styles Bought always
       takes to load" (it was showing an empty sheet, not a
       loading one) and "the graph only appears after I change a
       filter" (any state change re-rendered it, and by then the
       data had arrived).

       Returning early also SKIPS building the 1,800-line model
       against empty data — work whose only output was a screen
       full of zeros. */
    if (orderDetailsState === "loading" && !orderDetails) {
      return null;
    }

    /* A failed load is not an empty customer. Without this the
       tab renders $0 spend and no styles for someone who has
       bought for years, which reads as data loss rather than as
       a request that did not come back. */
    if (orderDetailsState === "error" && !orderDetails) {
      return (
        <div className="flex flex-col items-center gap-2.5 rounded-md border border-amber-500/30 bg-amber-500/[0.06] px-4 py-12 text-center">
          <span className="grid h-11 w-11 place-items-center rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <AlertTriangle size={18} />
          </span>
          <div className="text-[12px] font-semibold text-amber-800 dark:text-amber-300">
            Could not read this customer's orders
          </div>
          <div className="max-w-[320px] text-[10.5px] leading-relaxed text-amber-700/80 dark:text-amber-400/80">
            The analytics on this tab are built from their order history, so nothing is shown rather than a misleading zero.
          </div>
          <button
            type="button"
            onClick={() => loadOrderDetails(c)}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-2.5 text-[10px] font-bold text-dark-text2 transition-colors duration-150 hover:text-dark-text"
          >
            <RefreshCw size={11} /> Try again
          </button>
        </div>
      );
    }

    const hasRevenue = getDailyDataForStore(c, graphStore).length > 0;
    const orderEvents = getOrderEventsForGraph(c, graphStore, graphPeriod, "all");

    const styleStart = new Date();
    styleStart.setHours(0, 0, 0, 0);
    const styleWindowDays = GRAPH_PERIOD_DAYS[graphPeriod];
    if (styleWindowDays) {
      styleStart.setDate(styleStart.getDate() - (styleWindowDays - 1));
    } else if (isMonthlyGraphPeriod(graphPeriod)) {
      styleStart.setMonth(styleStart.getMonth() - 11, 1);
    } else if (graphPeriod === "5y") {
      styleStart.setFullYear(styleStart.getFullYear() - 4, 0, 1);
    } else {
      /* All time — reach back far enough to cover the oldest
         order in the data (2016 at the time of writing) with
         room to spare. */
      styleStart.setFullYear(2000, 0, 1);
    }
    const styleEnd = new Date();
    styleEnd.setHours(23, 59, 59, 999);

    const filteredOrders = c._merged && Array.isArray(c._rows)
      ? (graphStore === "all" ? topOrders(c) : topOrders(c).filter((o: any) => o._store === graphStore || o.store === graphStore))
      : topOrders(c);

    /* ── Only pay for the view you are looking at ──────────
       Building the style map walks every line item of every
       order and runs the style-code regex plus a hint lookup on
       each one — hundreds of iterations for a wholesale
       customer. It has no memoisation, so it re-ran on EVERY
       render of this page, which is what made the tab slow to
       open and sluggish afterwards.

       It is only needed by the "By style" view and its table.
       In "By order" — the default — it is skipped entirely, and
       the order pass below reads the already-fetched enriched
       payload instead. */
    const needsStyleModel = graphMode === "styles";

    const stylesForAnalytics = !needsStyleModel ? [] : (() => {
      const styleMap: Record<
        string,
        {
          title: string;
          fullTitles: string[];
          style_number?: string;
          image_url?: string;
          quantity: number;
          total_revenue: number;
          price: number;
          ordersCount: number;
          purchases: {
            order_name: string;
            created_at: string;
            variant_title: string;
            quantity: number;
            price: number;
            product_title: string;
            revenue?: number;
            style_number?: string;
            store?: string;
          }[];
        }
      > = {};
      filteredOrders.forEach(order => {
        const orderDate = String(order.created_at || order.date || "").slice(0, 10);
        const parsedOrderDate = new Date(`${orderDate}T00:00:00`);
        if (!orderDate || Number.isNaN(parsedOrderDate.getTime()) || parsedOrderDate < styleStart || parsedOrderDate > styleEnd) return;
        if (Array.isArray(order.products)) {
          const stylesSeenInThisOrder = new Set<string>();

          order.products.forEach((p: any) => {
            const orderStore = String(order?._store || order?.store || c.store || "").trim().toUpperCase();
            const titleHintKey = customerProductStyleHintKey(p.title);
            const hintedStyle = shopifyStyleHints[customerOrderStyleHintKey(orderStore, order?.order_name)]?.[titleHintKey]
              || Object.values(shopifyStyleHints).find((hints) => hints?.[titleHintKey])?.[titleHintKey];
            const rawStyle = p.style_number || hintedStyle || extractCustomerStyleFromSkuOrTitle(p.sku || p.variant_title, p.title);
            const styleNumber = rawStyle !== "Unknown Style" && isCustomerStyleCandidate(rawStyle) ? rawStyle : "";
            const originalTitle = p.title || "Unknown Product";
            const styleKey = styleNumber || fallbackCustomerStyleLabel(p.title);
            const qty = Number(p.quantity) || 0;
            if (qty <= 0) return;
            const price = Number(p.price) || 0;
            if (!styleMap[styleKey]) {
              styleMap[styleKey] = {
                title: styleNumber ? originalTitle : styleKey,
                style_number: styleNumber || undefined,
                fullTitles: [],
                image_url: p.image_url,
                quantity: 0,
                total_revenue: 0,
                price: price,
                ordersCount: 0,
                purchases: []
              };
            }
            styleMap[styleKey].quantity += qty;
            styleMap[styleKey].total_revenue += qty * price;

            if (!styleMap[styleKey].fullTitles.includes(originalTitle)) {
              styleMap[styleKey].fullTitles.push(originalTitle);
            }

            if (!stylesSeenInThisOrder.has(styleKey)) {
              stylesSeenInThisOrder.add(styleKey);
              styleMap[styleKey].ordersCount += 1;
            }

            styleMap[styleKey].purchases.push({
              order_name: order.order_name || "-",
              created_at: order.created_at || "-",
              variant_title: p.variant_title || "",
              quantity: qty,
              price: price,
              product_title: originalTitle,
              revenue: qty * price,
              style_number: styleNumber || undefined,
              store: order._store || order.store || orderStore || c.store,
            });
          });
        }
      });

      return Object.values(styleMap).sort((a, b) => b.quantity - a.quantity);
    })();

    /* ── ORDER-BASED MODEL ────────────────────────────────
       The graph and the table below it are built from ORDERS,
       not style numbers. A style tells you what was bought; an
       order tells you what actually happened — what it cost,
       how many items were in it, and whether any of it came
       back. Style numbers are not lost: they appear inside
       each order's line items in the drill-down.

       Both series come from this one list, so the revenue
       curve and the order line always reconcile with the
       table underneath them. The older chart drew revenue
       from `shopify_revenue_daily`, a separate stored series,
       while counting styles from the order blob — two sources
       that could disagree with no way to tell which was
       right. */
    const orderRowMap = new Map<string, {
      key: string; order_name: string; store: string; created_at: string;
      units: number; items: number; spend: number; images: string[];
      lines: { image: string; title: string; style: string; sku: string; color: string; size: string; quantity: number; price: number; paid_price: number }[];
    }>();
    /* `drafts` and `currencies` ride along so the tooltip can
       say WHAT the bar is made of — a wholesale draft total, or
       an order paid in another currency — instead of leaving a
       $3,213 column looking like one very expensive dress. */
    /* One pass over the raw orders so the bucket walk can ask
       "is this order a draft, and what was it paid in?" without
       re-scanning the blob per bucket. */
    const orderSourceByName = new Map<string, { isDraft: boolean; draftRef: string; paidCurrency: string; paidAmount: number; draftItems: number; needsFx: boolean }>();
    topOrders(c).forEach((o: any) => {
      const lines = o?.products || [];
      const isDraft = lines.length > 0 && lines.every((l: any) => isDraftLine(l));
      orderSourceByName.set(String(o?.order_name || "").trim(), {
        isDraft,
        draftRef: String(o?.draft_ref || draftRef(lines[0]?.title) || ""),
        paidCurrency: String(o?.paid_currency || o?.currency || "USD").toUpperCase(),
        paidAmount: Number(o?.paid_amount || o?.revenue || 0),
        /* No USD side: either the sync flagged it, or this row
           predates the fix and still carries a foreign figure
           in the `currency` field. */
        needsFx: Boolean(o?.needs_fx) || String(o?.currency || "USD").toUpperCase() !== "USD",
        draftItems: Number(o?.draft_item_count || 0),
      });
    });

    const orderBucketMap = new Map<string, {
      orders: Set<string>; revenue: number; units: number; names: string[];
      drafts: Set<string>; currencies: Set<string>;
      /* Set only while an order in this bucket has NO USD side.
         Until a re-sync supplies one, the figure is not dollars
         and must not be printed with a "$". */
      /* What the buyer was charged, in their own currency, so
         the tooltip can print "$430.38 (Ft132,425.00 HUF)" the
         way Shopify does. */
      paidTotal: number; paidCurrency: string;
    }>();

    const styleBucketMap = new Map<string, { quantity: number; revenue: number; styles: Set<string> }>();
    const graphStyleRowMap = new Map<string, { style: string; quantity: number; spend: number; orders: { store: string; order_name: string; created_at: string; quantity: number }[] }>();
    const bucketForDate = (dateValue: string) => {
      const date = String(dateValue || "").slice(0, 10);
      const parsed = new Date(`${date}T00:00:00`);
      if (!date || Number.isNaN(parsed.getTime())) return "";
      /* 5-year used to bucket by whole YEAR, which collapsed a
         customer's entire buying pattern into five columns —
         someone who ordered in March and again in November read
         as one bar. Quarters keep the axis short enough to
         label while showing WHEN in the year they bought. */
      /* "Q1 25" is finance shorthand nobody outside the team
         reads at a glance. The months it covers are the actual
         answer, so the label says them. */
      /* Months, not quarters. A quarter hid WHEN in the year
         they bought and its label ("Jan-Mar 2025") was long
         enough to collide on the axis. `Mar 2025` is shorter,
         needs no decoding, and gives three times the detail. */
      return graphPeriod === "5y" || graphPeriod === "all"
        ? parsed.toLocaleDateString("en-US", { month: "short", year: "numeric" })
        : isMonthlyGraphPeriod(graphPeriod)
          ? parsed.toLocaleDateString("en-US", { month: "short", year: "2-digit" })
          : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    };
    if (needsStyleModel) stylesForAnalytics.forEach((style: any) => {
      const styleLabel = style?.style_number ? `#${style.style_number}` : (style?.title || "Unknown Style");
      (Array.isArray(style?.purchases) ? style.purchases : [])
        .filter((purchase: any) => {
          const date = String(purchase?.created_at || "").slice(0, 10);
          const parsed = new Date(`${date}T00:00:00`);
          return !!date && !Number.isNaN(parsed.getTime()) && parsed >= styleStart && parsed <= styleEnd;
        })
        .forEach((purchase: any) => {
          const qty = Number(purchase?.quantity || 0);
          const spend = Number(purchase?.revenue ?? (qty * Number(purchase?.price || 0)));
          const bucket = bucketForDate(purchase?.created_at);
          if (bucket) {
            const bucketRow = styleBucketMap.get(bucket) || { quantity: 0, revenue: 0, styles: new Set<string>() };
            bucketRow.quantity += qty;
            bucketRow.revenue += spend;
            bucketRow.styles.add(styleLabel);
            styleBucketMap.set(bucket, bucketRow);
          }
          const row: { style: string; quantity: number; spend: number; orders: { store: string; order_name: string; created_at: string; quantity: number }[] } =
            graphStyleRowMap.get(styleLabel) || { style: styleLabel, quantity: 0, spend: 0, orders: [] };
          row.quantity += qty;
          row.spend += spend;
          const ordName = purchase?.order_name || "-";
          const ordDate = purchase?.created_at || "-";
          const ordStore = purchase?.store || c.store || "-";
          const existingOrd = row.orders.find(o => o.order_name === ordName && o.created_at === ordDate && o.store === ordStore);
          if (existingOrd) {
            existingOrd.quantity += qty;
          } else {
            row.orders.push({ store: ordStore, order_name: ordName, created_at: ordDate, quantity: qty });
          }
          graphStyleRowMap.set(styleLabel, row);
        });
    });

    /* One pass over the same date-filtered orders, aggregating
       by ORDER rather than by style. Kept separate from the
       style pass above so the two models never entangle —
       `stylesForAnalytics` still feeds the KPI totals. */
    filteredOrders.forEach((order: any) => {
      const orderDate = String(order.created_at || order.date || "").slice(0, 10);
      const parsed = new Date(`${orderDate}T00:00:00`);
      if (!orderDate || Number.isNaN(parsed.getTime()) || parsed < styleStart || parsed > styleEnd) return;

      const orderName = String(order.order_name || "-");
      const orderStore = String(order._store || order.store || c.store || "").trim().toUpperCase();
      /* Store is part of the key: an order number is unique
         only WITHIN a store, so a merged customer can hold the
         same number twice. */
      const key = `${orderStore}::${orderName}`;

      const row = orderRowMap.get(key) || {
        key, order_name: orderName, store: orderStore, created_at: orderDate,
        units: 0, items: 0, spend: 0, lines: [] as any[], images: [] as string[],
      };

      (Array.isArray(order.products) ? order.products : []).forEach((product: any) => {
        const qty = Number(product.quantity) || 0;
        if (qty <= 0) return;
        const price = Number(product.price) || 0;
        const variant = String(product.variant_title || "");
        const cut = variant.lastIndexOf("/");
        row.units += qty;
        row.items += 1;
        row.spend += qty * price;
        const image = String(product.image_url || "").trim();
        /* A few thumbnails per order, de-duplicated: a
           wholesale order of the same dress in nine sizes
           should show one picture, not nine. */
        if (image && !row.images.includes(image) && row.images.length < 4) row.images.push(image);
        row.lines.push({
          image,
          title: product.title || "Unknown Product",
          style: product.style_number || extractCustomerStyleFromSkuOrTitle(product.sku || product.variant_title, product.title) || "",
          sku: product.sku || "",
          /* Same last-slash split the backend uses — colours
             such as "Nude/Multi" contain a slash themselves. */
          color: cut > -1 ? variant.slice(0, cut).trim() : variant.trim(),
          size: cut > -1 ? variant.slice(cut + 1).trim() : "",
          quantity: qty,
          price,
          /* What was actually CHARGED for this line. It was
             being dropped here, so the styles sheet fell back
             to the USD figure and then labelled it with the
             foreign code — printing a dollar amount as though
             it were forints. */
          paid_price: Number(product.paid_price) || 0,
        });
      });

      if (!row.items) return;
      orderRowMap.set(key, row);

      const bucket = bucketForDate(orderDate);
      if (bucket) {
        const bucketRow = orderBucketMap.get(bucket)
          || {
            orders: new Set<string>(), revenue: 0, units: 0, names: [],
          drafts: new Set<string>(), currencies: new Set<string>(), paidTotal: 0, paidCurrency: ""
        };
        if (!bucketRow.orders.has(key)) {
          bucketRow.orders.add(key);
          bucketRow.names.push(orderName);
          const src = orderSourceByName.get(String(orderName).trim());
          if (src?.isDraft) bucketRow.drafts.add(src.draftRef || orderName);
          if (src?.paidCurrency && src.paidCurrency !== "USD") {
            bucketRow.currencies.add(src.paidCurrency);
            bucketRow.paidTotal += src.paidAmount || 0;
            bucketRow.paidCurrency = src.paidCurrency;
          }
        }
        bucketRow.revenue += row.spend - (orderBucketMap.get(bucket)?.orders.has(key) ? 0 : 0);
        bucketRow.units += row.units;
        orderBucketMap.set(bucket, bucketRow);
      }
    });

    /* Bucket revenue is summed from the finished rows, not
       accumulated during the walk — an order split across two
       source rows (a merged customer) would otherwise be
       counted once per fragment. */
    orderBucketMap.forEach(bucketRow => { bucketRow.revenue = 0; bucketRow.units = 0; });
    Array.from(orderRowMap.values()).forEach(row => {
      const bucket = bucketForDate(row.created_at);
      const bucketRow = bucket ? orderBucketMap.get(bucket) : null;
      if (bucketRow) {
        bucketRow.revenue += row.spend;
        bucketRow.units += row.units;
      }
    });

    /* Returns come from the Order Details payload, which is
       already loaded and cached for this customer. Matched on
       order name so the graph table can show what came back
       without a second request or a second refund model. */
    const returnByOrder = new Map<string, { status: string; refunded: number }>();
    (orderDetails?.orders || []).forEach(o => {
      returnByOrder.set(String(o.order_name || "").replace(/^#/, "").toLowerCase(), {
        status: o.return_status, refunded: o.refunded_amount,
      });
    });

    const analyticsOrderCount = stylesForAnalytics.reduce((sum, style) => sum + style.ordersCount, 0);

    const baseChartData = graphPeriod === "5y" || graphPeriod === "all"
      ? getYearlyRevenueData(c, graphStore)
      : isMonthlyGraphPeriod(graphPeriod)
        ? getMonthlyRevenueData(c, graphStore)
        : get30DaysDailyData(c, graphStore);
    /* `baseChartData` is kept ONLY for the x-axis skeleton —
       it supplies every bucket in the period, including the
       ones with no orders, so the axis does not silently skip
       quiet months. Every plotted VALUE is replaced from the
       order list, so the two series and the table below cannot
       disagree. */
    /* ── One source of truth for orders ────────────────────
       Analytics used to rebuild its own order rows from the raw
       `shopify_top_orders` blob, while Order Details read the
       enriched `/order-details` endpoint. The blob carries NO
       sku for WDO/KOS/IA, so the same order showed its SKUs in
       one tab and blanks in the other — which is exactly the
       discrepancy between the two screenshots.

       When the enriched payload is loaded (it is prefetched on
       popup open) its orders win: they carry the resolved SKU,
       colour, size, refund amount and return status. The blob
       stays as the fallback for the brief moment before it
       arrives, so the graph never blanks out. */
    const enrichedRows = (orderDetails?.orders || [])
      .filter(order => {
        const date = String(order.created_at || "").slice(0, 10);
        const parsed = new Date(`${date}T00:00:00`);
        if (!date || Number.isNaN(parsed.getTime())) return false;
        if (parsed < styleStart || parsed > styleEnd) return false;
        if (graphStore !== "all" && String(order.store || "").toUpperCase() !== String(graphStore).toUpperCase()) return false;
        return true;
      })
      .map(order => ({
        key: `${String(order.store || "").toUpperCase()}::${order.order_name}`,
        order_name: order.order_name,
        store: String(order.store || "").toUpperCase(),
        created_at: order.created_at,
        units: order.units_count,
        items: order.items_count,
        spend: order.order_total,
        images: Array.from(
          new Set(order.lines.map(line => line.image_url).filter(Boolean) as string[]),
        ).slice(0, 4),
        lines: order.lines.map(line => ({
          image: line.image_url || "",
          title: line.title,
          style: line.style_number || "",
          sku: line.sku || "",
          color: line.color || "",
          size: line.size || "",
          quantity: line.quantity,
          price: line.unit_price,
          original_price: line.original_unit_price || 0,
          paid_price: line.paid_unit_price || 0,
          product_deleted: Boolean(line.product_deleted),
          is_charge: Boolean(line.is_charge),
        })),
        return_status: order.return_status,
        refunded: order.refunded_amount,
      }));

    const graphOrderRows = (enrichedRows.length ? enrichedRows : Array.from(orderRowMap.values())
      .map(row => {
        const existing = row as any;
        if (existing.return_status !== undefined) return existing;
        const ret = returnByOrder.get(row.order_name.replace(/^#/, "").toLowerCase());
        return { ...row, return_status: ret?.status || "none", refunded: ret?.refunded || 0 };
      }))
      .sort((x: any, y: any) => {
        const dir = graphStyleSort.dir === "desc" ? -1 : 1;
        const primary = graphStyleSort.key === "spend"
          ? x.spend - y.spend
          : x.units - y.units;
        if (primary !== 0) return primary * dir;
        /* Ties fall back to newest first, which is the order a
           history is naturally read in. */
        return String(y.created_at).localeCompare(String(x.created_at));
      });

    /* Re-bucket from the SAME rows the table renders.
       `orderBucketMap` above is built from the raw
       `shopify_top_orders` blob, which carries only a capped
       slice of the history — so the chart was drawn from fewer
       orders than the list beneath it, and a customer with
       orders across Oct 2025 to Aug 2026 got an axis spanning
       three months. Rebuilding here means the curve, the axis
       range and the table can only ever agree. */
    if (enrichedRows.length) {
      orderBucketMap.clear();
      graphOrderRows.forEach((row: any) => {
        const bucket = bucketForDate(row.created_at);
        if (!bucket) return;
        const entry = orderBucketMap.get(bucket)
          || {
            orders: new Set<string>(), revenue: 0, units: 0, names: [] as string[],
          drafts: new Set<string>(), currencies: new Set<string>(), paidTotal: 0, paidCurrency: ""
        };
        if (!entry.orders.has(row.key)) {
          entry.orders.add(row.key);
          entry.names.push(row.order_name);
          // Same enrichment on this path, or the enriched-rows
          // branch would drop the draft and currency tags.
          const src = orderSourceByName.get(String(row.order_name).trim());
          if (src?.isDraft) entry.drafts.add(src.draftRef || row.order_name);
          if (src?.paidCurrency && src.paidCurrency !== "USD") {
            entry.currencies.add(src.paidCurrency);
            entry.paidTotal += src.paidAmount || 0;
            entry.paidCurrency = src.paidCurrency;
          }
        }
        entry.revenue += row.spend || 0;
        entry.units += row.units || 0;
        orderBucketMap.set(bucket, entry);
      });
    }

    /* The axis is generated from the period rather than taken
       from `baseChartData`, whose buckets are yearly for 5y and
       would no longer line up with the quarterly keys above.
       Generating it also guarantees empty periods still appear,
       so a gap in buying is visible rather than skipped. */
    const axisBuckets: string[] = (() => {
      const out: string[] = [];
      const cursor = new Date(styleStart);
      if (graphPeriod === "5y" || graphPeriod === "all") {
        cursor.setDate(1);
        while (cursor <= styleEnd) {
          out.push(cursor.toLocaleDateString("en-US", { month: "short", year: "numeric" }));
          cursor.setMonth(cursor.getMonth() + 1);
        }
      } else if (isMonthlyGraphPeriod(graphPeriod)) {
        cursor.setDate(1);
        while (cursor <= styleEnd) {
          out.push(cursor.toLocaleDateString("en-US", { month: "short", year: "2-digit" }));
          cursor.setMonth(cursor.getMonth() + 1);
        }
      } else {
        while (cursor <= styleEnd) {
          out.push(cursor.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
          cursor.setDate(cursor.getDate() + 1);
        }
      }
      return out;
    })();

    /* Trim the dead ends. A 5-year window drew Q1 22 through
       Q3 26 whether or not the customer existed then, so a
       single order sat marooned in eighteen empty quarters. The
       axis now starts one period before their first order and
       ends one after their last, which is the range that says
       something — while keeping a period of breathing room so
       the curve does not begin hard against the edge. */
    const activeBuckets = new Set(
      Array.from(orderBucketMap.entries())
        .filter(([, bucket]) => bucket.orders.size > 0)
        .map(([name]) => name),
    );
    const firstActive = axisBuckets.findIndex(name => activeBuckets.has(name));
    const lastActive = axisBuckets.map(name => activeBuckets.has(name)).lastIndexOf(true);
    const trimmedBuckets = firstActive === -1
      ? axisBuckets
      : axisBuckets.slice(Math.max(0, firstActive - 1), Math.min(axisBuckets.length, lastActive + 2));

    const chartData = trimmedBuckets.map(name => {
      const point = { name } as any;
      const bucket = orderBucketMap.get(name);
      const styleBucket = styleBucketMap.get(name);
      const orders = orderEvents.filter(order => order.bucket === name);
      return {
        ...point,
        revenue: Math.round(bucket?.revenue || 0),
        orderCount: bucket?.orders.size || 0,
        unitCount: bucket?.units || 0,
        orderNames: bucket ? bucket.names.slice(0, 8) : [],
        draftRefs: bucket ? Array.from(bucket.drafts).slice(0, 4) : [],
        draftCount: bucket ? bucket.drafts.size : 0,
        currencies: bucket ? Array.from(bucket.currencies) : [],
        paidTotal: bucket ? bucket.paidTotal : 0,
        paidCurrency: bucket ? bucket.paidCurrency : "",
        styleQty: styleBucket?.quantity || 0,
        styleRevenue: Math.round(styleBucket?.revenue || 0),
        styleLabels: styleBucket ? Array.from(styleBucket.styles).slice(0, 8) : [],
        orderEvents: orders,
        orderTotal: orders.reduce((sum, order) => sum + order.amount, 0),
      };
    });

    /* A running total rather than per-period bars/peaks. Per
       period, a customer who orders steadily draws a flat
       sawtooth that says nothing about the relationship
       growing; cumulatively the line only ever rises, and its
       STEEPNESS is the thing being judged — a flattening line
       means they stopped buying. Each point still carries that
       period's own figures in the tooltip, so nothing is lost.
       Computed after `chartData` so it can walk it in order. */
    let runningSpend = 0;
    let runningOrders = 0;
    let runningUnits = 0;
    // Carried alongside the USD running total so "Total to date"
    // can be stated in the currency the customer actually paid.
    let runningPaid = 0;
    chartData.forEach((point: any) => {
      runningSpend += point.revenue || 0;
      runningOrders += point.orderCount || 0;
      runningUnits += point.unitCount || 0;
      runningPaid += point.paidTotal || 0;
      point.cumulativePaid = Math.round(runningPaid);
      point.cumulativeSpend = Math.round(runningSpend);
      point.cumulativeOrders = runningOrders;
      point.cumulativeUnits = runningUnits;
    });

    /* ── Product view ──────────────────────────────────────
       "Give me a product view just like with the picture and
       then tell me this is the style number, they bought this
       much quantity, and how much they bought it for."

       Flat — one row per garment bought, carrying the order it
       came from. Grouping by style would have been tidier but
       would have dropped the order number, and that is where a
       conversation with the customer starts. Built from the
       enriched payload the tab already holds, so it costs no
       extra request and cannot disagree with Order Details. */
    const productLines = graphOrderRows.flatMap((order: any) => {
      /* Draft facts belong to the ORDER, not to a line. They
         were being read straight off the line — where they have
         never existed — so `draft_item_count` was permanently
         undefined and the sheet's "N items in draft" could not
         render for anyone. Taken from the same per-order map
         the chart tooltip reads, so the two always agree. */
      const src = orderSourceByName.get(String(order.order_name || "").trim());
      return (order.lines || []).map((line: any) => ({
        ...lineCharge(line, src),
        orderKey: order.key,
        orderName: order.order_name,
        orderDate: order.created_at,
        /* Which Shopify to ask when a draft row is opened. A
           draft reference is unique only within a store. */
        store: order.store || "",
        image: line.image || "",
        title: line.title || "",
        sku: line.sku || "",
        style: line.style || "",
        color: line.color || "",
        size: line.size || "",
        quantity: line.quantity || 0,
        original_price: line.original_price || 0,
        product_deleted: Boolean(line.product_deleted),
        is_charge: Boolean(line.is_charge),
        draft_ref: src?.draftRef || "",
        draft_item_count: src?.draftItems || 0,
      }));
    }).sort((a: any, b: any) => String(b.orderDate).localeCompare(String(a.orderDate)));

    /* One row per STYLE, which is what the sheet under the
       graph now shows. Quantity sums across every order; the
       price is kept as a min/max rather than averaged, because
       a style that sold at $39 once and $64 another time is a
       fact worth seeing, not one to smooth away. */
    /* Every day this customer actually ordered on, with how
       many styles landed that day. Ordered by the SAME control
       that orders the sheet: pick "Latest first" and the newest
       date is the first option, "Oldest first" and it is the
       last — so the two filters never contradict each other.
       Under the two non-date sorts the list stays newest-first,
       which is the useful default for finding a recent order. */
    const styleSheetDayOptions = (() => {
      const counts = new Map<string, number>();
      productLines.forEach((line: any) => {
        const day = String(line.orderDate || "").slice(0, 10);
        if (!day) return;
        counts.set(day, (counts.get(day) || 0) + 1);
      });
      const days = Array.from(counts.keys()).sort((a, b) =>
        styleSheetSort === "oldest" ? a.localeCompare(b) : b.localeCompare(a),
      );
      return [
        { value: "", label: `All dates`, hint: `${days.length}` },
        ...days.map(d => ({
          value: d,
          label: splitOrderDay(d),
          hint: `${counts.get(d)} item${counts.get(d) === 1 ? "" : "s"}`,
        })),
      ];
    })();

    /* ── Drafted pieces ARE sheet rows ─────────────────────
       A paid wholesale draft reaches us as ONE custom line —
       "Draft Order D735, $3,213 x 1" — which is why this sheet
       could only ever show a single amber lump where 47 dresses
       had been bought. The pieces used to live in a dialog; the
       director's call is that they belong in the sheet itself,
       grouped by style like every other purchase.

       So each draft lump is REPLACED by its own lines before the
       grouping runs. Replaced, not added alongside: the lump and
       its pieces are the same money, and keeping both would
       double every drafted customer's spend and unit count.

       The pieces are already local — every draft is warmed from
       `app.db` when the popup opens — and a draft that has not
       arrived (or cannot be read) keeps its lump row, so the
       sheet degrades to exactly what it showed before rather
       than losing the order. */
    /* ── A draft that already became an order ──────────────
       When Shopify COMPLETES a draft it creates a real order
       holding the same garments (D3042 became #158824). The
       payments for that draft ("Remaining Balance D3042") are
       separate orders again. Expanding those payments into the
       draft's garments therefore counted every piece twice —
       qty 2 and "2 orders" for a dress bought once.

       So a draft is only expanded when its garments are NOT
       already on file: if every piece's SKU appears as a real
       line in this customer's orders from the same store within
       a few days of the payment, the garments are already
       counted and the payment line is dropped instead. */
    const skuKey = (v: unknown) => String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
    const realSkusByStore = new Map<string, { sku: string; day: number }[]>();
    productLines.forEach((line: any) => {
      if (isDraftLine(line) || !skuKey(line.sku)) return;
      const list = realSkusByStore.get(String(line.store || "")) || [];
      list.push({ sku: skuKey(line.sku), day: dateMs(String(line.orderDate || "").slice(0, 10)) });
      realSkusByStore.set(String(line.store || ""), list);
    });
    const DRAFT_MATCH_WINDOW_MS = 7 * 86_400_000;
    const draftAlreadyOrdered = (pieces: any[], store: string, paidOn: string) => {
      const real = realSkusByStore.get(store);
      const paid = dateMs(String(paidOn || "").slice(0, 10));
      if (!real || !paid || pieces.length === 0) return false;
      return pieces.every(piece => {
        const sku = skuKey(piece.sku);
        return Boolean(sku) && real.some(r => r.sku === sku && Math.abs(r.day - paid) <= DRAFT_MATCH_WINDOW_MS);
      });
    };

    const expandedSheetLines = (() => {
      let expandedAny = false;
      const out = productLines.flatMap((line: any) => {
        if (!isDraftLine(line)) return [line];
        const ref = String(line.draft_ref || draftRefStrict(line.title) || "");
        const store = String(line.store || "");
        if (!ref || !store) return [line];
        const pieces = draftPayloads[draftKeyOf(store, ref, String(line.orderName || ""))]?.data?.draft?.products;
        if (!pieces || pieces.length === 0) return [line];
        expandedAny = true;
        if (draftAlreadyOrdered(pieces, store, line.orderDate)) return [];
        return pieces.map(piece => ({
          ...line,
          /* Now a real garment, so it must stop being treated as
             a draft LUMP: `isDraftLine` keys off a missing product
             AND a D-reference, and both are cleared here so the
             piece groups and sorts as the garment it is. */
          draft_ref: "",
          draft_item_count: 0,
          /* But it must not lose where it CAME from. This is what
             the row's D-tag and the "Drafts only" filter read —
             without it, expanding the lump silently emptied that
             filter, because the only thing it had ever matched on
             was the lump itself. */
          fromDraft: true,
          fromDraftRef: ref,
          product_id: piece.product_id,
          sku: piece.sku,
          style: piece.style_number || piece.sku || piece.title,
          title: piece.title,
          image: piece.image_url || "",
          quantity: Number(piece.quantity) || 0,
          price: Number(piece.price) || 0,
          original_price: Number((piece as any).original_price) || 0,
          paid_price: Number(piece.paid_price) || 0,
          paid_currency: piece.paid_currency || line.paid_currency || "USD",
          /* The settle date of the order that paid it — the date
             this customer actually bought these garments. */
          orderDate: line.orderDate,
          orderName: line.orderName,
        }));
      });
      return expandedAny ? out : productLines;
    })();

    /* Every GARMENT stays on the sheet — including ones whose product
       was later deleted from Shopify (their style comes from the
       SKU the order kept; only the picture can be missing). What is
       left out are CHARGES typed in as items — "DHL Shipping",
       "Faire Commission Fee", "Tax" — flagged `is_charge` in the
       database: they have no style because they are not styles. The
       order, chart and spend still include them. */
    const sheetLines = expandedSheetLines.filter((line: any) => {
      if (line.is_charge) return false;
      // A draft lump opens into its garments, so it stays.
      if (isDraftLine(line)) return true;
      /* No style AND no picture is a row nobody can read — a price
         and nothing else (director, 11 Sep). It leaves the SHEET
         only; the order, chart and spend still count it. */
      return Boolean(String(line.style || "").trim() || line.image);
    });


    const styleSheetRows = (() => {
      const byStyle = new Map<string, {
        key: string; style: string; title: string; image: string;
        units: number; spend: number; minPrice: number; maxPrice: number;
        origMin: number; origMax: number;
        /* The price of the MOST RECENT purchase — the one figure
           the Price column shows. `latestDay` decides it. */
        latestPrice: number; latestPaid: number; latestDay: string;
        firstOrdered: string; lastOrdered: string; orderCount: number;
        isDraft: boolean; draftRef: string; draftItems: number; store: string; orderName: string;
        fromDraft: boolean; draftRefs: Set<string>;
        paidMin: number; paidMax: number; paidCurrency: string; usdApprox: boolean;
      }>();
      /* Compared as `YYYY-MM-DD` strings rather than Date
         objects, so the time of day an order was placed can
         never push it out of the day it belongs to. */
      const pickedDay = styleSheetDay || "";
      sheetLines.forEach((line: any) => {
        const key = String(line.style || line.title || "").trim();
        if (!key) return;
        const day = String(line.orderDate || "").slice(0, 10);
        /* A LINE is filtered out, not a style. Narrowing to
           August must show what August's orders contained, so
           a style bought in both June and August keeps only its
           August units — otherwise the range would change which
           rows appear but not their figures. */
        if (pickedDay && day !== pickedDay) return;
        const row = byStyle.get(key) || {
          key, style: line.style || "", title: line.title || key, image: "",
          units: 0, spend: 0, minPrice: Number.POSITIVE_INFINITY, maxPrice: 0,
          origMin: Number.POSITIVE_INFINITY, origMax: 0,
          latestPrice: 0, latestPaid: 0, latestDay: "",
          firstOrdered: "", lastOrdered: "", orderCount: 0,
          isDraft: isDraftLine(line),
          /* True when ANY line behind this style came out of a
             drafted order — one style can be bought both ways. */
          fromDraft: false,
          draftRefs: new Set<string>(),
          /* What the DRAFT actually held, fetched at sync time.
             The order itself only ever carries one custom line,
             so without this the row can only say "1 item" for
             what was really a 47-piece wholesale order. */
          draftRef: String(line.draft_ref || draftRef(line.title) || ""),
          draftItems: Number(line.draft_item_count || 0),
          /* Both needed to open the draft, so they are carried
             on the row rather than looked up at render time.
             The ORDER matters as much as the reference: one
             draft is often paid by two orders (a deposit and a
             balance) and each has its own payment history. */
          store: String(line.store || ""),
          orderName: String(line.orderName || ""),
          /* What the customer was actually charged, so the cell
             can read like Shopify's own: the USD figure, with
             the foreign amount stated beneath it. */
          paidMin: Number.POSITIVE_INFINITY, paidMax: 0,
          paidCurrency: String(line.paid_currency || "USD"),
          usdApprox: Boolean(line.usd_is_approx),
        };
        if (day) {
          if (!row.firstOrdered || day < row.firstOrdered) row.firstOrdered = day;
          if (!row.lastOrdered || day > row.lastOrdered) row.lastOrdered = day;
        }
        if (line.fromDraft) {
          row.fromDraft = true;
          if (line.fromDraftRef) row.draftRefs.add(String(line.fromDraftRef));
        }
        row.units += line.quantity || 0;
        row.spend += (line.quantity || 0) * (line.price || 0);
        if (!row.image && line.image) row.image = line.image;
        /* The currency belongs to the ORDER, and these lines come
           from the enriched `/order-details` payload which carries
           none — which is why a Ft93,100 line was still printing as
           "$93,100" here while the chart had it right. Looked up by
           order name so BOTH data paths agree. */
        const src = orderSourceByName.get(String(line.orderName || "").trim());
        const lineCurrency = String(line.paid_currency || src?.paidCurrency || "USD").toUpperCase();
        /* Only a NON-USD charge feeds the charged range; a USD
           line's figure is already `price` below. */
        const paid = lineCurrency !== "USD" ? Number(line.paid_price || 0) : 0;
        if (paid > 0) {
          row.paidMin = Math.min(row.paidMin, paid);
          row.paidMax = Math.max(row.paidMax, paid);
          if (lineCurrency !== "USD") row.paidCurrency = lineCurrency;
        }
        const price = Number(line.price || 0);
        /* Zero-priced lines are freebies and shipping items —
           counting them would drag every range down to $0. */
        if (price > 0) {
          row.minPrice = Math.min(row.minPrice, price);
          row.maxPrice = Math.max(row.maxPrice, price);
        }
        /* Latest purchase wins; on the same day the lower (sold)
           price is kept. */
        if (price > 0 && (day > row.latestDay || (day === row.latestDay && (!row.latestPrice || price < row.latestPrice)))) {
          row.latestDay = day;
          row.latestPrice = price;
          row.latestPaid = lineCurrency !== "USD" ? Number(line.paid_price || 0) : 0;
        }
        /* The pre-discount price, only where a discount really
           lowered it — shown struck through, as Shopify does. */
        const original = Number(line.original_price || 0);
        if (original > price && price > 0) {
          row.origMin = Math.min(row.origMin, original);
          row.origMax = Math.max(row.origMax, original);
        }
        byStyle.set(key, row);
      });
      /* Distinct orders per style, counted after filtering so
         the "x orders" hint under the date reflects the range
         on screen rather than the customer's whole history. */
      const ordersPerStyle = new Map<string, Set<string>>();
      sheetLines.forEach((line: any) => {
        const key = String(line.style || line.title || "").trim();
        if (!key || !byStyle.has(key)) return;
        const day = String(line.orderDate || "").slice(0, 10);
        if (pickedDay && day !== pickedDay) return;
        const set = ordersPerStyle.get(key) || new Set<string>();
        set.add(String(line.orderName || line.orderKey || day));
        ordersPerStyle.set(key, set);
      });
      return Array.from(byStyle.values())
        .map(row => ({
          ...row,
          minPrice: Number.isFinite(row.minPrice) ? row.minPrice : 0,
          paidMin: Number.isFinite(row.paidMin) ? row.paidMin : 0,
          orderCount: ordersPerStyle.get(row.key)?.size || 0,
        }))
        .sort((a, b) => {
          if (styleColSort) {
            const sign = styleColSort.dir === "asc" ? 1 : -1;
            const priceOf = (r: typeof a) => r.latestPrice > 0 ? r.latestPrice : r.paidMax;
            switch (styleColSort.key) {
              case "style": return sign * String(a.style || a.title).localeCompare(String(b.style || b.title), undefined, { numeric: true });
              /* Styles with no stock record sort LAST in both
                 directions rather than ranking as zero — "none
                 left" and "no record" are different answers, and
                 sorting must not blur them either. */
              case "stock": {
                /* Sorted as it is DRAWN. The cell shows an
                   unknown style as 0 (see the Stock cell for
                   why), and a row reading 0 that sorts apart
                   from every other 0 looks like a bug to the
                   person reading it. The distinction is kept
                   where it belongs — the pill's tone and its
                   tooltip — not in the ordering. */
                const x = stockFor(a.style)?.qty ?? 0;
                const y = stockFor(b.style)?.qty ?? 0;
                return sign * (x - y) || b.units - a.units;
              }
              case "price": return sign * (priceOf(a) - priceOf(b)) || b.units - a.units;
              case "qty": return sign * (a.units - b.units) || String(b.lastOrdered).localeCompare(String(a.lastOrdered));
              case "date": {
                // Undated rows sit last in both directions.
                if (!a.lastOrdered || !b.lastOrdered) return a.lastOrdered ? -1 : b.lastOrdered ? 1 : 0;
                return sign * a.lastOrdered.localeCompare(b.lastOrdered) || b.units - a.units;
              }
            }
          }
          /* Undated rows sort last in both directions rather
             than jumping to the top of "oldest" as empty
             strings would. */
          if (styleSheetSort === "latest" || styleSheetSort === "oldest") {
            const dir = styleSheetSort === "latest" ? -1 : 1;
            const av = a.lastOrdered, bv = b.lastOrdered;
            if (!av && !bv) return b.units - a.units;
            if (!av) return 1;
            if (!bv) return -1;
            if (av !== bv) return av < bv ? -dir : dir;
            return b.units - a.units;
          }
          return b.units - a.units;
        });
    })();

    /* How many of this customer's orders the current window
       leaves out. Without this the Analytics totals quietly
       disagree with Order Details and nothing on screen says
       why. */
    /* ── Currency integrity ────────────────────────────
       Orders carry the currency they were PLACED in, and the
       stored `revenue` is that currency's own number — a ¥69,570
       order is the figure 69570. Summing those beside dollars
       and printing a "$" in front is simply wrong, and there is
       no FX rate anywhere in this data to convert them with. So
       rather than quietly mis-add them, the mix is named on
       screen and the reader is told the totals are unconverted.
       3.8% of orders across the base are affected (407 of
       10,827, in 21 currencies). */
    /* Post-fix, an order that Shopify could give us in USD is
       stored in USD with what the customer actually paid kept
       beside it, so it is NOT a problem any more. The warning
       is now reserved for the ones that genuinely could not be
       converted (`needs_fx`), plus any row still carrying an
       old pre-fix non-USD figure until the next sync rewrites
       it — so the notice disappears on its own as data lands. */
    const foreignCurrencies = Array.from(new Set(
      topOrders(c)
        .filter((o: any) => o?.needs_fx || (String(o?.currency || "USD").toUpperCase() !== "USD"))
        .map((o: any) => String(o?.paid_currency || o?.currency || "").trim().toUpperCase())
        .filter(Boolean),
    )) as string[];

    const ordersOutsideWindow = Math.max(
      0,
      (orderDetails?.summary?.orders_count || 0) - graphOrderRows.length,
    );

    const graphOrderTotalUnits = graphOrderRows.reduce((sum: number, row: any) => sum + row.units, 0);
    const graphOrderTotalSpend = graphOrderRows.reduce((sum: number, row: any) => sum + row.spend, 0);
    const hasOrderGraph = graphOrderRows.length > 0;
    const graphStyleRows = Array.from(graphStyleRowMap.values())
      .filter((row: any) => row.quantity > 0 || row.spend > 0)
      .sort((a: any, b: any) => {
        const dir = graphStyleSort.dir === "desc" ? -1 : 1;
        const primary = graphStyleSort.key === "spend" ? Number(a.spend || 0) - Number(b.spend || 0) : Number(a.quantity || 0) - Number(b.quantity || 0);
        if (primary !== 0) return primary * dir;
        const secondary = graphStyleSort.key === "spend" ? Number(a.quantity || 0) - Number(b.quantity || 0) : Number(a.spend || 0) - Number(b.spend || 0);
        if (secondary !== 0) return secondary * dir;
        return a.style.localeCompare(b.style);
      });
    const styleTotalQuantity = graphStyleRows.reduce((sum, point) => sum + point.quantity, 0);
    const strokeColor = graphPeriod === "5y" ? "#f59e0b" : isMonthlyGraphPeriod(graphPeriod) ? "#6366f1" : "#10b981";
    return (
      <div className="space-y-4">
        {/* Section header + period toggle */}
        <div className="flex items-center gap-3">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-500/10 border border-emerald-500/20">
            <TrendingUp size={11} className="text-emerald-300" />
          </div>
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">Customer Analytics</h4>
          <div className="flex-1 h-px bg-gradient-to-r from-emerald-500/30 to-transparent" />
          {/* One control, generated from GRAPH_PERIODS. It was
                              four copy-pasted buttons; adding 60 and 90 days by
                              hand would have made six, and the next range seven.
                              `flex-wrap` so the six chips fold instead of
                              pushing the header sideways on a narrow popup. */}
          <div className="flex shrink-0 flex-wrap justify-end gap-0.5 rounded-lg border border-dark-border/60 bg-dark-bg3/60 p-0.5">
            {GRAPH_PERIODS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => setGraphPeriod(key)}
                aria-pressed={graphPeriod === key}
                className={`cursor-pointer rounded-md px-3 py-1 text-[10px] font-semibold transition-colors duration-150 ${graphPeriod === key ? "bg-indigo-500 text-white" : "text-dark-text3 hover:text-dark-text"
                  }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Per-store toggle for merged customers */}
        {c._merged && Array.isArray(c.stores) && (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setGraphStore("all")}
              className={`px-2.5 py-1 text-[9px] uppercase tracking-wide font-bold rounded border transition-all ${graphStore === "all"
                  ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
                  : "text-dark-text3 hover:text-dark-text border-transparent hover:bg-dark-bg3/60"
                }`}
            >
              All Stores Combined
            </button>
            {c.stores.map((s: string) => (
              <button
                key={s}
                type="button"
                onClick={() => setGraphStore(s)}
                className={`px-2.5 py-1 text-[9px] uppercase tracking-wide font-bold rounded border transition-all ${graphStore === s
                    ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
                    : "text-dark-text3 hover:text-dark-text border-transparent hover:bg-dark-bg3/60"
                  }`}
              >
                {s} Only
              </button>
            ))}
          </div>
        )}

        {/* Combined revenue + styles chart */}
        <div className="space-y-4 rounded-md border border-dark-border bg-dark-bg2 p-4">
          {hasOrderGraph ? (
            <>
              {part !== "styles" && (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wide text-dark-text">
                        {graphShape === "bar"
                          ? (graphMode === "orders" ? "Spend per period" : "Garments bought per period")
                          : (graphMode === "orders" ? "Spend growth over time" : "Garments bought over time")}
                      </div>
                      <div className="mt-0.5 text-[10px] text-dark-text3">
                        {graphShape === "bar"
                          ? (graphMode === "orders"
                            ? "What they spent in each period on its own. Taller bars are bigger periods, and a gap is a period they did not order in; hover for that period's full breakdown."
                            : "How many garments they bought in each period on its own. Hover a bar for the styles behind it.")
                          : graphMode === "orders"
                            ? "Total spent to date — the line only rises, so how STEEPLY it climbs is how fast this account is growing. Each dot is a period they ordered in; hover for that period's own figures."
                            : "Total garments bought to date. Each dot is a period they ordered in; hover for that period's own figures."}
                      </div>
                      {ordersOutsideWindow > 0 && (
                        /* Says plainly why this tab's totals are
                           smaller than Order Details, and offers
                           the one-click fix rather than leaving the
                           reader to find the period control. */
                        <button
                          type="button"
                          onClick={() => setGraphPeriod("all")}
                          className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-[10px] font-semibold text-amber-800 transition-colors duration-150 hover:bg-amber-500/15 dark:text-amber-300"
                        >
                          <Info size={10} />
                          {ordersOutsideWindow} older order{ordersOutsideWindow === 1 ? "" : "s"} outside this period — show all time
                        </button>
                      )}

                      {/* The old "could not be converted" warning is gone:
                                      USD now comes from the order's own Shopify
                                      transaction, so there is nothing left to
                                      apologise for. A foreign order simply shows
                                      its dollars with the charged amount beside
                                      them, which is what Shopify itself does. */}

                      {/* One measure at a time, chosen here. Showing
                                      both at once is what forced the old
                                      two-axis chart nobody could read. */}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <div className="inline-flex rounded-md border border-dark-border bg-dark-bg p-0.5">
                          {([["orders", "By order"], ["styles", "By style"]] as const).map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setGraphMode(key)}
                              className={`cursor-pointer rounded-md px-2.5 py-1 text-[10px] font-bold transition-all duration-150 ${graphMode === key ? SEG_ON : SEG_OFF
                                }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {/* Shape, not measure. Bars read PER PERIOD
                                        ("how much in March"); the curve reads
                                        CUMULATIVE ("how the account has grown").
                                        They answer different questions, so the
                                        y-axis and the title follow the choice
                                        rather than silently redrawing the same
                                        numbers in a different outline. */}
                        <div className="inline-flex rounded-md border border-dark-border bg-dark-bg p-0.5">
                          {([["bar", "Bar", BarChart3], ["line", "Trend", Activity]] as const).map(([key, label, Ico]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setGraphShape(key)}
                              aria-pressed={graphShape === key}
                              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[10px] font-bold transition-all duration-150 ${graphShape === key ? SEG_ON : SEG_OFF
                                }`}
                            >
                              <Ico size={11} /> {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-2 text-right">
                      <div className="rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-1.5">
                        <div className="text-[9px] uppercase text-emerald-300/80">Spend</div>
                        <div className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300">{fmt$(graphOrderTotalSpend)}</div>
                      </div>
                      {graphMode === "orders" ? (
                        <div className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-3 py-1.5">
                          <div className="text-[9px] uppercase text-indigo-300/80">Orders</div>
                          <div className="font-mono text-sm font-bold text-indigo-700 dark:text-indigo-300">{graphOrderRows.length.toLocaleString()}</div>
                        </div>
                      ) : (
                        <div className="rounded-md border border-violet-500/20 bg-violet-500/10 px-3 py-1.5">
                          <div className="text-[9px] uppercase text-violet-600 dark:text-violet-300/80">Styles</div>
                          <div className="font-mono text-sm font-bold text-violet-700 dark:text-violet-300">{graphStyleRows.length.toLocaleString()}</div>
                        </div>
                      )}
                      <div className="rounded-md border border-sky-500/20 bg-sky-500/10 px-3 py-1.5">
                        <div className="text-[9px] uppercase text-sky-600 dark:text-sky-300/80">Items</div>
                        <div className="font-mono text-sm font-bold text-sky-700 dark:text-sky-300">{(graphMode === "orders" ? graphOrderTotalUnits : styleTotalQuantity).toLocaleString()}</div>
                      </div>
                    </div>
                  </div>
                  {/* ── One axis, on purpose ─────────────────────
                                  This was a dual-axis chart: dollars on the left,
                                  order count on the right. Two scales on one plot
                                  is the single most misread chart form there is —
                                  the two curves cross wherever the axes happen to
                                  be scaled, so people read a "crossover" that means
                                  nothing at all.

                                  It is now ONE measure on ONE axis: money spent per
                                  period, drawn as bars. Order count has not been
                                  lost — it is written on each bar as plain words
                                  ("3 orders"), which is what a reader wanted from
                                  that second axis anyway, and the tooltip carries
                                  the full breakdown. A single series needs no
                                  legend: the title names it. */}
                  <ResponsiveContainer width="100%" height={260}>
                    <ComposedChart data={chartData} margin={{ top: 24, right: 16, left: 4, bottom: 4 }}>
                      <defs>
                        <linearGradient id="customerRevenueFillModal" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={graphMode === "orders" ? strokeColor : "#8b5cf6"} stopOpacity={0.3} />
                          <stop offset="100%" stopColor={graphMode === "orders" ? strokeColor : "#8b5cf6"} stopOpacity={0} />
                        </linearGradient>
                        {/* ── Bar glass ──────────────────────────
                                        Depth from a top-lit gradient plus a
                                        faint same-hue outline: the body falls
                                        from near-opaque at the cap to a softer
                                        base, so the column reads as a lit
                                        surface rather than a flat slab, and the
                                        outline keeps its edge crisp against the
                                        grid. Hovering brings it to full
                                        opacity, which is the whole highlight.

                                        WHAT WAS REMOVED AND WHY: this block
                                        previously also carried an
                                        `feDropShadow` filter applied to the
                                        Bar, and a SECOND Bar on the same
                                        dataKey painting a white sheen. Together
                                        they stopped the chart drawing anything
                                        at all — two series on one dataKey split
                                        the category band, and the filter's
                                        percentage region is undefined for the
                                        zero-height bars of every period with no
                                        orders. Neither is worth a blank chart,
                                        so the depth is done with paint only. */}
                        <linearGradient id="wlistBarGlass" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={graphMode === "orders" ? strokeColor : "#8b5cf6"} stopOpacity={0.62} />
                          <stop offset="45%" stopColor={graphMode === "orders" ? strokeColor : "#8b5cf6"} stopOpacity={0.38} />
                          <stop offset="100%" stopColor={graphMode === "orders" ? strokeColor : "#8b5cf6"} stopOpacity={0.14} />
                        </linearGradient>
                      </defs>
                      {/* Recessive grid: horizontal only, so the eye
                                      compares heights rather than reading a mesh. */}
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgb(var(--chart-grid))" />
                      {/* Recharts will happily print every bucket
                                      and let the labels collide. Capped to a
                                      readable number of ticks, always keeping
                                      the first and last so the range is clear. */}
                      <XAxis
                        dataKey="name"
                        stroke="rgb(var(--text-muted))"
                        tick={{ fontSize: 10 }}
                        tickLine={false}
                        axisLine={false}
                        minTickGap={18}
                        interval={chartData.length > 12 ? Math.ceil(chartData.length / 8) - 1 : 0}
                      />
                      <YAxis
                        stroke="rgb(var(--text-muted))"
                        tick={{ fontSize: 10 }}
                        tickLine={false}
                        axisLine={false}
                        width={graphMode === "orders" ? 62 : 40}
                        allowDecimals={false}
                        tickFormatter={(v) => (graphMode === "orders" ? `$${Number(v).toLocaleString()}` : `${Number(v).toLocaleString()}`)}
                      />
                      <Tooltip
                        cursor={graphShape === "bar"
                          ? { fill: graphMode === "orders" ? strokeColor : "#8b5cf6", fillOpacity: 0.08, radius: 6 }
                          : { stroke: "rgb(var(--chart-grid))" }}
                        content={({ active, payload, label }: any) => {
                          if (!active || !payload?.length) return null;
                          const point = payload[0]?.payload || {};
                          return (
                            <div className="rounded-md border border-dark-border/80 bg-dark-bg2/90 p-2 shadow-2xl shadow-black/40 backdrop-blur-xl">
                              {/* Plain sentences, not a stat dump —
                                              the tooltip is where the detail lives
                                              now that the chart shows one measure. */}
                              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] font-bold text-dark-text">{label}</span>
                                {/* What this bar is actually made of. A draft is a wholesale
                                                total, not a garment, and a foreign-currency order is a
                                                converted figure — both change how the number should be
                                                read, so they are stated on the bar itself. */}
                                {Number(point.draftCount || 0) > 0 && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                                    <FileText size={9} />
                                    {Number(point.draftCount) === 1 ? "Draft" : `${point.draftCount} drafts`}
                                    {Array.isArray(point.draftRefs) && point.draftRefs.length > 0 && ` · ${point.draftRefs.join(", ")}`}
                                  </span>
                                )}
                                {Array.isArray(point.currencies) && point.currencies.length > 0 && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-violet-500/50 bg-gradient-to-b from-violet-500/25 to-violet-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-violet-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] dark:text-violet-200">
                                    <Globe size={9} /> paid in {point.currencies.join(", ")}
                                  </span>
                                )}
                              </div>
                              <div className="mb-1.5 border-b border-dark-border pb-1.5 text-[10px] text-dark-text2">
                                Total to date{" "}
                                <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                                  {fmt$(Number(point.cumulativeSpend || 0))}
                                </span>
                                <PaidIn className="ml-1" amount={Number(point.cumulativePaid || 0)} currency={point.paidCurrency || ""} />
                                <span className="text-dark-text3"> · {Number(point.cumulativeOrders || 0)} order{Number(point.cumulativeOrders || 0) === 1 ? "" : "s"}</span>
                              </div>
                              <div className="space-y-0.5 text-[10px] text-dark-text2">
                                {graphMode === "styles" && (
                                  <div>
                                    Bought <span className="font-bold text-violet-700 dark:text-violet-300">{Number(point.styleQty || 0).toLocaleString()}</span> garment{Number(point.styleQty || 0) === 1 ? "" : "s"}
                                    {Array.isArray(point.styleLabels) && point.styleLabels.length > 0 && (
                                      <span className="text-dark-text3"> across {point.styleLabels.length} style{point.styleLabels.length === 1 ? "" : "s"}</span>
                                    )}
                                  </div>
                                )}
                                <div>
                                  {/* Dollars first — Shopify's own USD, stored per order —
                                                  with the currency it was actually paid in beside it. */}
                                  Spent{" "}
                                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                                    {fmt$(Number(point.revenue || 0))}
                                  </span>
                                  <PaidIn className="ml-1" amount={Number(point.paidTotal || 0)} currency={point.paidCurrency || ""} />
                                </div>
                                <div>
                                  Placed <span className="font-bold text-dark-text">{Number(point.orderCount || 0).toLocaleString()}</span> order{Number(point.orderCount || 0) === 1 ? "" : "s"}
                                </div>
                                <div>
                                  Bought <span className="font-bold text-dark-text">{Number(point.unitCount || 0).toLocaleString()}</span> item{Number(point.unitCount || 0) === 1 ? "" : "s"}
                                </div>
                                {Number(point.orderCount || 0) > 0 && (
                                  <div className="text-dark-text3">
                                    Average{" "}
                                    <span className="font-mono">
                                      {fmt$(Number(point.revenue || 0) / Number(point.orderCount || 1))}
                                    </span> per order
                                  </div>
                                )}
                              </div>
                              {(() => {
                                const names = graphMode === "orders" ? point.orderNames : point.styleLabels;
                                return Array.isArray(names) && names.length > 0 ? (
                                  <div className="mt-1.5 max-w-56 border-t border-dark-border pt-1 font-mono text-[9px] text-dark-text3">
                                    {names.join(", ")}
                                  </div>
                                ) : null;
                              })()}
                            </div>
                          );
                        }}
                      />
                      {/* Bars, because the question is "how much in
                                      each period" — a magnitude comparison, which
                                      the eye does best against a common baseline.
                                      Rounded data-ends, and the order count written
                                      above each bar so the second axis is not
                                      needed to answer "how many orders". */}
                      {/* A filled curve reads as a trend; with one
                                      order in five years the bar version was a
                                      single lonely column. Still ONE axis and
                                      one measure — the dual y-scale is not
                                      coming back. Dots mark only the periods
                                      with activity, and hovering gives the full
                                      breakdown. */}
                      {/* Bars plot the period's OWN figure, so a
                                      quiet month is visibly short rather than a
                                      flat stretch of a line that never falls. */}
                      {graphShape === "bar" && (
                        <Bar
                          dataKey={graphMode === "orders" ? "revenue" : "styleQty"}
                          fill="url(#wlistBarGlass)"
                          /* The outline is what keeps a pale bar
                             legible: the fill can drop to a wash
                             while the edge still says exactly where
                             the value stops. Hovering deepens both,
                             so the bar under the pointer lifts out
                             of the set without any of them being
                             heavy at rest. */
                          stroke={graphMode === "orders" ? strokeColor : "#8b5cf6"}
                          strokeOpacity={0.5}
                          strokeWidth={1}
                          radius={[7, 7, 2, 2]}
                          maxBarSize={40}
                          isAnimationActive={false}
                          activeBar={{ fillOpacity: 0.85, strokeOpacity: 0.95, strokeWidth: 1.5 }}
                        />
                      )}
                      {graphShape === "line" && (
                        <Area
                          type="monotone"
                          dataKey={graphMode === "orders" ? "cumulativeSpend" : "cumulativeUnits"}
                          stroke={graphMode === "orders" ? strokeColor : "#8b5cf6"}
                          strokeWidth={2}
                          fill="url(#customerRevenueFillModal)"
                          dot={(props: any) => {
                            /* A dot marks a period they actually
                               ordered in — on a cumulative line every
                               point has a value, so the dot has to key
                               off that period's own activity or it
                               would mark every month. */
                            const value = Number(props?.payload?.orderCount || 0);
                            if (value <= 0) return <g key={props.key} />;
                            return (
                              <circle
                                key={props.key}
                                cx={props.cx}
                                cy={props.cy}
                                r={4}
                                fill={graphMode === "orders" ? strokeColor : "#8b5cf6"}
                                stroke="rgb(var(--bg2))"
                                strokeWidth={2}
                              />
                            );
                          }}
                          activeDot={{ r: 6 }}
                        />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                </>
              )}
              {/* ── One sheet, style-based ────────────────────
                                  Both the per-order sheet and the per-line
                                  product sheet lived here and swapped with the
                                  graph toggle. Two tables for one question is
                                  one too many: the sheet is now always
                                  style-based, and the toggle changes only what
                                  the GRAPH plots.

                                  Four columns, in the order asked for: the
                                  picture, the style, the price it was ORDERED
                                  at, and how many. No date column — the graph
                                  above already carries time, and repeating it
                                  per row made the sheet read like a log rather
                                  than a summary of what this customer buys. */}
              {part !== "chart" && styleSheetRows.length > 0 && (
                <div className="border-t border-dark-border/40 pt-3">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    {sectionTitlePill(<Package size={11} />, "Styles bought", "violet")}
                    <div className="h-px min-w-[16px] flex-1 bg-dark-border" />

                    {/* FILTER 1 — order. What the sheet is read
                                        for first: what did they buy lately. */}
                    <CustomerFilterDropdown
                      ariaLabel="Sort styles"
                      tone="violet"
                      icon=<ArrowUpDown size={11} />
                      value={styleSheetSort}
                      onChange={v => { setStyleSheetSort(v as typeof styleSheetSort); setStyleColSort(null); }}
                      options={[
                        { value: "latest", label: "Latest first" },
                        { value: "oldest", label: "Oldest first" },
                        { value: "units", label: "Most units" },
                      ]}
                    />

                    {/* FILTER 2 — which order date. Its options
                                        are the days this customer actually
                                        ordered on, listed in the order chosen
                                        above, so the two controls agree. */}
                    <CustomerFilterDropdown
                      ariaLabel="Filter by ordered date"
                      tone="amber"
                      icon=<Calendar size={11} />
                      widthClass="w-[150px]"
                      value={styleSheetDay}
                      onChange={setStyleSheetDay}
                      options={styleSheetDayOptions}
                      emptyLabel="No dates"
                    />
                  </div>

                  <div className="max-h-[420px] overflow-auto rounded-md border border-dark-border">
                    <ColorableTable id="CustomerMasterPage-2"><table className="w-full min-w-[760px] table-fixed border-collapse text-left">
                      {/* Four proportional columns. `auto` on
                                          Style stretched it to fill the dialog,
                                          stranding "Ordered at" and "Qty" at the
                                          far edge with a lake of empty space in
                                          between. */}
                      {/* Six columns. Stock sits between Style
                                          and Ordered date because it answers the
                                          question the style raises — "can I sell
                                          them this again" — before the question
                                          the date does. It is narrow: a count and
                                          a word, never a sentence. */}
                      <colgroup>
                        {["12%", "24%", "14%", "20%", "20%", "10%"].map((w, i) => (
                          <col key={i} style={{ width: w }} />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          {/* "Ordered at" was the PRICE they paid,
                                              which read as a date beside a real
                                              date column — renamed to Price so the
                                              new Ordered date column is unambiguous. */}
                          {([
                            ["Image", "indigo", null, null],
                            ["Style", "violet", "style", "asc"],
                            ["Stock", "sky", "stock", "desc"],
                            ["Ordered date", "amber", "date", "desc"],
                            ["Price", "emerald", "price", "desc"],
                            ["Qty", "sky", "qty", "desc"],
                          ] as const).map(([label, tone, key, first]) => {
                            const active = key && styleColSort?.key === key ? styleColSort.dir : null;
                            return (
                              <th
                                key={label}
                                aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
                                className="sticky top-0 z-20 border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center align-middle"
                              >
                                {key ? (
                                  <button
                                    type="button"
                                    title={`Sort by ${label.toLowerCase()}`}
                                    onClick={() => setStyleColSort(prev =>
                                      prev?.key === key
                                        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
                                        : { key, dir: first },
                                    )}
                                    className={`group/sort relative inline-flex cursor-pointer items-center rounded-md transition-opacity duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${active ? "" : "opacity-90 hover:opacity-100"}`}
                                  >
                                    {columnHeaderPill(label, tone)}
                                    {active === "asc" ? <ArrowUp size={11} className="absolute left-full top-1/2 ml-1 -translate-y-1/2 text-dark-text2" />
                                      : active === "desc" ? <ArrowDown size={11} className="absolute left-full top-1/2 ml-1 -translate-y-1/2 text-dark-text2" />
                                        : <ArrowUpDown size={11} className="absolute left-full top-1/2 ml-1 -translate-y-1/2 text-dark-text3 opacity-50 transition-opacity duration-150 group-hover/sort:opacity-100" />}
                                  </button>
                                ) : columnHeaderPill(label, tone)}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {/* ── An empty result must say WHY ──────────────
                                            A filter that finds nothing rendered a blank
                                            sheet, which looks exactly like a broken one —
                                            and that ambiguity cost real time: "Drafts
                                            only" on a customer with no drafted orders is
                                            CORRECT, but there was nothing on screen to
                                            say so. Each case now names its own reason. */}
                        {styleSheetRows.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-12 text-center">
                              <span className="mx-auto mb-2 grid h-10 w-10 place-items-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3">
                                <Package size={17} />
                              </span>
                              <div className="text-[12px] font-semibold text-dark-text2">
                                {styleSheetDay ? "Nothing was bought on that date" : "No styles on record"}
                              </div>
                              <div className="mx-auto mt-1 max-w-[300px] text-[10.5px] leading-relaxed text-dark-text3">
                                {styleSheetDay ? "Pick another date above to see the rest of their history." : "Their orders carry no style information yet."}
                              </div>
                            </td>
                          </tr>
                        )}
                        {styleSheetRows.map(row => {
                          /* A draft row can be OPENED to show what
                             the draft actually held. It needs both a
                             reference and the store that owns it —
                             without either there is nothing to ask
                             Shopify for, so the row stays a plain row
                             rather than offering a chevron that would
                             do nothing. */
                          /* A draft row OPENS. It needs both a
                             reference and the store that owns it —
                             without either there is nothing to ask
                             Shopify for, so the row stays a plain row
                             rather than offering a control that would
                             do nothing. */
                          const canOpenDraft = row.isDraft && Boolean(row.draftRef) && Boolean(row.store);
                          const draftKey = draftKeyOf(row.store, row.draftRef, row.orderName);
                          const warmed = draftPayloads[draftKey]?.data?.draft || null;
                          /* Prefer the real piece count over the stored
                             one, so a warmed draft corrects its own row. */
                          const draftPieces = warmed?.draft_item_count || row.draftItems;
                          const isDraftOpen = expandedDrafts.has(draftKey);
                          const draftState = draftPayloads[draftKey];
                          return (
                            <Fragment key={row.key}>
                              <tr
                                className="border-t border-dark-border/50 transition-colors duration-150 hover:bg-dark-bg3/50 h-[52px]"
                              >
                                <td className="px-2 py-2 text-center">
                                  {row.image ? (
                                    <img
                                      src={thumbUrl(row.image, 64)}
                                      alt=""
                                      loading="lazy"
                                      onClick={() => setLightbox({ src: row.image, title: row.title })}
                                      className="mx-auto h-16 w-16 cursor-zoom-in rounded-md object-cover ring-1 ring-dark-border transition-shadow duration-150 hover:shadow-md"
                                    />
                                  ) : (
                                    <span className="mx-auto grid h-16 w-16 place-items-center rounded-md bg-dark-bg3 text-dark-text3"><Package size={16} /></span>
                                  )}
                                </td>
                                <td className="px-2 py-2 text-center">
                                  {/* Style number only. The product
                                                  name repeated under every row
                                                  was the longest text on the
                                                  sheet and the least useful —
                                                  the picture identifies the
                                                  garment far faster. Kept as a
                                                  tooltip for anyone who wants
                                                  the full name. */}
                                  {/* A draft row has no style number
                                                  to show — pairing an empty "-"
                                                  chip with a separate DRAFT tag
                                                  read as two broken fields. One
                                                  plate instead, carrying the
                                                  draft's own reference (D735),
                                                  which is the only identifier
                                                  these rows actually have. */}
                                  {/* A draft plate that OPENS the order. The
                                                  expand glyph is the affordance: this row
                                                  is a wholesale total standing in for
                                                  dozens of garments, and they are one
                                                  click away. A real <button>, so it is
                                                  reachable and operable from the keyboard.
                                                  A warmed draft says how many pieces are
                                                  behind it before you even click. */}
                                  {row.isDraft ? (
                                    canOpenDraft ? (
                                      <button
                                        type="button"
                                        onClick={() => toggleDraftRow(row.store, row.draftRef, row.orderName)}
                                        aria-expanded={isDraftOpen}
                                        aria-label={`${isDraftOpen ? "Hide" : "Show"} the ${draftPieces ? `${draftPieces} ` : ""}pieces in draft ${row.draftRef}`}
                                        title={`${row.title} — ${isDraftOpen ? "hide" : "show"} what is in this draft`}
                                        className="group inline-flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 transition-colors duration-150 hover:bg-dark-bg3/70"
                                      >
                                        <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">
                                          {row.draftRef}
                                        </span>
                                        {/* A chevron, not an expand-to-fullscreen glyph: this unfolds in
                                                        place now, and the arrow rotating down is the whole
                                                        story of what the click does. */}
                                        <ChevronRight
                                          size={11}
                                          className={`shrink-0 text-dark-text3 transition-transform duration-200 group-hover:text-dark-text motion-reduce:transition-none ${isDraftOpen ? "rotate-90" : ""}`}
                                        />
                                      </button>
                                    ) : (
                                      <span className="text-[12.5px] font-semibold tabular-nums text-dark-text" title={row.title}>
                                        {row.draftRef || draftRef(row.title) || "Draft"}
                                      </span>
                                    )
                                  ) : (
                                    <span className="inline-flex flex-col items-center gap-1">
                                      {/* A style OPENS IN PRODUCTS only when the Products
                                                      dashboard actually lists it — `link_style` is set
                                                      from that table and nothing else, so a link can
                                                      never lead to a drawer with nothing in it. Older
                                                      styles it no longer carries stay plain text on
                                                      purpose: a link that opens an empty panel is worse
                                                      than no link, because it has to be tried to be
                                                      disbelieved.

                                                      The spelling comes from Products' own row, not from
                                                      the order line, because `?style=` matches on it
                                                      exactly. */}
                                      {(() => {
                                        const linkStyle = stockFor(row.style)?.link_style;
                                        const label = row.style || row.title || "-";
                                        if (!linkStyle || !row.style) {
                                          return (
                                            <span className="text-[12.5px] font-semibold tabular-nums text-dark-text" title={row.title}>
                                              {/* A bundle or freebie ("10 Mystery Dresses") has no style
                                                              number; it has a picture, so its name says what it is.
                                                              Rows with neither never reach the sheet. */}
                                              {label}
                                            </span>
                                          );
                                        }
                                        return (
                                          <a
                                            href={`/products?style=${encodeURIComponent(linkStyle)}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={event => event.stopPropagation()}
                                            title={`Open ${linkStyle} in the Products dashboard`}
                                            className="group/style inline-flex items-center gap-1 text-[12.5px] font-semibold tabular-nums text-indigo-600 underline decoration-dotted underline-offset-4 transition-colors hover:text-indigo-500 dark:text-indigo-300 dark:hover:text-indigo-200"
                                          >
                                            {label}
                                            <ExternalLink size={10} className="opacity-0 transition-opacity group-hover/style:opacity-100" />
                                          </a>
                                        );
                                      })()}
                                    </span>
                                  )}
                                </td>

                                {/* ── Stock ────────────────────────
                                                What is left of this style. ZERO
                                                and UNKNOWN are drawn differently
                                                on purpose: "0" means we counted
                                                and there is none, "?" means we
                                                hold no usable record, and a
                                                buyer asking "can you still get
                                                this" needs those kept apart.

                                                Each figure carries its own age
                                                — its OWN, not the newest one in
                                                the table — rather than claiming
                                                to be live. */}
                                <td className="px-2 py-2 text-center">
                                  {(() => {
                                    const stock = stockFor(row.style);
                                    /* ── Five answers, five appearances ──────────
                                       This cell drew every one of them as a number,
                                       and an unknown style as "0" — which reads as
                                       sold out. It is the single most consequential
                                       thing on this sheet: a buyer is told a style is
                                       gone when we simply have no record of it.

                                         ok         – counted recently. Sky, plain.
                                         stale      – counted, but weeks ago. Amber,
                                                      and the tooltip says when.
                                         unverified – a catalogue/dashboard row, whose
                                                      timestamp is when the ROW was
                                                      written, not when stock was
                                                      counted. Slate, marked with a
                                                      degree of doubt.
                                         unknown    – no source has ever heard of this
                                                      style. "?" in grey, and the only
                                                      case that shows no number.

                                       "?" used to appear far more often, because a
                                       style whose stores had drifted apart by a unit
                                       was treated as having no answer. One store now
                                       answers (TDO first), so anything the index knows
                                       has a figure — see STORE_PREFERENCE in
                                       services/style_stock.py. */
                                    const status = stock?.status ?? "unknown";
                                    const qty = stock?.qty ?? null;
                                    const known = qty !== null;
                                    /* ── Unknown is DRAWN as 0, by decision ────────────
                                       A style with no record anywhere used to draw "?".
                                       It is drawn as 0 instead, on the director's call,
                                       because in practice the two mean the same thing to
                                       a person reading this sheet: style 1241 was bought
                                       in Jul 2023 and is in no catalogue, no dashboard
                                       row and no variant table — it cannot be sold, so
                                       quoting "0 available" is the answer they need.

                                       The DATA is untouched: the API still returns
                                       `qty: null` with `status: "unknown"`, because a
                                       number nobody counted must never be recorded as
                                       one. Only the drawing changes, and it keeps the
                                       distinction visible where it costs nothing — the
                                       neutral grey pill, never the rose "sold out" one,
                                       and a tooltip that says plainly there is no
                                       record. */
                                    const shown = known ? qty : 0;
                                    const tone = !known
                                      ? "border-dark-border bg-dark-bg3 text-dark-text3"
                                      : status === "stale"
                                        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300"
                                        : status === "unverified"
                                          ? "border-slate-300 bg-slate-50 text-slate-600 dark:border-slate-500/35 dark:bg-slate-500/10 dark:text-slate-300"
                                          : qty <= 0
                                            ? "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/35 dark:bg-rose-500/10 dark:text-rose-300"
                                            : "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-500/35 dark:bg-sky-500/10 dark:text-sky-300";
                                    const perStore = Object.entries(stock?.by_store || {})
                                      .map(([name, value]) => `${name} ${value}`).join(" · ");
                                    const title = !stock || status === "unknown"
                                      ? "This style is in no catalogue, dashboard or variant record — there is nothing to sell. Shown as 0; it was never counted."
                                      : status === "unverified"
                                        ? `${qty} per the ${stock.source} record${stock.as_of ? `, written ${stockAge(stock.as_of)}` : ""} — not a live inventory count${perStore ? ` · ${perStore}` : ""}`
                                        : `${qty} in stock · ${stockAge(stock.as_of)}${stock.scope && stock.scope !== "*" ? ` · ${stock.scope}` : ""
                                        }${perStore ? ` · ${perStore}` : ""}`;
                                    return (
                                      <span
                                        className={`inline-flex min-w-[44px] items-center justify-center gap-0.5 rounded-md border px-2 py-[2px] text-[12px] font-bold tabular-nums ${tone}`}
                                        title={title}
                                      >
                                        {/* The number alone. Age and provenance are
                                                        carried by the COLOUR and the tooltip —
                                                        amber for stale, slate for unverified —
                                                        rather than by a marker glued to the digits,
                                                        which read as part of the figure itself
                                                        ("0!" is not a quantity). */}
                                        {shown.toLocaleString()}
                                      </span>
                                    );
                                  })()}
                                </td>
                                <td className="px-2 py-2 text-center">
                                  {/* The LAST time they bought this
                                                  style — the figure the sheet is
                                                  sorted by. The first purchase is
                                                  shown underneath only when it is
                                                  a different day, so a one-off
                                                  buy does not print twice. */}
                                  {/* The date is the fact; the line
                                                  under it is context. They were
                                                  competing — same weight, same
                                                  bold amber — so the column read
                                                  as two dates stacked. Now the
                                                  date is a quiet plate and the
                                                  context sits beneath it as a
                                                  small chip, only when it says
                                                  something the date does not. */}
                                  {row.lastOrdered ? (
                                    <div className="inline-flex flex-col items-center gap-1">
                                      <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">
                                        {splitOrderDay(row.lastOrdered)}
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-dark-text3">-</span>
                                  )}
                                </td>
                                <td className="px-2 py-2 text-center">
                                  {/* One price when every order paid
                                                  the same, a range when they did
                                                  not — a single averaged figure
                                                  would quietly hide that this
                                                  style sold at two prices. */}
                                  {/* USD leads, because that is what
                                                  the totals are in; the charged
                                                  amount sits under it exactly as
                                                  Shopify prints "Paid $430.38 USD"
                                                  above "Ft132,425.00 HUF". */}
                                  {/* "A$143.00 - A$347.00" repeated the symbol twice and ran
                                                  past its column. The figures are shown plainly and the
                                                  currency is named ONCE, as a chip — so the row says what
                                                  money it is in without spending half the column on it. */}
                                  {(() => {
                                    /* Dollars first (Shopify's own USD); the buyer's currency
                                       beneath. Only a row with NO dollar figure at all falls
                                       back to its foreign amount as the main number. */
                                    /* ONE price: what it SOLD at on the latest purchase, as
                                       Shopify's first figure. No range and no struck-through
                                       original (director, 11 Sep). A foreign-paid line keeps
                                       its own currency beneath; a row with no dollar figure at
                                       all shows its foreign amount instead. */
                                    const hasUsd = row.latestPrice > 0;
                                    const foreignPaid = row.paidCurrency !== "USD" && row.paidMax > 0;
                                    return (
                                      <span className="inline-flex flex-col items-center">
                                        {hasUsd
                                          ? <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">{plainMoney(row.latestPrice, "USD")}</span>
                                          : foreignPaid
                                            ? <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">{plainMoney(row.paidMax, row.paidCurrency)}</span>
                                            /* Every price on file was $0: a free item (a bonus
                                               bundle given on the order), not missing data. */
                                            : <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">$0</span>}
                                        {hasUsd && foreignPaid && row.latestPaid > 0 && (
                                          <PaidIn className="mt-0.5" amount={row.latestPaid} currency={row.paidCurrency} />
                                        )}
                                      </span>
                                    );
                                  })()}

                                </td>
                                <td className="px-2 py-2 text-center tabular-nums text-xs font-bold text-dark-text">
                                  {/* A draft pays as ONE custom line, so its raw quantity is
                                                  always 1 — showing that beside a $3,213 total is what made
                                                  the row read as one very expensive dress. The draft's real
                                                  piece count is shown instead once we have it. */}
                                  <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">
                                    {(row.isDraft && draftPieces > 0 ? draftPieces : row.units).toLocaleString()}
                                  </span>
                                </td>
                              </tr>
                              {/* ── The drafted garments, as rows of this sheet ──────
                                              One <tr> per piece, in the SAME five columns as every
                                              other row, so a draft reads as what it is: garments
                                              bought together, not a foreign object.

                                              Deliberately NOT a nested table. A table inside a table
                                              brings its own column widths and stops lining up with
                                              the sheet the moment either changes — and lining up is
                                              the entire point here.

                                              Items only. Payments, refunds and shipping went with the
                                              dialog: this sheet answers "what did they buy", and the
                                              draft's money already sits on the parent row. */}
                              {isDraftOpen && (
                                <TableLoadingBoundary loading={Boolean(draftState?.loading)} colSpan={5} skeleton={<PageSkeleton name="Draft order" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-2 p-2">{[0, 1].map(index => <div key={index} className="grid grid-cols-[48px_minmax(0,1fr)_80px_100px_100px] items-center gap-3"><SkBlock width={40} height={48} /><SkBlock width="75%" height={12} /><SkBlock width={32} height={12} /><SkBlock width={64} height={12} /><SkBlock width={64} height={12} /></div>)}</div></PageSkeleton>}>{draftState?.error ? (
                                  <tr className="border-t border-rose-500/20 bg-rose-500/[0.04]">
                                    <td colSpan={5} className="px-3 py-4 text-center text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                                      {draftState.error}
                                      <button
                                        type="button"
                                        onClick={() => loadDraft(row.store, row.draftRef, row.orderName, true)}
                                        className="ml-2 cursor-pointer rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-0.5 text-[10px] font-bold text-dark-text2 transition-colors duration-150 hover:text-dark-text"
                                      >
                                        Try again
                                      </button>
                                    </td>
                                  </tr>
                                ) : (draftState?.data?.draft?.products || []).length === 0 ? (
                                  <tr className="border-t border-amber-500/20 bg-amber-500/[0.04]">
                                    <td colSpan={5} className="px-3 py-4 text-center text-[11px] text-dark-text3">
                                      {draftState?.data?.found === false
                                        ? (draftState.data.reason || `Draft ${row.draftRef} could not be read.`)
                                        : `No pieces recorded on draft ${row.draftRef}.`}
                                    </td>
                                  </tr>
                                ) : (
                                  (draftState?.data?.draft?.products || []).map((line, li) => {
                                    /* Money follows the parent row's rule: the charged
                                       currency leads when the draft was not in USD, so a
                                       GTQ draft never prints dollar signs. */
                                    const foreign = Boolean(line.needs_fx) && Number(line.paid_price) > 0;
                                    const unit = foreign ? Number(line.paid_price) : Number(line.price);
                                    const code = foreign ? (line.paid_currency || "USD") : "USD";
                                    const qty = Number(line.quantity) || 0;
                                    return (
                                      <tr
                                        key={`${draftKey}-${li}`}
                                        className="border-t border-amber-500/15 bg-amber-500/[0.03] transition-colors duration-150 hover:bg-amber-500/[0.07] h-[52px]"
                                      >
                                        <td className="px-2 py-2 text-center">
                                          {line.image_url ? (
                                            <img
                                              src={thumbUrl(line.image_url, 48)}
                                              alt=""
                                              loading="lazy"
                                              onClick={() => setLightbox({ src: line.image_url as string, title: line.title })}
                                              className="mx-auto h-11 w-11 cursor-zoom-in rounded-md object-cover ring-1 ring-dark-border transition-shadow duration-150 hover:shadow-md"
                                            />
                                          ) : (
                                            <span className="mx-auto grid h-11 w-11 place-items-center rounded-md bg-dark-bg3 text-dark-text3"><Package size={13} /></span>
                                          )}
                                        </td>
                                        <td className="px-2 py-2 text-center">
                                          {/* Style number leads, exactly as on a normal row;
                                                          the SKU sits under it because on a wholesale
                                                          draft that is the line identifying the size
                                                          actually ordered. */}
                                          <div className="inline-flex flex-col items-center gap-0.5">
                                            <span className="tabular-nums text-[11.5px] font-bold text-dark-text" title={line.title}>
                                              {line.style_number || line.sku || "-"}
                                            </span>
                                            {line.sku && line.sku !== line.style_number && (
                                              <span className="tabular-nums text-[9px] text-dark-text3">{line.sku}</span>
                                            )}
                                            {(line.color || line.size) && (
                                              <span className="text-[9px] font-semibold text-dark-text3">
                                                {[line.color, line.size].filter(Boolean).join(" · ")}
                                              </span>
                                            )}
                                          </div>
                                        </td>
                                        <td className="px-2 py-2 text-center">
                                          {/* The draft settled on ONE day — the parent's — so
                                                          a per-line date would just repeat down the
                                                          column. The cell says what the row IS instead. */}
                                          <span className="text-[9px] font-semibold uppercase tracking-wider text-amber-700/80 dark:text-amber-400/80">
                                            in {row.draftRef}
                                          </span>
                                        </td>
                                        <td className="px-2 py-2 text-center">
                                          <span className="text-[12.5px] font-semibold tabular-nums text-dark-text">{plainMoney(unit, code)}</span>
                                          {!foreign && <div><PaidIn amount={Number(line.paid_price)} currency={String(line.paid_currency || "")} /></div>}
                                        </td>
                                        <td className="px-2 py-2 text-center tabular-nums text-xs font-bold text-dark-text">
                                          {qty}
                                        </td>
                                      </tr>
                                    );
                                  })
                                )}</TableLoadingBoundary>
                              )}

                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="py-10 text-center">
              <TrendingUp size={22} className="mx-auto mb-2 text-dark-text3" />
              <div className="text-xs text-dark-text3">No orders in this period.</div>
              {ordersOutsideWindow > 0 ? (
                /* The customer DOES have orders — they are just
                   older than the selected window. An empty tab
                   with no explanation reads as broken data. */
                <button
                  type="button"
                  onClick={() => setGraphPeriod("all")}
                  className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-bold text-indigo-700 transition-colors duration-150 hover:bg-indigo-500/15 dark:text-indigo-300"
                >
                  <Info size={11} />
                  This customer has {ordersOutsideWindow} older order{ordersOutsideWindow === 1 ? "" : "s"} — show all time
                </button>
              ) : (
                <div className="mt-1 text-[10px] text-dark-text3/70">Try a wider range, or run Sync Customers to refresh Shopify order data.</div>
              )}
            </div>
          )}
        </div>

        {/* Full-size product view. Sits between the rails like
                            every other overlay here, closes on backdrop click
                            or Escape, and shows the image at its natural size
                            up to the viewport — a 40px thumbnail cannot tell
                            you what a dress actually looks like. */}

        {/* Order Items Modal — what was actually in one order */}
        {selectedGraphOrderModal && (
          /* Between the rails, not over them. `inset-0` covered
             the department sidebar and the Tools panel, which
             is exactly the bug the customer dialog already
             fixed with these two variables — Layout publishes
             `--tdo-sidebar-w` and PanelHost
             `--tdo-right-panel-w`, so both rails stay visible
             and clickable while an order is open. */
          <div
            className="fixed inset-y-0 z-[200] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-md backdrop-saturate-150 dark:bg-slate-950/75"
            style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
            onClick={() => setSelectedGraphOrderModal(null)}
          >
            <div
              className="w-full max-w-2xl overflow-hidden rounded-md border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/60"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2 border-b border-dark-border bg-dark-bg3/60 px-4 py-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="rounded bg-dark-bg3 px-2 py-0.5 font-mono text-xs font-bold text-dark-text">{selectedGraphOrderModal.order_name}</span>
                  {selectedGraphOrderModal.store && (
                    <span className="rounded-md border border-violet-500/25 bg-violet-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">{selectedGraphOrderModal.store}</span>
                  )}
                  <span className="rounded-md border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 font-mono text-[9px] font-bold text-sky-700 dark:text-sky-300">{prettyDate(selectedGraphOrderModal.created_at)}</span>
                  <span className="text-[10px] text-dark-text3">
                    {selectedGraphOrderModal.units} item{selectedGraphOrderModal.units === 1 ? "" : "s"} · <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">{fmt$(selectedGraphOrderModal.spend)}</span>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedGraphOrderModal(null)}
                  className="shrink-0 cursor-pointer rounded-md p-1.5 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                >
                  <X size={15} />
                </button>
              </div>

              {/* ZERO padding on the scroll container. Any
                                  padding here sits ABOVE and BESIDE the sticky
                                  header, leaving a strip the rows scroll
                                  through — which is the coloured slice showing
                                  above the column titles. Spacing belongs on
                                  the cells, so the header can span edge to
                                  edge and sit flush under the dialog header. */}
              <div className="max-h-96 overflow-auto">
                {selectedGraphOrderModal.lines.length > 0 ? (
                  <ColorableTable id="CustomerMasterPage-3"><table className="w-full table-fixed border-collapse text-left">
                    <colgroup>
                      <col style={{ width: "40%" }} />
                      <col style={{ width: "13%" }} />
                      <col style={{ width: "16%" }} />
                      <col style={{ width: "13%" }} />
                      <col style={{ width: "8%" }} />
                      <col style={{ width: "12%" }} />
                    </colgroup>
                    <thead>
                      <tr>
                        {[["Item", "indigo"], ["Style", "violet"], ["SKU", "cyan"], ["Colour", "amber"], ["Qty", "sky"], ["Total", "emerald"]].map(([label, tone]) => (
                          <th key={label} className="sticky top-0 z-20 border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center">{columnHeaderPill(label, tone)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {selectedGraphOrderModal.lines.map((line, lIdx) => (
                        <tr key={`${line.sku || line.title}-${lIdx}`} className="border-t border-dark-border/50 transition-colors duration-150 hover:bg-dark-bg3/50 h-[52px]">
                          <td className="px-2 py-2">
                            <div className="flex items-center gap-2">
                              {line.image ? (
                                <img
                                  src={thumbUrl(line.image, 40)}
                                  alt=""
                                  loading="lazy"
                                  onClick={() => setLightbox({ src: line.image as string, title: line.title })}
                                  className="h-10 w-10 shrink-0 cursor-zoom-in rounded-md object-cover ring-1 ring-dark-border transition-shadow duration-150 hover:shadow-md"
                                />
                              ) : (
                                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-dark-bg3 text-dark-text3"><Package size={11} /></span>
                              )}
                              <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-dark-text" title={line.title}>{line.title}</span>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-center">
                            {line.style
                              ? <span className="inline-block max-w-full truncate rounded-md border border-violet-500/25 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-violet-700 dark:text-violet-300">{line.style}</span>
                              : <span className="text-[10px] text-dark-text3">-</span>}
                          </td>
                          <td className="px-2 py-2 text-center">
                            {line.sku
                              ? <span className="inline-block max-w-full truncate rounded-md border border-cyan-500/25 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-700 dark:text-cyan-300" title={line.sku}>{line.sku}</span>
                              : <span className="text-[10px] text-dark-text3">-</span>}
                          </td>
                          <td className="px-2 py-2 text-center">
                            {line.color
                              ? <span className="inline-block max-w-full truncate rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">{line.color}{line.size ? ` · ${line.size}` : ""}</span>
                              : <span className="text-[10px] text-dark-text3">-</span>}
                          </td>
                          <td className="px-2 py-2 text-center font-mono text-[11px] font-bold text-dark-text">{line.quantity}</td>
                          <td className="px-2 py-2 text-center font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-300">{fmt$(line.quantity * line.price)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table></ColorableTable>
                ) : (
                  <div className="py-8 text-center text-xs text-dark-text3">No items recorded on this order.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderCustomerAnalyticsSection = (c: any, part: "all" | "chart" | "styles" = "all") => (
    <PageLoadingBoundary loading={orderDetailsState === "loading" && !orderDetails} compact skeleton={<PageSkeleton name="Customer analytics" className="!min-h-0 !h-auto">(
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[0, 1, 2].map(i => (
            <div key={i} className="h-[86px]  rounded-md border border-dark-border bg-dark-bg3/40" />
          ))}
        </div>
        {/* A skeleton in the SHAPE of the chart and the sheet,
                              so the tab does not jump when the real thing
                              arrives — the height is the same either way. */}
        <div className="rounded-md border border-dark-border bg-dark-bg2 p-4">
          <div className="mb-3 h-3 w-40  rounded bg-dark-bg3/60" />
          <div className="flex h-[220px] items-end gap-2">
            {[38, 62, 24, 80, 46, 70, 33, 58, 90, 41, 66, 28].map((h, i) => (
              <div
                key={i}
                className="flex-1  rounded-t bg-dark-bg3/50"
                style={{ height: `${h}%` }}
              />
            ))}
          </div>
        </div>
        <div className="rounded-md border border-dark-border bg-dark-bg2 p-3">
          <div className="mb-2 flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/25 bg-violet-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">
              <Package size={11} /> Styles Bought
            </span>
            <span className="text-[10.5px] text-dark-text3">Reading this customer's order history...</span>
            <span className="sr-only">Loading styles bought</span>
          </div>
          <div className="space-y-1.5">
            {[0, 1, 2, 3, 4].map(i => (
              <div key={i} className="flex items-center gap-3 rounded-md border border-dark-border/60 p-2">
                <div className="h-12 w-12 shrink-0  rounded-md bg-dark-bg3/60" />
                <div className="h-3 flex-1  rounded bg-dark-bg3/50" />
                <div className="h-3 w-16  rounded bg-dark-bg3/40" />
                <div className="h-3 w-12  rounded bg-dark-bg3/40" />
              </div>
            ))}
          </div>
        </div>
      </div>
      )</PageSkeleton>}>
      {renderCustomerAnalyticsSectionContent(c, part)}
    </PageLoadingBoundary>
  );

  /* The Work Orders section, as a renderer.
     It was inline in the tab and the board was handed `workOrdersSlot: null`,
     so a pushed Work card had nothing to draw and showed its empty state —
     which read as "the component does not copy". One implementation, called
     from the tab and from the board, so the card is the real section.
     `c` is passed because the Whiteboard binds cards to their own customer. */
  const renderCustomerWorkSection = (c: any, orders: WorkOrderOut[] = customerWorkOrders) => (
    canAssignTask ? (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-amber-500/10 border border-amber-500/20">
            <FileText size={11} className="text-amber-300" />
          </div>
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-amber-300">Customer Work Orders</h4>
          <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-200">
            {orders.length} linked
          </span>
          <div className="flex-1 h-px bg-gradient-to-r from-amber-500/30 to-transparent" />
          <div className="flex rounded-lg border border-dark-border/70 bg-dark-bg3/70 p-0.5">
            <button type="button" onClick={() => setCustomerWorkMode("list")} className={`rounded-md px-2.5 py-1 text-[10px] font-bold ${customerWorkMode === "list" ? "bg-amber-500/15 text-amber-200" : "text-dark-text3 hover:text-dark-text2"}`}>Work List</button>
          </div>
        </div>

        {(
          <div className="min-h-[220px] h-[60vh]">
            {<PageLoadingBoundary loading={Boolean(customerWorkOrdersLoading)} compact skeleton={<PageSkeleton name="Customer work orders" variant="detail" className="!min-h-0 !h-auto"><div className="flex gap-3 overflow-hidden">{["Pending Approval", "To Do", "In Progress", "On Hold", "Done"].map(status => <div key={status} className="min-w-[180px] flex-1 space-y-3 rounded-md border border-dark-border p-3"><div className="text-xs font-semibold text-dark-text2">{status}</div><SkCardGrid count={2} columns={1} cardHeight={100} /></div>)}</div></PageSkeleton>}>{(customerWorkOrdersLoading) ? null : (orders.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-white/[0.06] bg-white/[0.02] text-center">
                <FileText size={28} className="mb-2 text-dark-text3" />
                <div className="text-xs font-semibold text-dark-text2">No customer work orders yet.</div>
              </div>
            ) : (
              <WorkOrderKanban
                workOrders={orders}
                isAdmin={auth.canEdit("work_orders") || auth.canEdit("products")}
                onSelectWorkOrder={(id: number) => setSelectedCustomerWorkOrderId(id)}
                onStatusChange={handleCustomerWorkOrderStatusChange}
                onPriorityChange={handleCustomerWorkOrderPriorityChange}
                onUpdated={() => {
                  if (c.customer_name) loadCustomerWorkOrders(c.customer_name);
                }}
              />
            ))}</PageLoadingBoundary>}
          </div>
        )}
      </div>
    ) : (
      <div className="rounded-xl border border-dark-border/40 bg-dark-bg3/40 py-12 text-center">
        <FileText size={24} className="mx-auto mb-2 text-dark-text3" />
        <div className="text-xs text-dark-text3">You don't have permission to assign tasks for this customer.</div>
      </div>
    )
  );

  const pushed = usePushedFields("wlist.pushed", {
    defaultOverview2: "profile.details",
    labelOf: fieldId => WLIST_FIELD_BY_ID[fieldId]?.label,
    surfaceLabels: { overview1: "the Whiteboard", overview2: "the popup Overview" },
  });
  const overviewLayoutField = pushed.overview2.find(item => item.fieldId === "profile.details" || item.fieldId === "profile.main")?.fieldId;

  /* Tools dropped out of the right-hand panel. One store, sliced by slot key —
     each popup tab owns `wlist_<tab>`, and the two canvases own
     `wlist_overview1` / `wlist_overview2`. Same hook the Designer uses. */
  /* The panel's own view of this board. Tools were being given nothing at all
     here — PanelHost was mounted with no `boardData`, so every widget on the
     W List rail rendered its empty state: wired, but blank, which is
     indistinguishable from a broken tool.
     Only what maps honestly is carried across: a customer's name is the label,
     spend decides nothing, and W List has no stages, so `stages` stays empty
     rather than inventing a pipeline this page does not have. */
  const wlistPanelData = useMemo(() => ({
    items: (groupedCustomers ?? []).map((c: any, i: number) => ({
      id: Number(c.id ?? i + 1),
      image_url: "",
      image_label: c.customer_name || `Customer ${i + 1}`,
      current_stage_order: 1,
      status: "in_progress",
      manual_status: null,
      created_at: c.registered_at || "",
      assigned_user: null,
      priority: "Medium",
    })) as any[],
    stages: [],
    connectionKey: "wlist_customers",
  }), [groupedCustomers]);

  const wlistTools = useAttachedWidgets("wlist.attached");

  /* The popup's custom tool tabs — see `useToolTabs`. */
  const modalToolTabs = useToolTabs(wlistTools, "wlist_popup", "customerMaster.customModalTabs");
  const customModalTabs = modalToolTabs.tabs;

  /* A removed tab cannot stay selected. */
  useEffect(() => {
    if (modalTab.startsWith("custom_") && !customModalTabs.some(t => t.id === modalTab)) setModalTab("overview");
  }, [modalTab, customModalTabs]);

  /* Layout presets for the two Overview surfaces — the Designer's Option 1
     controls, on the same shared engine the SOP board uses. A preset computes a
     box per card and commits it through the SAME move/resize actions a
     hand-drag uses, so presets and manual nudges persist identically. */
  const [wlistLayoutMode, setWlistLayoutMode] = useUserPreferenceState<Record<string, BoardLayoutMode | null>>(
    "customerMaster.boardLayoutMode",
    {},
  );
  const wlistBoardRef = useRef<Record<string, HTMLDivElement | null>>({});

  const applyWlistLayout = useCallback((surface: "overview1" | "overview2", mode: BoardLayoutMode) => {
    const host = wlistBoardRef.current[surface];
    const width = Math.max(320, (host?.clientWidth ?? 1200) - 32);
    const list = surface === "overview1" ? pushed.overview1 : pushed.overview2;
    /* Wide cards keep the full lane in EVERY preset. Customer Details is a
       three-column grid; Balanced or Grid squeezing it into half a column
       collapses that grid, which is not a choice a layout button should make. */
    const wide = new Set(
      list.filter(it => WLIST_FIELD_BY_ID[it.fieldId]?.wide).map(it => it.uid),
    );
    const boxes = computeBoardLayout(mode, list.map(it => it.uid), width, {}, wide);
    for (const it of list) {
      const b = boxes.get(it.uid);
      if (!b) continue;
      pushed.move(surface, it.uid, b.x, b.y);
      /* `manual: false` — a preset's size is a starting point the card may grow
         past, not a hand-set box it is trapped in. */
      pushed.resize(surface, it.uid, b.w, b.h, false);
    }
    setWlistLayoutMode(prev => ({ ...prev, [surface]: mode }));
  }, [pushed, setWlistLayoutMode]);

  /* One row of pills, rendered above whichever surface asks for it. */
  const wlistLayoutBar = (surface: "overview1" | "overview2", count: number, inline = false) =>
    count > 0 ? (
      <div className={inline ? "flex shrink-0 items-center gap-1.5" : "mb-3 flex flex-wrap items-center justify-end gap-1.5"}>
        {BOARD_LAYOUT_PRESETS.map(preset => (
          <button
            key={preset.mode}
            type="button"
            onClick={() => applyWlistLayout(surface, preset.mode)}
            title={preset.blurb}
            aria-pressed={wlistLayoutMode[surface] === preset.mode}
            className={`inline-flex h-7 cursor-pointer items-center rounded-full border px-3 text-[10.5px] font-bold tracking-tight transition-colors duration-150 ${wlistLayoutMode[surface] === preset.mode ? preset.active : preset.idle
              }`}
          >
            {preset.label}
          </button>
        ))}
      </div>
    ) : null;

  /* A tool landing strip for the gap between two sections of the customer
     popup. The same shared component the SOP task popup uses, so a tool behaves
     identically in both. Keyed by tab and position, so a tool dropped between
     two sections stays exactly there rather than appearing in every gap. */
  const addWlistToolAt = useCallback((slotKey: string, widgetId: string) => {
    wlistTools.attach(slotKey, widgetId);
  }, [wlistTools]);

  const moveWlistToolTo = useCallback((fromSlot: string, toSlot: string, widgetId: string) => {
    wlistTools.moveToSlot(fromSlot, toSlot, widgetId);
  }, [wlistTools]);

  const wlistToolGap = (where: string, forTab?: typeof modalTab) => {
    /* A gap belongs to ONE tab. They were rendered unconditionally, so every tab
       drew all five of them — five 12px strips plus the container's `space-y-4`
       between each, which is the ~200px of blank space that appeared above the
       content on every tab. Scoped here rather than at each call site, so a gap
       added later cannot reintroduce it. */
    if (forTab && modalTab !== forTab) return null;
    const slotKey = `wlist_gap_${where}`;
    return (
      <SectionToolGap
        slotKey={slotKey}
        ids={(wlistTools.attached[slotKey] ?? []).filter(id => Object.hasOwn(REGISTRY_BY_ID, id))}
        data={wlistPanelData}
        onRemove={(k, widgetId) => wlistTools.requestRemove(k, widgetId, "this tab")}
        /* The widget settings store — where `ResizableToolContainer` keeps the
           width and height the user dragged, exactly as the Designer persists
           its attached tools. */
        settings={wlistTools.settings}
        onSettings={(settingsKey, patch) => wlistTools.patchSettings(settingsKey, patch)}
      />
    );
  };

  /* ── who the Whiteboard is about ──────────────────────────────
     The Designer's Option 1 canvas has one implicit subject: the option
     itself. A W List canvas does not — the page is 11,500 customers, so a
     card showing "Manager Notes" with no stated subject is a card nobody can
     trust. The layout is a template; the subject is explicit, named in the
     toolbar and switchable without rebuilding anything. It defaults to the
     last customer opened, which is almost always the one you were just
     looking at. */
  const [whiteboardCustomer, setWhiteboardCustomer] =
    useUserPreferenceState<string>("customerMaster.whiteboardCustomer", "");

  /* The customer popup's own box: eight handles, a reset, and a size that is
     remembered per user. */
  /* Every tab gets the roomier box, exactly as the SOP popup does. It used to
     be Overview (and the work panel) only, which made the dialog snap narrower
     as soon as you moved to another tab; the wide box was the one people
     wanted, so it is the default throughout. Only applies while the size is
     still ours — once the user has dragged an edge, their choice wins and
     nothing moves under them. */
  const dialog = useResizableDialog(true);

  /* The attached-widget store is keyed `${slotKey}_${widgetId}` across every
     slot on the page. A canvas renders from plain `widgetId -> value`, so
     slice it down. Recomputed each render rather than memoised: a handful of
     tools at most, and always exactly in step with the store. */
  const toolsForSlot = useCallback((slotKey: string) => {
    const ids = (wlistTools.attached[slotKey] ?? []).filter(id => Object.hasOwn(REGISTRY_BY_ID, id));
    const settings: Record<string, any> = {};
    const positions: Record<string, any> = {};
    for (const id of ids) {
      const key = `${slotKey}_${id}`;
      if (wlistTools.settings[key]) settings[id] = wlistTools.settings[key];
      if (wlistTools.positions[key]) positions[id] = wlistTools.positions[key];
    }
    return { ids, settings, positions };
  }, [wlistTools.attached, wlistTools.settings, wlistTools.positions]);

  /* Everything a pushable component might need, assembled once. The bodies
     take this whole object rather than twenty threaded props: they are lifted
     out of this page and still share its state, so narrowing the contract
     would be the same coupling with more places to get it wrong. */
  /* The Whiteboard follows whoever you last opened, unless you have pinned
     someone else there explicitly. */
  useEffect(() => {
    const name = (expandedCustomer?.customer_name || "").trim();
    if (name && !whiteboardCustomer) setWhiteboardCustomer(name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedCustomer?.customer_name]);

  /* The customer the Whiteboard's cards read from. Falls back to the open
     popup so the two agree while both are on screen. */
  const whiteboardSubject = useMemo(() => {

    const name = (whiteboardCustomer || "").trim().toLowerCase();
    if (name) {
      const hit = groupedCustomers.find(
        (c: any) => (c.customer_name || "").trim().toLowerCase() === name,
      );
      if (hit) return hit;
    }
    return expandedCustomer || null;
  }, [whiteboardCustomer, groupedCustomers, expandedCustomer]);

  /* The Whiteboard's own work orders, fetched for ITS subject. Declared after
     the memo it depends on — a hook must never live inside another hook's
     callback. */
  useEffect(() => {
    const name = (whiteboardSubject?.customer_name || "").trim();
    if (!name) { setWhiteboardWorkOrders([]); return; }
    let cancelled = false;
    fetchWorkOrdersFor(name)
      .then(rows => { if (!cancelled) setWhiteboardWorkOrders(rows); })
      .catch(() => { if (!cancelled) setWhiteboardWorkOrders([]); });
    return () => { cancelled = true; };
  }, [whiteboardSubject?.customer_name, fetchWorkOrdersFor]);


  const fieldCtx: WListFieldCtx = {
    customer: expandedCustomer,
    orders: expandedCustomer ? topOrders(expandedCustomer) : [],
    /* City/State are derived from several address fields and the phone is
       US-formatted — all of which lives on this page. Handing the formatted
       values to the registry keeps a pinned Profile card showing exactly what
       the popup shows, instead of a second, subtly different derivation. */
    detailFormat: expandedCustomer
      ? {
        city: displayCity(expandedCustomer) || "",
        state: displayState(expandedCustomer) || "",
        phone: formatUsPhone(expandedCustomer.customer_phone) || "",
      }
      : { city: "", state: "", phone: "" },
    canEditDetails: canEditCustomerDetails,
    canEditNotes,
    /* So a pinned Faire card on an Overview surface reads the same enrichment
       the popup does, rather than fetching its own copy. */
    directoryDetails,
    linksDraft: customerLinksDraft,
    linkKeysInDetails,
    setLinksDraft: setCustomerLinksDraft as any,
    savingLinks: savingCustomerLinks,
    onSaveLinks: handleSaveCustomerLinks,
    privateNote: privateNoteDraft,
    setPrivateNote: setPrivateNoteDraft,
    onPrivateNoteChange: schedulePrivateNoteSave,
    savingPrivateNote,
    customerKey: (expandedCustomer?.customer_name || "").trim(),
    agentNote: agentNoteDraft,
    setAgentNote: setAgentNoteDraft,
    onAgentNoteChange: scheduleAgentNoteSave,
    savingAgentNote,
    /* Filled in by the popup while it is open — see the Work and Analytics
       bodies for why these two arrive as elements rather than markup. */
    workOrdersSlot: null,
    analyticsSlot: null,
  };

  /* ── Why this guard exists ────────────────────────────────────
     `renderCustomerAnalyticsSection` builds the WHOLE analytics model — every
     order bucketed, every line flattened, the styles sheet grouped and sorted.
     For a customer like Rifi Sachdev that is 22 orders and 551 lines, and it
     was being run on every render of the page just to fill a slot that is only
     read when somebody has actually pushed an Analytics card onto that surface
     — which almost nobody has. Typing in the search box paid for it. Once per
     keystroke, twice over (two surfaces).

     The slot is a ReactNode, so it cannot be made lazy; asking whether the card
     is there first costs nothing and skips the work entirely when it is not. */
  /* Whether a board holds a given card. The analytics model is expensive
     (~1,800 lines of aggregation), so each analytics slot is only rendered for
     a board that actually shows it. This used to read `item.component` /
     `item.id`, which pushed items do not have — it was always false, so a
     pushed Analytics card never received its content. */
  const surfaceHas = useCallback(
    (items: { fieldId: string }[], ...fieldIds: string[]) => (items || []).some(item => fieldIds.includes(item.fieldId)),
    [],
  );

  const customerMasterTabLabels: Record<string, string> = {
    dashboard: "Overview",
    new_customer_leads: "New Customers Leads",
    wholesale_oos: "Wholesale OOS",
    whiteboard: "First Overview",
    connection_sheet: "Connection Sheet",
    connections: "Connections",
  };
  const inPanel = useWorkspaceSubtabs(tabs.map(key => ({ key, label: customerMasterTabLabels[key] || key })), tab, setTab);
  // All tabs share the same scale and spacing; only sheets fill the viewport.
  const viewportSheet = tab === "dashboard" || tab === "wholesale_oos";
  /* Clicking into the sheet folds whatever rail is open, for the wider view.
     Capture phase, so it still fires when a child stops propagation. The rails
     themselves, the popup and any menu are excluded — folding a panel out from
     under someone using a dialog would be hostile. */
  const foldRailsOnSheetClick = useCallback((e: React.PointerEvent) => {
    const el = e.target as HTMLElement | null;
    if (!el) return;
    if (el.closest('[data-panel-host], [role="dialog"], [role="menu"], .tdo-dialog-panel')) return;
    if (panelLayout.open) setPanelLayout(l => ({ ...l, open: false }));
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
  }, [panelLayout.open, setPanelLayout]);

  /* ── Open wide ────────────────────────────────────────────
     The Wholesale List is a 9-column sheet with order thumbnails in it; every
     pixel the two rails hold is a column the user has to scroll sideways to
     read. Opening the dashboard now folds both of them, so the sheet gets the
     full width from the first frame instead of after somebody clicks into it.

     It reuses the exact pair the click-to-fold handler already uses — the
     panel's own `open` flag and the sidebar's `collapseSidebar` event — rather
     than a second mechanism that could disagree with it.

     ONCE, ON MOUNT. Not on every render, and not tied to the rails' own state:
     watching `panelLayout.open` here would re-close the panel the instant
     anyone deliberately opened it, which is a dashboard fighting its user
     rather than getting out of their way. Reopening either rail sticks for the
     rest of the visit, and the choice is still persisted — this only decides
     what a fresh arrival looks like. */
  useEffect(() => {
    /* The right rail is plain state, so it can be set immediately. */
    setPanelLayout(l => (l.open ? { ...l, open: false } : l));

    /* 🔴 THE SIDEBAR NEEDS A FRAME, AND THIS IS THE WHOLE REASON IT DID NOT
       WORK. `collapseSidebar` is listened for by `Layout`, which is this page's
       PARENT — and React runs child effects BEFORE parent effects. Dispatched
       here directly, the event fired before Layout had attached its listener
       and was simply dropped, which is why clicking into the sheet folded the
       rail (listener long since attached) while opening the dashboard did not.

       `requestAnimationFrame` runs after every effect in the commit, so the
       listener is guaranteed to exist. Cancelled on unmount so a page closed
       within that frame does not collapse someone else's sidebar. */
    const frame = window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent("collapseSidebar"));
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Size against this render's panel state instead of waiting for its effect
  // to publish a global CSS variable after a tab change.
  const pageStyle = {
    "--wlist-panel-width": `${showToolPanel ? (panelLayout.open ? panelLayout.width : 48) : 0}px`,
  } as React.CSSProperties;

  return (
    <TableControlsWorkspace scope="customer-master">
      <div
        onPointerDownCapture={foldRailsOnSheetClick}
        style={pageStyle}
        className={`wlist-page${viewportSheet ? " wlist-overview" : ""}`}>
        <CustomerImageOverlays
          preview={imagePeek}
          image={lightbox}
          onClosePreview={closeImagePeek}
          onCloseImage={closeLightbox}
          thumbUrl={thumbUrl}
        />
        {/* The tool- and component-removal dialogs. Rendered once per page; they portal to the body, so they are unaffected by where they sit in the tree. */}
        {wlistTools.removalDialog}
        {pushed.removalDialog}

        {/* Header */}
        <div className="flex shrink-0 items-start justify-between flex-wrap gap-3">
          {!leadsOnly && <div className="min-w-0 flex-1 basis-64">
            <InventoryPageTitle><PanelTitle className="text-xl font-bold flex items-center gap-2">
              <Users size={18} className="text-indigo-400" />
              Wholesale List
            </PanelTitle></InventoryPageTitle>
            {/* Customer data sources; sync status stays with the Sync Customers button. */}
            <div className="mt-1 flex min-w-0 items-center gap-2">
              {/* Keep data sources compact; scroll them when space is tight. */}
              <div
                role="region"
                aria-label="Customer data sources"
                tabIndex={0}
                className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {/* A pill too. Left as bare prose it was the one loose element on a
                  row of plates, so the line read as "a sentence, then some UI"
                  rather than as one band of related facts. Neutral tone: it is
                  the label for the row, not another source. */}
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-dark-border bg-dark-bg3/70 px-2 py-0.5 text-[10px] font-semibold text-dark-text2 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <Users size={10} className="shrink-0 text-dark-text3" />
                  Wholesale customer intelligence
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] font-semibold text-dark-text2 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <FileText size={10} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                  TDO <span className="font-normal text-dark-text3">from Sheet</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] font-semibold text-dark-text2 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <Globe size={10} className="shrink-0 text-indigo-600 dark:text-indigo-400" />
                  WDO<span className="text-dark-text3/50">/</span>KOS<span className="text-dark-text3/50">/</span>IA<span className="text-dark-text3/50">/</span>FAIRE
                  <span className="font-normal text-dark-text3">from Store APIs</span>
                </span>
              </div>
            </div>
          </div>}
          <InventoryToolbar><div className="flex min-w-0 max-w-full flex-wrap items-start gap-2">
            {tab === "dashboard" && <RefreshButton refreshing={manualRefreshing} onRefresh={async () => { setManualRefreshing(true); try { await load(true); } finally { setManualRefreshing(false); } }} />}
            {tab === "dashboard" && (
              <div className="wlist-overview-reach-out">
                <ReachOutFilter value={reachedOut} onChange={setReachedOut} counts={reachOutCounts} />
              </div>
            )}
            {/* ── Columns, moved up here ───────────────────────────────
            It used to sit on a row of its own under the filter bar, holding a
            whole line of vertical space for one button and pushing the sheet
            down with it. It is not a filter — it does not change WHICH
            customers you see, only which columns — so it belongs with the
            page's own chrome, beside Sync Customers, and the sheet gets the
            row back. */}
            {activeTableColumns.length > 0 && <div className={tab === "wholesale_oos" ? "hidden md:block" : ""}><ColumnVisibilityMenu menu={`wholesale:${tab}`} columns={[...(tab === "dashboard" ? [...activeTableColumns].sort((a, b) => dashboardColumnOrder.indexOf(a.key) - dashboardColumnOrder.indexOf(b.key)) : activeTableColumns), ...(tab === "dashboard" ? customColumns.map(col => ({ key: customColumnKey(col.id), label: col.name })) : [])]} isVisible={key => key.startsWith("custom:") ? isColumnVisible(key) : isActiveColumnVisible(key)} onToggle={key => customColumns.some(col => customColumnKey(col.id) === key) ? toggleColumn(key) : toggleActiveColumn(key)} onReset={resetActiveColumns} onReorder={tab === "dashboard" ? (from, to) => setDashboardColumnOrder(previous => { const keys = [...new Set([...previous, ...activeTableColumns.map(column => column.key)])]; keys.splice(keys.indexOf(to), 0, ...keys.splice(keys.indexOf(from), 1)); return keys; }) : undefined} /></div>}

            {!leadsOnly && <div className="relative flex shrink-0 flex-col items-center gap-1">
              <button aria-busy={Boolean(syncing)}
                onClick={startSync}
                disabled={syncing}
                className={`btn-primary h-9 disabled:opacity-50 ${syncing ? "!w-auto gap-1.5 px-2" : ""}`}
              >
                <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
                {syncing ? `Syncing... ${syncPct}%` : "Sync Customers"}
              </button>
              {data?.last_synced && (() => {
                const hours = (Date.now() - new Date(data.last_synced).getTime()) / 3_600_000;
                const tone = hours < 6
                  ? { chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", dot: "bg-emerald-500" }
                  : hours < 24
                    ? { chip: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300", dot: "bg-amber-500" }
                    : { chip: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300", dot: "bg-rose-500" };
                return (
                  <span
                    title={`Last synced ${new Date(data.last_synced).toLocaleString()}`}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold leading-none shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${tone.chip}`}
                  >
                    {/* A live sync gets a pulsing dot; a finished one is steady,
                    so "it is working" and "it is done" are not the same mark. */}
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot} ${syncing ? "animate-pulse" : ""}`} />
                    Last complete sync {timeAgo(data.last_synced)}
                  </span>
                );
              })()}
              {syncStep && (
                <div className="absolute top-full mt-1 right-0 z-50 bg-dark-bg2 border border-dark-border rounded-lg px-3 py-2 text-[10px] min-w-[220px]">
                  {syncing && (
                    <div className="h-1 bg-dark-bg3 rounded-full overflow-hidden mb-1.5">
                      <div className="h-full bg-indigo-500 rounded-full transition-all" style={{ width: `${syncPct}%` }} />
                    </div>
                  )}
                  <span className="text-dark-text2">{syncStep}</span>
                </div>
              )}
            </div>}
          </div></InventoryToolbar>
        </div>

        {/* Tab switcher */}
        {/* The tab row carries the reach-out range on its right.

          That strip has now been three places. In the header it overflowed the
          title/Columns pair and wrapped it. In the filter row it pushed the
          pager onto a second line. On a line of its own it cost the sheet a
          whole row of height for one control.

          This row already ran the full width with nothing but six tabs on the
          left — the space was there, unused, and putting the strip in it moves
          the sheet UP rather than down. `items-center` so the h-8 control sits
          on the tabs' own baseline, and `ml-auto` pins it right, under Columns
          and Sync Customers where the eye already goes for page chrome. */}
        <div className={`${inPanel && tab !== "new_customer_leads" ? "hidden" : "flex"} shrink-0 flex-wrap items-center gap-4 border-b border-dark-border/40 pb-2`}>
          {!leadsOnly && !inPanel && tabs.map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`text-xs font-semibold pb-2 px-1 transition-colors capitalize ${tab === t ? "text-indigo-400 border-b-2 border-indigo-400" : "text-dark-text3 hover:text-dark-text"
                }`}>
              {customerMasterTabLabels[t] || t}
            </button>
          ))}
          {customerLeadsEnabled && tab === "new_customer_leads" && (
            <div className="ml-auto flex flex-wrap items-center gap-2 pb-2">
              <span className="text-xs font-semibold text-dark-text">Lead directory</span>
              {newCustomerLeads && <span className="text-[11px] font-medium tabular-nums text-dark-text3">{filteredLeadRows.length.toLocaleString()} leads</span>}
              {savingLeadCellKey && <span role="status" className="inline-flex items-center gap-1 text-[11px] text-dark-text3"><RefreshCw size={11} /> Saving...</span>}
            </div>
          )}
        </div>

        {/* ── Whiteboard — Overview 1 ────────────────────────────────
          The page-level canvas. Same surface component and same card size as
          the popup's Overview, so a layout learned in one reads the same in
          the other. Tools dropped from the right-hand panel land here too. */}
        {tab === "whiteboard" && (
          <PageLoadingBoundary
            skeletonKey="customer_master"
            tab="whiteboard"
            contentOnly
            scope="page"
            name="First Overview"
            loading={loading}
            error={Boolean(loadError)}
            className="min-h-0 flex-1"
          >
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {loadError && (
                <div role="alert" className="card flex items-center justify-between gap-3 text-xs text-dark-text2">
                  <span>{loadError}</span>
                  <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary shrink-0 text-xs">Retry</button>
                </div>
              )}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                <h2 className="min-w-0 text-sm font-bold text-dark-text">First Overview</h2>

                <div className="flex flex-wrap items-center gap-2">
                  {/* The subject, stated. A canvas of customer cards with no named
                  customer is a canvas nobody can trust. */}
                  <WhiteboardCustomerPicker
                    customers={groupedCustomers}
                    value={whiteboardSubject?.customer_name || ""}
                    loading={loading}
                    onChange={setWhiteboardCustomer}
                  />

                  <WListPushFilter
                    overview1Items={pushed.overview1}
                    overview2Items={pushed.overview2}
                    onToggle={(surface, fieldId) => pushed.requestToggle(surface, fieldId)}
                  />
                </div>
              </div>

              {/* A tool dropped here lands on the canvas below, which is itself a
              drop target and renders tools as cards through
              `attachedIds`/`toolsForSlot("wlist_overview1")`.

              There used to be an `AttachedWidgetSlot` on the same slot key
              directly above it. Both rendered the same attached tools, so one
              drop produced two copies in two separate strips — the "two
              sheets" on the whiteboard. The canvas is the surface that can
              place, move and resize a tool, so the standalone slot is the one
              that goes. The popup's tabs are unaffected: they key their slot
              on `wlist_${modalTab}`, never on `wlist_overview1`. */}
              {wlistLayoutBar("overview1", pushed.overview1.length)}
              <div ref={el => { wlistBoardRef.current.overview1 = el; }} />
              <WListPushSurface
                surface="overview1"
                items={pushed.overview1}
                ctx={{
                  ...fieldCtx,
                  customer: whiteboardSubject,
                  customerKey: (whiteboardSubject?.customer_name || "").trim(),
                  /* Analytics is a pure function of the customer it is given, so it
                     can be bound to the Whiteboard's own subject and renders the
                     real charts here too.
    
                     Work Orders now has its OWN orders, fetched for this subject —
                     it used to read the popup's list, which would have shown one
                     customer's work under another's name. */
                  analyticsSlot: whiteboardSubject && surfaceHas(pushed.overview1, "analytics.main")
                    ? renderCustomerAnalyticsSection(whiteboardSubject)
                    : null,
                  analyticsChartSlot: whiteboardSubject && surfaceHas(pushed.overview1, "analytics.chart")
                    ? renderCustomerAnalyticsSection(whiteboardSubject, "chart")
                    : null,
                  analyticsStylesSlot: whiteboardSubject && surfaceHas(pushed.overview1, "analytics.styles")
                    ? renderCustomerAnalyticsSection(whiteboardSubject, "styles")
                    : null,
                  workOrdersSlot: whiteboardSubject
                    ? renderCustomerWorkSection(whiteboardSubject, whiteboardWorkOrders)
                    : null,

                  /* ── VALIDATION FOUND A REAL DATA BUG HERE ──────────────────────
                     Notes and Links inherited the POPUP's drafts while `customerKey`
                     was overridden to the Whiteboard's subject. So a Manager Notes
                     card on the Whiteboard showed the note of whichever customer the
                     popup had open, and typing in it SAVED that text against the
                     Whiteboard's subject — one customer's note written onto another.
    
                     All three read from per-customer sources, so they can simply be
                     bound to the right customer: `privateNotes` is already keyed by
                     name, and the agent note and links live on the row itself. */
                  privateNote: privateNotes[(whiteboardSubject?.customer_name || "").trim()] ?? "",
                  agentNote: whiteboardSubject?.agent_notes ?? "",
                  linksDraft: parseCustomerLinks(whiteboardSubject?.customer_links),
                }}
                onRemove={uid => pushed.requestRemove("overview1", uid)}
                onMove={(uid, x, y) => pushed.move("overview1", uid, x, y)}
                onResize={(uid, w, h, manual) => pushed.resize("overview1", uid, w, h, manual)}
                emptyLabel=""
                attachedIds={toolsForSlot("wlist_overview1").ids}
                attachedSettings={toolsForSlot("wlist_overview1").settings}
                attachedPositions={toolsForSlot("wlist_overview1").positions}
                onAttachedRemove={id => wlistTools.requestRemove("wlist_overview1", id, "the Whiteboard")}
                onAttachedSettingsChange={(id, patch) => wlistTools.patchSettings(`wlist_overview1_${id}`, patch)}
                onAttachedMove={(id, x, y) => wlistTools.movePosition(`wlist_overview1_${id}`, x, y)}
                onAttachedResize={(id, w, h, manual) => wlistTools.resizePosition(`wlist_overview1_${id}`, w, h, manual)}
                /* Attached AND placed where it was dropped — `attach` alone left
                   the tool positionless, so it was auto-flowed to the bottom. */
                onAttachedDrop={(id, x, y) => {
                  wlistTools.attach("wlist_overview1", id);
                  if (x !== undefined && y !== undefined) wlistTools.movePosition(`wlist_overview1_${id}`, x, y);
                }}
                minHeight={typeof window !== "undefined" ? Math.max(560, window.innerHeight - 320) : 560}
              />
            </div>
          </PageLoadingBoundary>
        )}

        {customerLeadsEnabled && tab === "new_customer_leads" && (
          <div className="new-customer-leads min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="relative w-full sm:w-auto">
                <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={leadSearch}
                  onChange={e => setLeadSearch(e.target.value)}
                  placeholder="Search name, email, phone..."
                  aria-label="Search leads"
                  className="input-field h-9 w-full pl-7 pr-7 sm:w-56"
                />
                {leadSearch && (
                  <button
                    type="button"
                    onClick={() => setLeadSearch("")}
                    aria-label="Clear lead search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded text-dark-text3 transition-colors duration-150 hover:text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <CustomerFilterDropdown
                value={leadStore}
                onChange={setLeadStore}
                ariaLabel="Filter leads by store"
                tone="indigo"
                icon=<Building2 size={11} />
                widthClass="w-[150px]"
                sizeClass={FILTER_SIZE}
                align="left"
                searchable
                searchPlaceholder="Find a store"
                options={[{ value: "", label: "All stores" }, ...leadStoreOptions.map(value => ({ value, label: value }))]}
              />
              <CustomerFilterDropdown
                value={leadCountry}
                onChange={setLeadCountry}
                ariaLabel="Filter leads by country"
                tone="sky"
                icon=<Globe size={11} />
                widthClass="w-[168px]"
                sizeClass={FILTER_SIZE}
                align="left"
                searchable
                searchPlaceholder="Find a country"
                options={[{ value: "", label: "All countries" }, ...leadCountryOptions.map(value => ({ value, label: value }))]}
              />
              {(leadSearch || leadStore || leadCountry) && (
                <button
                  type="button"
                  onClick={() => { setLeadSearch(""); setLeadStore(""); setLeadCountry(""); }}
                  className="btn-secondary inline-flex h-9 cursor-pointer items-center gap-1 text-xs"
                >
                  <X size={11} /> Clear
                </button>
              )}
              <InventoryToolbar><div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
                {newCustomerLeads?.source_url && (
                  <a href={newCustomerLeads.source_url} target="_blank" rel="noreferrer" className="btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 text-xs">
                    <ExternalLink size={12} /> Open sheet
                  </a>
                )}
                <button aria-busy={Boolean(newCustomerLeadsLoading)}
                  type="button"
                  onClick={() => loadNewCustomerLeads(true)}
                  disabled={newCustomerLeadsLoading}
                  aria-label="Refresh leads"
                  className="btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw size={12} /> {(newCustomerLeadsLoading) ? "Refreshing…" : "Refresh"}
                </button>
                {canEditLeads && (
                  <button aria-busy={Boolean(addingLeadRow)}
                    type="button"
                    onClick={addLeadRow}
                    disabled={addingLeadRow || newCustomerLeadsLoading}
                    className="btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Plus size={12} />
                    {addingLeadRow ? "Adding..." : "Add Row"}
                  </button>
                )}
                {canEditLeads && (
                  <button
                    type="button"
                    aria-pressed={editingLeadRows}
                    onClick={() => setEditingLeadRows(editing => !editing)}
                    className="btn-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 text-xs"
                  >
                    {editingLeadRows ? <Check size={12} /> : <Pencil size={12} />}
                    {editingLeadRows ? "Done editing" : "Edit rows"}
                  </button>
                )}
              </div></InventoryToolbar>
              <div className="hidden">
                <CustomerFilterDropdown
                  value={String(leadPageSize)}
                  onChange={value => { setLeadPageSize(Number(value) || 50); setLeadPage(1); }}
                  ariaLabel="Leads per page"
                  tone="slate"
                  icon=<LayoutGrid size={11} />
                  widthClass="w-[112px]"
                  sizeClass={FILTER_SIZE}
                  align="left"
                  options={[50, 100, 250, 500, 1000].map(value => ({ value: String(value), label: value + "/page" }))}
                />
                <div className="inline-flex h-8 items-center overflow-hidden rounded-md border border-dark-border bg-dark-bg2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLeadPage(p => Math.max(1, p - 1))}
                    disabled={leadPage <= 1}
                    aria-label="Previous leads page"
                    className="flex h-full cursor-pointer items-center gap-0.5 px-2 font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft size={12} /> Prev
                  </button>
                  <span className="flex h-full items-center border-x border-dark-border px-2 font-mono font-semibold tabular-nums text-dark-text3" aria-live="polite">
                    {leadPage}/{leadTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setLeadPage(p => Math.min(leadTotalPages, p + 1))}
                    disabled={leadPage >= leadTotalPages}
                    aria-label="Next leads page"
                    className="flex h-full cursor-pointer items-center gap-0.5 px-2 font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            </div>

            {leadGridError && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-dark-border bg-dark-bg2 px-3 py-2.5 text-xs text-dark-text">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-dark-accent" />
                <span className="flex-1">{leadGridError}</span>
                <button type="button" onClick={() => setLeadGridError("")} aria-label="Dismiss lead update error" className="cursor-pointer rounded p-1 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus-visible:ring-2 focus-visible:ring-dark-accent">
                  <X size={12} />
                </button>
              </div>
            )}

            <PageLoadingBoundary
              skeletonKey="customer_master:new_customer_leads"
              tab="new_customer_leads"
              contentOnly
              scope="page"
              name="New Customers Leads"
              loading={!newCustomerLeads && (newCustomerLeadsLoading || !newCustomerLeadsError)}
              error={Boolean(newCustomerLeadsError)}
              columns={[...(isLeadColumnVisible("row") ? [{ key: "row", label: "Row", kind: "text" as const }] : []), ...leadVisibleHeaders.map(header => ({ key: header, label: header, kind: "text" as const }))]}
            >
              <section aria-label="Lead directory" className="card flex max-h-[calc(100vh-260px)] min-w-0 flex-col overflow-hidden p-0">
                {newCustomerLeadsError && !newCustomerLeads ? (
                  <div role="alert" className="flex flex-col items-center gap-2 px-4 py-12 text-center">
                    <AlertTriangle size={22} className="text-dark-accent" />
                    <h3 className="text-sm font-semibold text-dark-text">Could not load leads</h3>
                    <p className="max-w-lg text-xs text-dark-text2">{newCustomerLeadsError}</p>
                    <button type="button" disabled={newCustomerLeadsLoading} onClick={() => loadNewCustomerLeads(true)} className="mt-2 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border px-3 text-xs font-semibold text-dark-text transition-colors duration-150 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent">
                      <RefreshCw size={12} /> Try again
                    </button>
                  </div>
                ) : filteredLeadRows.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
                    <Users size={24} className="text-dark-text3" />
                    <h3 className="text-sm font-semibold text-dark-text">{leadRows.length ? "No matching leads" : "No leads yet"}</h3>
                    <p className="text-xs text-dark-text2">{leadRows.length ? "Try a different search, store or country." : "New leads will appear here when they are added to the sheet."}</p>
                    {(leadSearch || leadStore || leadCountry) && (
                      <button type="button" onClick={() => { setLeadSearch(""); setLeadStore(""); setLeadCountry(""); }} className="mt-2 h-8 cursor-pointer rounded-md border border-dark-border px-3 text-xs font-semibold text-dark-text transition-colors duration-150 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent">Clear filters</button>
                    )}
                  </div>
                ) : (
                  <div className="min-h-0 flex-1 overflow-auto">
                    <ColorableTable id="CustomerMasterPage-4"><table className="w-full table-fixed border-collapse text-xs" style={{ minWidth: Math.max(160, leadTableWeight * 12.4) }}>
                      <caption className="sr-only">New customer leads. Click a row or press Enter on a focused row to open details. Use Edit rows to update cells.</caption>
                      <thead className="border-b-2 border-dark-border bg-dark-bg2">
                        <tr>
                          {isLeadColumnVisible("row") && <th scope="col" style={{ width: (4 / leadTableWeight) * 100 + "%" }} className={`${HEAD_CELL} px-2`}><span className={headPill("neutral")}>Row</span></th>}
                          {leadVisibleHeaders.map(header => (
                            <th scope="col" key={header} title={header} style={{ width: (leadColumnWeight(header) / leadTableWeight) * 100 + "%" }} className={`${HEAD_CELL} px-2`}>
                              <span className="block overflow-hidden [&>span]:max-w-full [&>span]:overflow-hidden">
                                <span className={headPill(leadHeadTone(header))}>{leadHeaderKey(header) === "language" ? "Language" : header}</span>
                              </span>
                            </th>
                          ))}
                          {canEditLeads && <AddColumnHeader canEdit onAdd={addLeadColumnByName} onError={setLeadGridError} thClassName={HEAD_CELL} />}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-dark-border/50">
                        {visibleLeadRows.map(lead => (
                          <tr
                            key={lead.sheet_row}
                            tabIndex={0}
                            aria-label={"Open lead " + leadFullName(lead) + ", row " + lead.sheet_row}
                            aria-haspopup="dialog"
                            onClick={() => openLead(lead)}
                            onKeyDown={event => {
                              if (event.target !== event.currentTarget) return;
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                openLead(lead);
                              }
                            }}
                            className="group h-[52px] cursor-pointer transition-colors duration-150 hover:bg-dark-bg3/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent focus-within:bg-dark-bg3/40"
                          >
                            {isLeadColumnVisible("row") && <td className="px-2 py-2 text-center align-middle">
                              <span className="text-[11px] tabular-nums text-dark-text3">{lead.sheet_row}</span>
                            </td>}
                            {leadVisibleHeaders.map(header => (
                              <td key={header} className="px-2 py-2 text-center align-middle text-dark-text2">
                                {renderEditableLeadCell(lead, header)}
                              </td>
                            ))}
                            {canEditLeads && <td className="w-0 p-0" />}
                          </tr>
                        ))}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                )}

                {newCustomerLeads && !newCustomerLeadsError && (
                  <>
                    <ProductTablePagination
                      page={leadPage}
                      totalPages={leadTotalPages}
                      pageSize={leadPageSize}
                      totalCount={filteredLeadRows.length}
                      noun="leads"
                      pageSizeOptions={[50, 100, 250, 500, 1000]}
                      onPageChange={setLeadPage}
                      onPageSizeChange={size => { setLeadPageSize(size); setLeadPage(1); }}
                    />
                    <div className="hidden">
                      <span>{editingLeadRows ? "Cell edits save automatically · Click outside a field to open lead details" : "Click any row to open lead details"}</span>
                      <span className="font-mono tabular-nums">
                        {filteredLeadRows.length ? (leadPage - 1) * leadPageSize + 1 : 0}–{Math.min(leadPage * leadPageSize, filteredLeadRows.length)} of {filteredLeadRows.length.toLocaleString()}
                      </span>
                    </div>
                  </>
                )}
              </section>
            </PageLoadingBoundary>
          </div>
        )}

        {selectedLead && (() => {
          const lead = selectedLead;
          const leadName = leadFullName(lead);
          const storeValue = getLeadValue(lead, findLeadHeader("Store"));
          const leadModalTabs = [
            { key: "overview" as const, label: "Overview" },
            { key: "work_order" as const, label: "Work" },
            { key: "notes" as const, label: "Notes" },
          ];
          const overviewFields = [
            { header: findLeadHeader("Email"), tone: "blue" },
            { header: findLeadHeader("Phone"), tone: "green" },
            { header: findLeadHeader("Country"), tone: "teal" },
            ...leadDetailHeaders.map((header, index) => ({ header, tone: ["teal", "gold", "terracotta", "green"][index % 4] })),
          ];
          return (
            <NewCustomerLeadDialog
              key={lead.sheet_row}
              title={leadName}
              store={storeValue}
              rowNumber={lead.sheet_row}
              onClose={() => setSelectedLead(null)}
              actions={
                <button
                  type="button"
                  aria-expanded={showLeadWorkPanel}
                  onClick={() => setShowLeadWorkPanel(open => !open)}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-2.5 text-[11px] font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                >
                  <ClipboardList size={12} />
                  {showLeadWorkPanel ? "Close Work" : "Work"}
                </button>
              }
              onCloseWorkPanel={() => setShowLeadWorkPanel(false)}
              workPanel={showLeadWorkPanel ? (
                <div className="flex h-full min-h-0 min-w-0 flex-col [&_input]:!text-dark-text [&_textarea]:!text-dark-text [&_select]:!text-dark-text">
                  <WorkOrderPanel
                    itemId={leadWorkItemId(lead)}
                    itemType="customer"
                    initialDescription={leadWorkDescription(lead)}
                    titlePrefix="Customer Task: "
                    version={leadWorkPanelVersion}
                    onUpdated={() => {
                      setLeadWorkPanelVersion(v => v + 1);
                      loadLeadWorkOrders(lead);
                    }}
                    onClose={() => setShowLeadWorkPanel(false)}
                  />
                </div>
              ) : undefined}
            >
              <div className="shrink-0">
                <div role="tablist" aria-label="Lead sections" className="tm-e product-popup-tabs">
                  {leadModalTabs.map((item, index) => (
                    <button
                      key={item.key}
                      id={"lead-tab-" + item.key}
                      type="button"
                      role="tab"
                      aria-selected={leadModalTab === item.key}
                      aria-controls={"lead-panel-" + item.key}
                      tabIndex={leadModalTab === item.key ? 0 : -1}
                      onClick={() => setLeadModalTab(item.key)}
                      onKeyDown={event => {
                        let nextIndex = index;
                        if (event.key === "ArrowRight") nextIndex = (index + 1) % leadModalTabs.length;
                        else if (event.key === "ArrowLeft") nextIndex = (index + leadModalTabs.length - 1) % leadModalTabs.length;
                        else if (event.key === "Home") nextIndex = 0;
                        else if (event.key === "End") nextIndex = leadModalTabs.length - 1;
                        else return;
                        event.preventDefault();
                        const nextTab = leadModalTabs[nextIndex].key;
                        setLeadModalTab(nextTab);
                        document.getElementById("lead-tab-" + nextTab)?.focus();
                      }}
                      className="transition-colors duration-150"
                    >
                      <ProductTabIcon label={item.label} />{item.label}
                      {item.key === "work_order" && !leadWorkOrdersLoading && <span className="tm-n">{leadWorkOrders.length}</span>}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div
                  id={"lead-panel-" + leadModalTab}
                  role="tabpanel"
                  aria-labelledby={"lead-tab-" + leadModalTab}
                  tabIndex={0}
                  className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent sm:p-5"
                >
                  {leadModalTab === "overview" && (
                    /* Built from the SAME pieces as the customer popup's Customer
                       Details — bordered panel, orange section pill, icon label
                       pills and plain values in wrapping rows — so a lead and a
                       customer read as the same kind of record. */
                    <section className="rounded-md border border-dark-border bg-dark-bg2 p-4">
                      <div className="mb-3 flex flex-wrap items-center gap-2">
                        {sectionTitlePill(<Building2 size={11} />, "Lead Details", "orange")}
                        <div className="h-px min-w-[16px] flex-1 bg-dark-border" />
                        {canAssignTask && (
                          <button
                            type="button"
                            onClick={() => { setLeadModalTab("work_order"); setShowLeadWorkPanel(true); }}
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-2.5 text-[10px] font-bold text-indigo-700 transition-colors duration-150 hover:bg-indigo-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent dark:text-indigo-300"
                          >
                            <Plus size={12} /> Assign task
                          </button>
                        )}
                      </div>
                      <dl className="flex flex-wrap gap-3">
                        {overviewFields.map(field => {
                          const look = leadFieldLook(field.header);
                          const raw = getLeadValue(lead, field.header);
                          const empty = !raw || /^[-–—]$/.test(String(raw).trim());
                          return (
                            <div
                              key={field.header}
                              style={{ flex: "1 1 200px" }}
                              className="min-w-0 rounded-md border border-dark-border bg-dark-bg2 p-3 transition-colors duration-150 hover:border-dark-border2"
                            >
                              <dt className="mb-2">{fieldLabelPill(look.icon, field.header, look.tone)}</dt>
                              <dd className="break-words text-[12px] font-semibold leading-relaxed text-dark-text">
                                {empty ? <span className="font-normal text-dark-text3">Not set</span> : renderLeadDetailValue(field.header, raw)}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                    </section>
                  )}

                  {leadModalTab === "notes" && (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[11px] font-bold uppercase tracking-wide text-dark-text">Notes</h3>
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-dark-text3"><Shield size={12} /> Only visible to you</span>
                      </div>
                      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                        {([{ key: "manager", label: "Manager notes" }, { key: "agent", label: "Agent notes" }] as const).map(note => (
                          <section key={note.key} className="overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
                            <div className="flex items-center justify-between gap-2 border-b border-dark-border px-4 py-3">
                              <label htmlFor={"lead-note-" + note.key} className="text-[11px] font-semibold text-dark-text">{note.label}</label>
                              {savingPrivateNote && <span role="status" className="inline-flex items-center gap-1 text-[10px] text-dark-text3"><RefreshCw size={11} /> Saving...</span>}
                            </div>
                            <div className="p-3">
                              <textarea
                                id={"lead-note-" + note.key}
                                value={privateNotes[leadNoteKey(lead, note.key)] || ""}
                                disabled={!canEditNotes}
                                onChange={event => {
                                  if (!canEditNotes) return;
                                  const key = leadNoteKey(lead, note.key);
                                  const value = event.currentTarget.value;
                                  setPrivateNotes(prev => ({ ...prev, [key]: value }));
                                  schedulePrivateNoteSave(key, value);
                                }}
                                placeholder={auth.canEdit("w_list") ? "Write a note for this lead..." : "No notes recorded."}
                                className="min-h-[260px] w-full resize-y rounded-md border border-dark-border bg-dark-bg3/20 p-3 text-xs leading-relaxed text-dark-text outline-none transition-colors duration-150 placeholder:text-dark-text3 focus:border-dark-accent focus:ring-1 focus:ring-dark-accent/30 disabled:cursor-not-allowed"
                              />
                            </div>
                          </section>
                        ))}
                      </div>
                    </>
                  )}

                  {leadModalTab === "work_order" && (
                    <section className="overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dark-border px-4 py-3">
                        <h3 className="text-[11px] font-bold uppercase tracking-wide text-dark-text">Linked work orders</h3>
                        {!showLeadWorkPanel && (
                          <button type="button" onClick={() => setShowLeadWorkPanel(true)} className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border px-2.5 text-[11px] font-semibold text-dark-accent transition-colors duration-150 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent">
                            <Plus size={12} /> Open work panel
                          </button>
                        )}
                      </div>
                      <div className="p-4">
                        {<PageLoadingBoundary loading={Boolean(leadWorkOrdersLoading)} compact skeleton={<PageSkeleton name="Lead work orders" variant="detail" className="!min-h-0 !h-auto"><div className="flex gap-3 overflow-hidden">{["Pending Approval", "To Do", "In Progress", "On Hold", "Done"].map(status => <div key={status} className="min-w-[180px] flex-1 space-y-3 rounded-md border border-dark-border p-3"><div className="text-xs font-semibold text-dark-text2">{status}</div><SkCardGrid count={2} columns={1} cardHeight={100} /></div>)}</div></PageSkeleton>}>{(leadWorkOrdersLoading) ? null : (leadWorkOrders.length === 0 ? (
                          <div className="flex flex-col items-center gap-2 py-12 text-center">
                            <ClipboardList size={24} className="text-dark-text3" />
                            <h3 className="text-xs font-semibold text-dark-text">No linked work orders yet</h3>
                            <p className="max-w-sm text-xs text-dark-text2">Use the work panel to create a follow-up for this lead.</p>
                          </div>
                        ) : (
                          <WorkOrderKanban
                            workOrders={leadWorkOrders}
                            isAdmin={auth.canEdit("work_orders")}
                            onSelectWorkOrder={(id: number) => setSelectedLeadWorkOrderId(id)}
                            onStatusChange={handleLeadWorkOrderStatusChange}
                            onPriorityChange={handleLeadWorkOrderPriorityChange}
                          />
                        ))}</PageLoadingBoundary>}
                      </div>
                    </section>
                  )}
                </div>


              </div>
            </NewCustomerLeadDialog>
          );
        })()}
        {tab === "connection_sheet" && (() => {
          function formatDateTime(ts?: number | string | null): string {
            if (!ts) return "Loading...";
            try {
              const d = new Date(ts);
              if (isNaN(d.getTime())) return "Loading...";
              const day = String(d.getDate()).padStart(2, '0');
              const month = d.toLocaleString('default', { month: 'short' });
              const year = d.getFullYear();
              const time = d.toLocaleTimeString('default', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
              return `${month}-${day}-${year} ${time}`;
            } catch {
              return "Loading...";
            }
          }

          function CsMatrix({ cols }: { cols: { header: string; source: string; note?: string; updatedAt: string }[] }) {
            return (
              <div className="overflow-x-auto">
                <ColorableTable id="CustomerMasterPage-5"><table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold text-dark-text2">
                      <th className="px-2 py-2.5 min-w-[120px] sticky left-0 bg-dark-bg2 z-10">Name</th>
                      {cols.map(c => (
                        <th key={c.header} className="px-2 py-2.5 min-w-[130px] whitespace-nowrap">{c.header}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dark-border/50 text-dark-text">
                    <tr className="hover:bg-dark-bg3/50 transition-colors h-10">
                      <td className="px-2 py-2 font-semibold text-dark-text sticky left-0 bg-dark-bg2">Connection</td>
                      {cols.map(c => (
                        <td key={c.header} className="px-2 py-2">
                          <div className="text-dark-text2">{c.source}</div>
                          {c.note && <div className="text-[10px] text-dark-text3 mt-0.5">{c.note}</div>}
                        </td>
                      ))}
                    </tr>
                    <tr className="hover:bg-dark-bg3/50 transition-colors h-10">
                      <td className="px-2 py-2 font-semibold text-dark-text sticky left-0 bg-dark-bg2">Updated At</td>
                      {cols.map(c => (
                        <td key={c.header} className="px-2 py-2 text-dark-text2 tabular-nums">{c.updatedAt || "-"}</td>
                      ))}
                    </tr>
                  </tbody>
                </table></ColorableTable>
              </div>
            );
          }

          const masterUpdatedAt = formatDateTime(customerMasterFetchedAt);
          const wholesaleOosUpdatedAt = formatDateTime(wholesaleOosFetchedAt);

          const cols = [
            { header: "Store", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Customer", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Country", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Comm Preferences", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Task", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Spend (365d)", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Frequency", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Last Order", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Revenue", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Risk Flag", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Register Date", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Manager Notes", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
            { header: "Agent Notes", source: "Google Sheets / Shopify", updatedAt: masterUpdatedAt },
          ];
          const wholesaleOosCols = (wholesaleOosHeaders.length > 0 ? wholesaleOosHeaders : ["Loading..."]).map(header => ({
            header,
            source: "Google Sheets API",
            note: "WHOLESALE_OOS_SHEET_URL",
            updatedAt: wholesaleOosUpdatedAt,
          }));

          /* ── Customer Info · Extra Customer Details ───────────────────────
             What the popup's Extra Customer Details section is actually built
             from. These are the CANONICAL column names: five stores each have
             their own workbook spelling the same facts differently ("Public
             Emails" / "Additional Email" / "Emails Found Online"), and
             `services/customer_directory.py` maps every one of them onto the
             names below. Kept verbatim — renaming them here would mean one
             column is called two things between the sheet, the backend and this
             table. Every one is read-only: the sheet is the only writer.
  
             Only facts the customer record does NOT already hold reach the
             popup; the comparison lives in `customerExtraFieldDefs`. */
          const faireUpdatedAt = formatDateTime(faireSheetStatus?.synced_at);
          const faireCols = [
            ["place_title", "Storefront name"],
            ["place_address", "Storefront address"],
            ["place_phone", "Storefront phone"],
            ["website_url", "Shop website"],
            ["website_business_name", "Public business name"],
            ["public_emails", "Public emails"],
            ["public_phones", "Public phones"],
            ["public_addresses", "Public addresses"],
            ["contact_page_url", "Contact page"],
            ["about_page_url", "About page"],
            ["instagram_url", "Instagram"],
            ["facebook_url", "Facebook"],
            ["linkedin_url", "LinkedIn"],
            ["tiktok_url", "TikTok"],
            ["pinterest_url", "Pinterest"],
            ["youtube_url", "YouTube"],
            ["x_url", "X"],
          ].map(([header, note]) => ({
            header,
            source: "Google Sheets API",
            note,
            updatedAt: faireUpdatedAt,
          }));

          return (
            <div className="space-y-4">
              <div className="flex gap-1 border-b border-dark-border">
                {([
                  { key: "overview", label: "Overview" },
                  { key: "wholesale_oos", label: "Wholesale OOS" },
                  { key: "customer_info", label: "Customer Info" },
                ] as const).filter(t => t.key !== "wholesale_oos" || wholesaleOosEnabled).map(t => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setConnectionSheetSubTab(t.key)}
                    className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors border-t border-x ${connectionSheetSubTab === t.key
                        ? "border-dark-border bg-dark-bg2 text-dark-text border-b-dark-bg2 -mb-px"
                        : "border-transparent text-dark-text3 hover:text-dark-text2"
                      }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {connectionSheetSubTab === "overview" && (
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <Users size={14} className="text-indigo-400" />
                    <h4 className="text-xs font-bold text-dark-text">Overview Tab</h4>
                  </div>
                  <CsMatrix cols={cols} />
                </div>
              )}
              {wholesaleOosEnabled && connectionSheetSubTab === "wholesale_oos" && (
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <FileText size={14} className="text-emerald-400" />
                    <h4 className="text-xs font-bold text-dark-text">Wholesale OOS Tab</h4>
                  </div>
                  <CsMatrix cols={wholesaleOosCols} />
                </div>
              )}
              {connectionSheetSubTab === "customer_info" && (
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <Store size={14} className="text-cyan-400" />
                    <h4 className="text-xs font-bold text-dark-text">Customer Info Tab &middot; Extra Customer Details</h4>
                    <span className="text-[10px] text-dark-text3">
                      {faireSheetStatus
                        ? `${faireSheetStatus.rows.toLocaleString()} customers enriched across ${faireSheetStatus.stores?.length ?? 0} store directories`
                        : "Loading..."}
                    </span>
                  </div>
                  <CsMatrix cols={faireCols} />
                </div>
              )}
            </div>
          );
        })()}

        {tab === "connections" ? (
          <div className="space-y-4 mt-1">
            <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
              <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
              <div>
                <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
                <p className="text-[11px] text-dark-text3 mt-0.5">
                  This page syncs TDO customers from Google Sheet and WDO/KOS/IA/FAIRE customers from Shopify store APIs.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Google Sheets API */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <FileText size={15} className="text-emerald-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                      <p className="text-[9px] text-dark-text3">Wholesale List</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Pulls store, customer name, persona, spend, AOV, frequency, health status, anomaly flags, and recommendations from the Wholesale List sheet.
                </p>
                <div className="mb-4">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Wholesale List", "Sync Customers"].map(item => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Wholesale List Sheet:</span>
                    <a
                      href="https://docs.google.com/spreadsheets/d/12eubVaosgBhLEaEeP0ERAZPOwcC0LVaF3uoZw9gF6-M/edit"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-semibold text-right underline underline-offset-2"
                    >
                      Open Sheet
                      <ExternalLink size={10} />
                    </a>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Tab:</span>
                    <span className="text-dark-text2 font-semibold text-right">Customer_Intel_Master</span>
                  </div>
                </div>
              </div>

              {/* Wholesale OOS Google Sheet */}
              {wholesaleOosEnabled && <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <FileText size={15} className="text-emerald-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                      <p className="text-[9px] text-dark-text3">Wholesale OOS</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Powers the Wholesale OOS tab with the same editable Google Sheets synchronization used by Template Sheet.
                </p>
                <div className="mb-4">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Wholesale OOS", "Customer Master", "Bidirectional Sync"].map(item => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Wholesale OOS Sheet:</span>
                    <a
                      href="https://docs.google.com/spreadsheets/d/1VtXFVgKvUn-yP0WVTCdvkiVwkRRAlzfFOHSC5EHCTA4/edit?gid=0#gid=0"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-semibold text-right underline underline-offset-2"
                    >
                      Open Sheet
                      <ExternalLink size={10} />
                    </a>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Config env:</span>
                    <span className="text-dark-text2 font-semibold text-right font-mono">WHOLESALE_OOS_SHEET_URL</span>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Tab:</span>
                    <span className="text-dark-text2 font-semibold text-right">gid 0</span>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Sync Mode:</span>
                    <span className="text-dark-text2 font-semibold text-right">Bidirectional CRUD</span>
                  </div>
                </div>
              </div>

              }

              {/* Faire customer details enrichment sheet.

                This source used to be undocumented: the only place it appeared
                in the product was a hard-coded "Open sheet" link inside a
                customer popup card. It is described here now, like every other
                source on this dashboard — what it is, what reads it, how often
                it is re-read and which env var repoints it. */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center">
                      <Store size={15} className="text-cyan-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                      <p className="text-[9px] text-dark-text3">Customer Directories · FAIRE, TDO, WDO, KOS, IA</p>
                    </div>
                  </div>
                  <div className={`flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-full font-bold border ${faireSheetStatus
                      ? "bg-indigo-500/10 text-indigo-400 border-indigo-500/20"
                      : faireStatusError
                        ? "bg-rose-500/10 text-rose-400 border-rose-500/20"
                        : "bg-dark-bg3 text-dark-text3 border-dark-border"
                    }`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${faireSheetStatus ? "bg-indigo-400 animate-pulse" : faireStatusError ? "bg-rose-400" : "bg-dark-text3"}`} />
                    {faireSheetStatus ? "Connected" : faireStatusError ? "Unreachable" : "Checking"}
                  </div>
                </div>
                {canEditCustomerDetails && (
                  <button aria-busy={Boolean(faireSyncing)}
                    type="button"
                    onClick={syncFaireSheet}
                    disabled={faireSyncing}
                    className="mb-3 inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1.5 text-[10px] font-bold text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-50"
                  >
                    <RefreshCw size={11} />
                    {faireSyncing ? "Reading sheet..." : "Sync Now"}
                  </button>
                )}
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  One workbook per store, one row per customer, carrying what our own record does not: storefront name, address
                  and phone, public contact details, website and the shop&apos;s social profiles. Only facts the customer record
                  does not already hold are shown on the popup. Read-only — the sheet is the only writer, and a re-sync replaces
                  that store&apos;s local copy wholesale.
                </p>
                <div className="mb-4">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Customer Info", "Link"].map(item => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                  {/* ── One line per store ────────────────────────────────
                    Four workbooks feed this card now, so one "Open Sheet" link
                    and one row count would have been a card that cannot answer
                    the question it is for: WHICH sheet is stale, and which one
                    stopped being readable. Each store names its own link, its
                    own cached count and its own last-read time.

                    A store showing 0 rows is the signal worth catching — it
                    means the sync has never succeeded for that workbook, which
                    on a shared Google Sheet usually means the link was
                    un-shared rather than that anything broke here. */}
                  {faireSheetStatus?.stores?.length ? (
                    faireSheetStatus.stores.map(source => (
                      <div key={source.store} className="flex justify-between items-center gap-3">
                        <span className="flex items-center gap-1.5 text-dark-text3">
                          <span className="rounded border border-dark-border bg-dark-bg3 px-1.5 py-px font-mono text-[9px] font-bold text-dark-text2">
                            {source.store}
                          </span>
                          <span className="tabular-nums">
                            {source.rows ? `${source.rows.toLocaleString()} customers` : "not read yet"}
                          </span>
                        </span>
                        <a
                          href={source.sheet_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-right font-semibold text-emerald-300 underline underline-offset-2 hover:text-emerald-200"
                          title={
                            `${source.label} · ${source.env_var}`
                            + ` · ${source.tabs.length} tab${source.tabs.length === 1 ? "" : "s"}`
                            + ` (gid ${source.tabs.map(tab => tab.gid).join(", ")})`
                            + ` · last read ${source.synced_at ? new Date(source.synced_at).toLocaleString() : "never"}`
                          }
                        >
                          Open Sheet
                          <ExternalLink size={10} />
                        </a>
                      </div>
                    ))
                  ) : faireStatusError ? (
                    /* The links live on the server's answer, so there are none to
                       offer here — say why, rather than spinning. */
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Directory Sheets:</span>
                      <button
                        type="button"
                        onClick={() => { setFaireStatusError(false); api.customerDirectory.status().then(setFaireSheetStatus).catch(() => setFaireStatusError(true)); }}
                        className="text-rose-300 underline underline-offset-2 hover:text-rose-200"
                        title="The status request failed — the API may be down"
                      >
                        Unavailable · retry
                      </button>
                    </div>
                  ) : (
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Directory Sheets:</span>
                      <span className="text-dark-text3">Loading...</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Cached Rows:</span>
                    <span className="text-dark-text2 font-semibold text-right tabular-nums">
                      {faireSheetStatus ? `${faireSheetStatus.rows.toLocaleString()} across ${faireSheetStatus.stores?.length ?? 0} sheets` : "-"}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Last Read:</span>
                    <span className="text-dark-text2 font-semibold text-right tabular-nums">
                      {faireSheetStatus?.synced_at ? new Date(faireSheetStatus.synced_at).toLocaleString() : "Never"}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Sync Mode:</span>
                    <span className="text-dark-text2 font-semibold text-right">
                      Read-only{faireSheetStatus?.refresh_hours ? ` · every ${faireSheetStatus.refresh_hours}h` : ""}
                    </span>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Match Key:</span>
                    {/* Store AND name. 114 of KOS's customer names also exist in
                      WDO as different people, so the store half is what stops
                      one shop's storefront landing on another's card. */}
                    <span className="text-dark-text2 font-semibold text-right">Store + customer name</span>
                  </div>
                </div>
              </div>

              {/* Shopify Admin API */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                      <Database size={15} className="text-indigo-300" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Shopify Admin API</h4>
                      <p className="text-[9px] text-dark-text3">Customer + order enrichment</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Fills missing company, phone, and address from Shopify customer records, then falls back to recent order shipping or billing addresses.
                </p>
                <div className="mb-4">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Connected Stores</div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { code: "WDO", domain: "wholesaledressoutlet.com" },
                      { code: "KOS", domain: "koscouture.com" },
                      { code: "IA", domain: "immediateapparel.com" },
                      { code: "FAIRE", domain: "faire.com" },
                    ].map(storeInfo => (
                      <div key={storeInfo.code} className="rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-2">
                        <div className="text-[11px] font-bold text-indigo-300">{storeInfo.code}</div>
                        <div className="mt-0.5 truncate text-[9px] text-dark-text3" title={storeInfo.domain}>{storeInfo.domain}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Used For:</span>
                    <span className="text-dark-text2 font-semibold text-right">Company / Address fallback</span>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Lookup Order:</span>
                    <span className="text-dark-text2 font-semibold text-right">Customer email, then latest order</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : tab === "dashboard" && (
          <>
            {/* The customer filters and table belong to Overview and nothing else.
          This was written as an exclusion list — `tab !== "connection_sheet"
          && tab !== "wholesale_oos" && tab !== "new_customer_leads"` — so every
          tab added afterwards inherited them by default. Whiteboard was added
          later, was never added to the list, and so rendered the whole Overview
          filter bar and customer table underneath its canvas.

          Stated as an inclusion test instead, because that is the rule that is
          actually meant: these belong to Overview. A tab added tomorrow gets
          nothing by accident. */}
            {/* ── Filters ─────────────────────────────────────────────────
          One control, six times. They were six different controls before —
          three hand-rolled dropdowns at 200px, a native <select> the OS drew
          its own popup for, a search box and a chip — so they sat at three
          heights and none of their menus matched. Every filter is now the same
          `SkeuoSelect` at the same height and width, told apart by COLOUR
          rather than by shape: store indigo, persona violet, country sky,
          currency emerald, drafts amber. The long lists carry their own search
          box, because scrolling to Guatemala is not a filter. */}
            <div className="wlist-overview-filters flex shrink-0 flex-wrap items-center gap-1.5">
              <div className="relative">
                <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Search name, email, phone, order..."
                  aria-label="Search customers"
                  className="input-field h-9 w-56 pl-7 pr-7"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-dark-text3 transition-colors duration-150 hover:text-dark-text"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>

              <CustomerFilterDropdown
                ariaLabel="Filter by store"
                tone="indigo"
                icon=<Building2 size={11} />
                value={store}
                onChange={setStore}
                searchable
                searchPlaceholder="Find a store"
                align="left"
                widthClass="w-[150px]"
                sizeClass={FILTER_SIZE}
                options={[{ value: "", label: "All stores", hint: String(stores.length) }, ...stores.map(s => ({ value: s, label: s }))]}
              />

              <CustomerFilterDropdown
                ariaLabel="Filter by persona"
                tone="violet"
                icon=<UserRound size={11} />
                value={persona}
                onChange={setPersona}
                align="left"
                widthClass="w-[168px]"
                sizeClass={FILTER_SIZE}
                options={[{ value: "", label: "All personas" }, ...personas.map(p => ({ value: p, label: p }))]}
              />

              <CustomerFilterDropdown
                ariaLabel="Filter by country"
                tone="sky"
                icon=<Globe size={11} />
                value={country}
                onChange={setCountry}
                searchable
                searchPlaceholder="Find a country"
                align="left"
                widthClass="w-[150px]"
                sizeClass={FILTER_SIZE}
                options={[{ value: "", label: "All countries", hint: String(countries.length) }, ...countries.map(c => ({ value: c, label: c }))]}
              />

              <CustomerFilterDropdown
                ariaLabel="Filter by assignee"
                tone="amber"
                icon=<Users size={11} />
                value={assignee}
                onChange={setAssignee}
                searchable
                searchPlaceholder="Find an assignee"
                align="left"
                widthClass="w-[168px]"
                sizeClass={FILTER_SIZE}
                options={[
                  { value: "", label: "All assignees" },
                  ...(data?.has_unassigned ? [{ value: "__unassigned__", label: "Unassigned" }] : []),
                  ...assigneeNames.map(name => ({ value: name, label: name })),
                ]}
              />


              {(store || persona || country || assignee || search || reachedOut) && (
                <button
                  type="button"
                  onClick={() => {
                    setStore("");
                    setPersona("");
                    setCountry("");
                    setAssignee("");
                    setSearch("");
                    /* Cleared with the rest. It was left out while it lived in the
                       header — a filter in a different place is easy to forget, which
                       is another reason it is back down here with its neighbours. */
                    setReachedOut("");
                  }}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-2.5 text-[11px] font-semibold text-dark-text3 transition-colors duration-150 hover:border-rose-500/40 hover:text-dark-text"
                >
                  <X size={11} />
                  Clear
                </button>
              )}

              {/* Keep paging together at the right edge, including when filters wrap. */}
              <div className="hidden">
                {/* Rows per page — the LAST native `<select>` in this bar. Every
              other control up here became a `SkeuoSelect` when the six filters
              were unified; this one was missed, so it sat at a different
              height, with a different radius, a different focus ring and an OS
              menu that could not match the others. Now it is the same control
              as its neighbours, told apart by tone like they are.

              50/page is new and deliberately FIRST: the sheet paints ~15 cells
              per row, so the smallest page is the fastest one to look at, and
              100 was previously the floor. */}
                <CustomerFilterDropdown
                  ariaLabel="Rows per page"
                  tone="slate"
                  icon=<LayoutGrid size={11} />
                  value={String(pageSize)}
                  onChange={v => {
                    setPageSize(Number(v) || 500);
                    /* Page 1, always. Staying on page 9 after shrinking the page size
                       can land past the end of the result and show an empty sheet. */
                    setPage(1);
                  }}
                  align="left"
                  widthClass="w-[112px]"
                  sizeClass={FILTER_SIZE}
                  options={[50, 100, 250, 500, 1000].map(n => ({ value: String(n), label: `${n}/page` }))}
                />

                {/* Prev / page / Next as one segmented unit rather than three loose
              pieces at three widths. Grouping them says they belong together
              and lets the pair sit at exactly FILTER_SIZE like everything else
              on the row. */}
                <div className={`inline-flex items-center overflow-hidden rounded-md border border-dark-border bg-dark-bg2 ${FILTER_SIZE}`}>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page <= 1}
                    aria-label="Previous page"
                    className="flex h-full cursor-pointer items-center gap-0.5 px-2 font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    <ChevronLeft size={12} /> Prev
                  </button>
                  {/* Monospace so the number does not jostle its neighbours as it
                grows from 1/117 to 11/117 — the buttons would otherwise shift
                under the cursor between clicks. */}
                  <span className="flex h-full items-center border-x border-dark-border px-2 font-mono font-semibold tabular-nums text-dark-text3">
                    {page}/{totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page >= totalPages}
                    aria-label="Next page"
                    className="flex h-full cursor-pointer items-center gap-0.5 px-2 font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </div>

            </div>

            {/* Table */}
            {loadError && data && <div role="alert" className="card flex items-center justify-between gap-3 text-xs text-dark-text2"><span>{loadError}</span><button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary shrink-0 text-xs">Retry</button></div>}
            <PageLoadingBoundary
              skeletonKey="customer_master"
              tab="dashboard"
              className="wlist-overview-sheet"
              contentOnly
              scope="page"
              name="Wholesale List"
              loading={loading}
              error={Boolean(loadError)}
              columns={[
                ...CUSTOMER_COLUMNS.filter(column => isColumnVisible(column.key)).map(column => ({ ...column, label: column.key === "frequency" ? "Freq" : column.label, kind: column.key === "communicationPreference" || column.key === "store" ? "dropdown" as const : "text" as const })),
                ...visibleCustomColumns.map(column => ({ key: customColumnKey(column.id), label: column.name, kind: "text" as const })),
              ]}
            >
              {loadError && !data ? (
                /* A failed load is not an empty result, and saying so is the
                   difference between "the data is gone" and "try a smaller page". */
                <div className="card flex flex-1 flex-col items-center justify-center gap-3 py-14 text-center">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400">
                    <AlertTriangle size={18} aria-hidden />
                  </span>
                  <p className="max-w-sm px-4 text-xs leading-relaxed text-dark-text2">{loadError}</p>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void load()}
                    className="btn-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 text-[11px]"
                  >
                    <RefreshCw size={12} aria-hidden />
                    Try again
                  </button>
                </div>
              ) : customers.length === 0 ? (
                <div className="card flex flex-1 flex-col items-center justify-center py-16 text-center">
                  <Users size={24} className="text-dark-text3 mx-auto mb-2" />
                  <p className="text-xs text-dark-text3">
                    {data?.total === 0 && !store && !persona && !country && !assignee && !searchQuery.trim()
                      ? 'No data yet - click "Sync Customers" to load customers'
                      : "No customers match the current filters"}
                  </p>
                </div>
              ) : (
                <section aria-label="Customer overview sheet" className="card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-0">
                  {columnError && (
                    <div className="shrink-0 border-b border-red-500/20 bg-red-500/[0.04] px-4 py-2 text-xs text-red-300">
                      {columnError}
                    </div>
                  )}
                  {/* The rows own the remaining space, with headers pinned inside the
              scroll area and pagination kept outside it. */}
                  <div role="region" aria-label="Customer overview table" tabIndex={0} className="wlist-xscroll min-h-0 min-w-0 flex-1 overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500">
                    {/* Fixed layout keeps long values within their columns. The nine
                  data columns share the full width, with horizontal scrolling
                  below 1100px to keep their headers and controls readable. */}
                    <ColorableTable id="CustomerMasterPage-6" label="Customers" manageColumns={false} order={dashboardColumnOrder} onOrderChange={setDashboardColumnOrder}><table className="min-w-[1100px] w-full table-fixed border-separate border-spacing-0 text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-dark-border">
                          {isColumnVisible("store") && (
                            <th data-col="store" className={`${HEAD_CELL} w-[11%]`}><span className={headPill("identity")} title="Not sortable">Store</span></th>
                          )}
                          {isColumnVisible("customer") && (
                            <th data-col="customer" className={`${HEAD_CELL} w-[14%]`}><span className={headPill("identity")} title="Not sortable">Customer</span></th>
                          )}
                          {isColumnVisible("communicationPreference") && (
                            <th data-col="communicationPreference" className={`${HEAD_CELL} w-[15%]`}><span className={headPill("comms")} title="Not sortable">Comm Prefrences</span></th>
                          )}
                          {isColumnVisible("spend") && (
                            <th data-col="spend" className={`${HEAD_CELL} w-[10%]`} aria-sort={sort?.key === "total_spend_365d" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
                              <SortHeader pill tone="money" align="center" label="Spend (365d)" active={sort?.key === "total_spend_365d"} dir={sort?.dir} onClick={() => toggleSort("total_spend_365d")} />
                            </th>
                          )}
                          {isColumnVisible("frequency") && (
                            <th data-col="frequency" className={`${HEAD_CELL} w-[7%]`} aria-sort={sort?.key === "frequency" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
                              <SortHeader pill tone="orders" align="center" label="Freq" active={sort?.key === "frequency"} dir={sort?.dir} onClick={() => toggleSort("frequency")} />
                            </th>
                          )}
                          {isColumnVisible("lastOrder") && (
                            <th data-col="lastOrder" className={`${HEAD_CELL} w-[10%]`} aria-sort={sort?.key === "last_order_date" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
                              <SortHeader pill tone="time" align="center" label="Last Order" active={sort?.key === "last_order_date"} dir={sort?.dir} onClick={() => toggleSort("last_order_date")} />
                            </th>
                          )}
                          {isColumnVisible("revenueGenerated") && (
                            <th data-col="revenueGenerated" className={`${HEAD_CELL} w-[11%]`} aria-sort={sort?.key === "shopify_revenue_generated" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
                              <SortHeader pill tone="money" align="center" label="Revenue" active={sort?.key === "shopify_revenue_generated"} dir={sort?.dir} onClick={() => toggleSort("shopify_revenue_generated")} />
                            </th>
                          )}
                          {isColumnVisible("registerDate") && (
                            <th data-col="registerDate" className={`${HEAD_CELL} w-[11%]`} aria-sort={sort?.key === "registered_at" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
                              <SortHeader pill tone="time" align="center" label="Register Date" active={sort?.key === "registered_at"} dir={sort?.dir} onClick={() => toggleSort("registered_at")} />
                            </th>
                          )}
                          {isColumnVisible("lastReachOut") && (
                            <th data-col="lastReachOut" className={`${HEAD_CELL} w-[11%]`} aria-sort={sort?.key === "last_reach_out_at" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}>
                              <SortHeader pill tone="comms" align="center" label="Reach Out" active={sort?.key === "last_reach_out_at"} dir={sort?.dir} onClick={() => toggleSort("last_reach_out_at")} />
                            </th>
                          )}
                          {visibleCustomColumns.map(column => {
                            const isDeleting = deletingColumnId === column.id;
                            return (
                              <DeletableColumnHeader
                                key={column.id}
                                column={column}
                                label={column.name}
                                canDelete={auth.canEdit("w_list")}
                                isDeleting={isDeleting}
                                deleteDisabled={deletingColumnId !== null}
                                onDelete={deleteColumn}
                                className={`group ${HEAD_CELL} min-w-[150px]`}
                              >
                                <span className={`${headPill("neutral")} mx-auto`} title="Not sortable">
                                  <span className="line-clamp-2">{column.name}</span>
                                </span>
                              </DeletableColumnHeader>
                            );
                          })}
                          {auth.canEdit("w_list") && (
                            <AddColumnHeader
                              canEdit={auth.canEdit("w_list")}
                              onAdd={addColumn}
                              onError={setColumnError}
                              onStart={() => setColumnError("")}
                              /* No width here. `AddColumnHeader` sets `w-0 !p-0` itself
                                 when collapsed; passing `w-[52px]` alongside it put two
                                 width utilities of equal specificity on one element, and
                                 which one won came down to stylesheet order rather than
                                 intent — so the column kept its 52px and the button
                                 stayed on screen. */
                              thClassName={HEAD_CELL}
                            />
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-dark-border/50">
                        {pagedCustomers.map((c, i) => {
                          const rowKey = c._merged ? `merged-${c.customer_name}-${i}` : (c.id ?? `${c.store}-${c.customer_name}-${i}`);
                          const isExpanded = expandedCustomerId === rowKey;
                          const customerStores = Array.from(new Set<string>(
                            (c._merged && Array.isArray(c.stores) ? c.stores : [c.store])
                              .map((store: unknown) => String(store || "").trim())
                              .filter(Boolean),
                          ));
                          return (
                            <Fragment key={rowKey}>
                              <tr key={rowKey} className="group/row h-[52px] transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-dark-bg3/30">
                                {isColumnVisible("store") && (
                                  <td data-col="store" className="px-2 py-2 text-center align-middle whitespace-nowrap">
                                    {/* The +N badge hangs off the chip's right edge (absolute), so
                            the chip itself sits dead-centre on every row, badge or not. */}
                                    <div
                                      className="group/stores relative inline-flex cursor-pointer items-center justify-center"
                                      tabIndex={customerStores.length > 1 ? 0 : undefined}
                                      aria-label={customerStores.join(", ")}
                                    >
                                      <span className={STORE_CHIP} title={customerStores[0]}><span className="relative z-10">{customerStores[0] || "-"}</span></span>
                                      {customerStores.length > 1 && (
                                        <>
                                          <span className={`absolute left-full top-1/2 ml-1.5 -translate-y-1/2 ${MORE_BADGE} group-hover/stores:border-indigo-300 group-hover/stores:text-indigo-600 dark:group-hover/stores:border-indigo-400/60 dark:group-hover/stores:text-indigo-300`} aria-hidden>
                                            +{customerStores.length - 1}
                                          </span>
                                          <div
                                            role="tooltip"
                                            className="pointer-events-none invisible absolute left-0 top-full z-[70] mt-2 flex min-w-max items-center gap-1 rounded-lg border border-dark-border bg-dark-bg2 p-2 opacity-0 shadow-xl transition-opacity group-hover/stores:visible group-hover/stores:opacity-100 group-focus-within/stores:visible group-focus-within/stores:opacity-100"
                                          >
                                            {customerStores.map(store => (
                                              <span key={store} className={STORE_CHIP}><span className="relative z-10">{store}</span></span>
                                            ))}
                                          </div>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                )}
                                {isColumnVisible("customer") && (
                                  <td data-col="customer" className="px-2 py-2 align-middle text-center">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (isExpanded) {
                                          setExpandedCustomerId(null);
                                        } else {
                                          openCustomerModal(rowKey, "overview");
                                        }
                                      }}
                                      className="group mx-auto flex items-center justify-center gap-1.5 text-center hover:text-indigo-300 transition-colors min-w-0"
                                      title="Show customer details"
                                    >
                                      <span className="max-w-[170px] truncate text-[12px] font-semibold text-slate-800 transition-colors group-hover:text-indigo-600 dark:text-dark-text dark:group-hover:text-indigo-300" title={c.customer_name}>{c.customer_name}</span>
                                    </button>
                                  </td>
                                )}
                                {isColumnVisible("communicationPreference") && (
                                  <td data-col="communicationPreference" className="px-2 py-2 align-middle text-center">
                                    {(() => {
                                      const preferences = Array.from(new Set<string>([
                                        ...communicationPreferenceList(c.communication_preference),
                                        ...(c.reach_out_channels || []),
                                      ]));
                                      const primary: string | undefined = preferences[0];
                                      const extra: string[] = preferences.slice(1);
                                      return (
                                        <div className="group relative inline-flex items-center justify-center">
                                          {primary ? (
                                            <span
                                              className="inline-flex max-w-[120px] items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold tracking-wide text-indigo-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:border-indigo-400/40 dark:bg-indigo-500/15 dark:text-indigo-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                                              title={preferences.join(", ")}
                                            >
                                              <span className="truncate">{primary}</span>
                                            </span>
                                          ) : (
                                            <span className="inline-flex items-center rounded-md border border-dark-border bg-dark-bg2 px-2 py-1 text-[10px] font-semibold text-dark-text3">
                                              Select
                                            </span>
                                          )}
                                          {extra.length > 0 && (
                                            <OverflowPills label="More communication preferences"
                                              className={`ml-1.5 ${MORE_BADGE} hover:border-indigo-300 hover:text-indigo-600 dark:hover:border-indigo-400/60 dark:hover:text-indigo-300`}
                                              items={extra.map(label => <span key={label} className="inline-flex items-center rounded-full border border-indigo-400/25 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-200">{label}</span>)}
                                            />
                                          )}
                                        </div>
                                      );
                                    })()}
                                  </td>
                                )}
                                {isColumnVisible("spend") && (
                                  <td data-col="spend" className="px-2 py-2 text-center align-middle">
                                    <span
                                      className="text-[12px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400"
                                      title={`365-day spend: ${fmt$(c.total_spend_365d)}`}
                                    >
                                      {fmt$(c.total_spend_365d)}
                                    </span>
                                  </td>
                                )}
                                {isColumnVisible("frequency") && (
                                  <td data-col="frequency" className="px-2 py-2 text-center text-dark-text3 align-middle">
                                    <span className="font-semibold tabular-nums text-dark-text2">{c.frequency ?? "-"}</span>
                                    {c.frequency != null && <span className="text-[9px] ml-0.5">x</span>}
                                  </td>
                                )}
                                {isColumnVisible("lastOrder") && (
                                  <td data-col="lastOrder" className="px-2 py-2 text-dark-text3 whitespace-nowrap align-middle text-[10px] text-center">
                                    {c.last_order_date ? formatDateShort(c.last_order_date, { month: "short", day: "numeric", year: "2-digit" }) : "-"}
                                  </td>
                                )}
                                {isColumnVisible("revenueGenerated") && (
                                  <td data-col="revenueGenerated" className="px-2 py-2 text-center font-bold align-middle">
                                    {c.shopify_revenue_generated != null
                                      ? <span className="text-[12px] tabular-nums text-slate-900 dark:text-dark-text">{fmt$(Number(c.shopify_revenue_generated))}</span>
                                      : <span className="text-dark-text3 mx-1">-</span>}
                                  </td>
                                )}
                                {isColumnVisible("registerDate") && (
                                  <td data-col="registerDate" className="px-2 py-2 text-dark-text3 whitespace-nowrap align-middle text-[10px] text-center">
                                    {c.registered_at ? formatDateShort(c.registered_at, { month: "short", day: "numeric", year: "2-digit" }) : "-"}
                                  </td>
                                )}
                                {isColumnVisible("lastReachOut") && (
                                  <td data-col="lastReachOut" className="px-2 py-2 whitespace-nowrap align-middle text-[10px] text-center">
                                    {(() => {
                                      const days = daysSinceReachOut(c.last_reach_out_at);
                                      const unverified = Number(c.reach_out_unverified_count) || 0;
                                      const openLog = () => { setOpenReachDates(null); openCustomerModal(rowKey, "work_order"); };
                                      const review = unverified > 0 ? (
                                        <button type="button" onClick={event => { event.stopPropagation(); openLog(); }}
                                          className="cursor-pointer rounded text-[10px] font-semibold text-amber-700 underline decoration-dotted underline-offset-4 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-200"
                                          title="Unassigned historical records are kept separately for administrator review">
                                          Review history ({unverified})
                                        </button>
                                      ) : null;
                                      /* "Never" is a fact worth stating, not a dash. A dash
                                         reads as missing data; this is a known absence, and
                                         it is the row a reader is most likely to want. */
                                      if (days === null) {
                                        if (review) return review;
                                        return <span className="font-semibold text-dark-text2" title="Nobody has logged a reach out for this customer">Never</span>;
                                      }
                                      const allDays = reachOutDays(c.reach_out_days);
                                      const isOpen = openReachDates === rowKey;
                                      /* Every date here opens the SAME place — the customer's
                                         Reach Outs tab, where the full log lives. The dates
                                         are what the reader recognises the row by; the tab is
                                         where they can act on it. */
                                      return (
                                        <span className="relative inline-flex flex-wrap items-center justify-center gap-1">
                                          <button
                                            type="button"
                                            onClick={event => { event.stopPropagation(); openLog(); }}
                                            title={`Open the reach out log · ${c.reach_out_count} logged`}
                                            /* Weighted like the popup's own sheets
                                               (Styles Bought, Order Details): a value in a
                                               row reads as `font-semibold text-dark-text`,
                                               and this column was the one place a value was
                                               drawn in the muted tone reserved for labels
                                               and empties. The age in brackets stays muted
                                               — that IS secondary to the date. */
                                            className="cursor-pointer rounded font-semibold tabular-nums text-dark-text underline decoration-dotted underline-offset-4 transition-colors duration-150 hover:text-indigo-500 dark:hover:text-indigo-300"
                                          >
                                            {/* Today and yesterday are named, not dated: the
                                    word is what the reader means, and the date
                                    beside it was saying the same thing twice.
                                    Anything older keeps its date, which is what
                                    that row is recognised by, with the age
                                    beside it. */}
                                            {relativeDayLabel(days) ?? (
                                              <>
                                                {/* The VIEWER's day, not the stamp's first
                                        ten characters — the same conversion the
                                        dates in the dropdown below go through,
                                        so the two cannot name different days
                                        for the same reach out. */}
                                                {formatDateShort(viewerDay(c.last_reach_out_at), { month: "short", day: "numeric", year: "2-digit" })}
                                                <span className="ml-1 text-dark-text3">{`(${days}d)`}</span>
                                              </>
                                            )}
                                          </button>

                                          {review}
                                          {/* The chevron appears only when there is a SECOND
                                  date to show. On a customer contacted once it
                                  would open a menu repeating the date already on
                                  screen, which is a control that costs a click
                                  and answers nothing. */}
                                          {allDays.length > 1 && (
                                            <button
                                              type="button"
                                              aria-expanded={isOpen}
                                              aria-label={`Show all ${allDays.length} reach out dates`}
                                              onClick={event => { event.stopPropagation(); setOpenReachDates(isOpen ? null : rowKey); }}
                                              className="grid h-4 w-4 shrink-0 cursor-pointer place-items-center rounded text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                                            >
                                              <ChevronDown size={11} className={`transition-transform duration-150 ${isOpen ? "rotate-180" : ""}`} />
                                            </button>
                                          )}

                                          {isOpen && (
                                            <>
                                              {/* A click anywhere else closes it. Rendered
                                      behind the menu, over everything else. */}
                                              <span
                                                className="fixed inset-0 z-40"
                                                onClick={event => { event.stopPropagation(); setOpenReachDates(null); }}
                                              />
                                              <span
                                                role="menu"
                                                onClick={event => event.stopPropagation()}
                                                className="absolute right-0 top-full z-50 mt-1 max-h-56 min-w-[132px] overflow-auto rounded-md border border-dark-border bg-dark-bg2 p-1 text-left shadow-lg"
                                              >
                                                <span className="block px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                                                  {allDays.length} dates · {c.reach_out_count} logged
                                                </span>
                                                {allDays.map(day => (
                                                  <button
                                                    key={day}
                                                    type="button"
                                                    role="menuitem"
                                                    onClick={openLog}
                                                    className="block w-full cursor-pointer rounded px-2 py-1 text-left text-[11px] font-semibold tabular-nums text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                                                  >
                                                    {relativeDayLabel(calendarDaysAgo(day)) ?? day}
                                                  </button>
                                                ))}
                                              </span>
                                            </>
                                          )}
                                        </span>
                                      );
                                    })()}
                                  </td>
                                )}
                                {visibleCustomColumns.map(column => {
                                  const value = String(c.custom_values?.[String(column.id)] || "");
                                  const customerId = Number(c.id);
                                  const cellKey = `${customerId}:${column.id}`;
                                  const isSaving = savingCustomCell === cellKey;
                                  return (
                                    <td key={`${rowKey}-custom-${column.id}`} className="px-2 py-2 align-top text-dark-text2">
                                      <div className="relative">
                                        <input
                                          key={`${cellKey}:${value}`}
                                          defaultValue={value}
                                          disabled={!auth.canEdit("w_list") || isSaving || !Number.isFinite(customerId)}
                                          onBlur={(event) => {
                                            const next = event.currentTarget.value;
                                            if (next !== value) saveCustomValue(customerId, column.id, next);
                                          }}
                                          onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                              event.preventDefault();
                                              event.currentTarget.blur();
                                            }
                                            if (event.key === "Escape") {
                                              event.preventDefault();
                                              event.currentTarget.value = value;
                                              event.currentTarget.blur();
                                            }
                                          }}
                                          className="min-h-8 w-44 rounded-md border border-transparent bg-transparent px-2 py-1 text-[10px] text-dark-text2 outline-none transition-colors placeholder:text-dark-text3/50 hover:border-dark-border/70 hover:bg-dark-bg3 focus:border-indigo-400 focus:bg-dark-bg3 disabled:cursor-default disabled:opacity-100"
                                          placeholder="-"
                                          title={value}
                                        />
                                        {isSaving && <span role="status" className="absolute right-2 top-2 text-dark-accent text-[9px]">Saving…</span>}
                                      </div>
                                    </td>
                                  );
                                })}
                                {/* Zero width, matching the header. This empty cell carried
                        `w-12 px-3` — 48px plus padding on EVERY row — which is
                        what actually held the add-column column open and pushed
                        Register Date against the edge. */}
                                {auth.canEdit("w_list") && <td className="w-0 p-0" />}

                              </tr>
                              {/* Customer Detail Popup Modal */}
                              {isExpanded && (
                                <>
                                  <tr><td colSpan={visibleTableColumnCount} className="p-0 h-0" /></tr>
                                  {/* Portal-style overlay rendered via a hidden row anchor */}
                                  <tr className="hidden h-10"><td>
                                    {(() => {
                                      // Render modal as a fixed overlay (popup instead of inline dropdown)
                                      return null;
                                    })()}
                                  </td></tr>
                                </>
                              )}
                            </Fragment>
                          );
                        })}

                        {/* Grows the window as it nears the viewport. A table row, so it
                    cannot break the <tbody> content model the way a bare div would. */}
                        {<TableLoadingBoundary loading={Boolean(hasMoreOverview)} colSpan={99} rowRef={overviewSentinelRef} skeleton={<PageSkeleton name="More customers" variant="detail" className="!min-h-0 !h-auto"><div className="flex w-full items-center gap-4 py-3"><SkBlock width="18%" height={10} /><SkBlock width="32%" height={10} /><SkBlock width="24%" height={10} /><SkBlock width="18%" height={22} /></div></PageSkeleton>} />}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                  <div className="wlist-overview-pagination shrink-0">
                    <ProductTablePagination
                      page={page}
                      totalPages={totalPages}
                      pageSize={pageSize}
                      totalCount={totalCustomers}
                      noun="customers"
                      pageSizeOptions={[50, 100, 250, 500, 1000]}
                      onPageChange={setPage}
                      onPageSizeChange={size => { setPageSize(size); setPage(1); }}
                    />
                  </div>
                </section>
              )}
            </PageLoadingBoundary>
            {/* ---------------------------------------------------------------
          Unified Customer Modal - Overview - Work - Analytics - Link - Notes
      --------------------------------------------------------------- */}
            {addTabOpen && expandedCustomer && (
              <AddComponentModal
                data={{ items: [], stages: [], connectionKey: "" }}
                onAdd={def => {
                  /* The id doubles as the tab key, so it must be unique per tab — the
                     same tool can reasonably be added twice with different settings. */
                  const id = modalToolTabs.addTab(def.id, def.label);
                  setModalTab(id as typeof modalTab);
                  setAddTabOpen(false);
                }}
                onClose={() => setAddTabOpen(false)}
              />
            )}
            {expandedCustomer && (() => {
              const c = expandedCustomer;
              const customerKey = (c.customer_name || "").trim();
              const modalTabs: { key: typeof modalTab; label: string; icon: React.ReactNode; accent: string }[] = [
                { key: "overview", label: "Overview", icon: <ProductTabIcon label="Overview" />, accent: "indigo" },
                /* Customer Info holds the Link section too, and Analytics holds
                   Order Details — the two old tabs were folded into their natural
                   homes on 11 Sep. */
                { key: "customer_info", label: "Customer Info", icon: <IdCard size={12} />, accent: "sky" },
                /* Key stays `work_order`: it is persisted in saved tab layouts, in
                   per-tab access rules and in the tool-gap slot ids, so renaming it
                   would silently discard people's saved layouts. Only the face of
                   the tab changed. */
                { key: "work_order", label: "Work", icon: <Send size={12} />, accent: "amber" },
                { key: "spend", label: "Analytics", icon: <TrendingUp size={12} />, accent: "emerald" },
                { key: "notes", label: "Notes", icon: <StickyNote size={12} />, accent: "cyan" },
              ];
              const isRecordSection = modalTab === "steps" || modalTab === "files" || modalTab === "tags";
              const recordSections = modalTab === "overview" ? recordOverview.flatMap(({ id }) => id === "overview" ? [] : [id])
                : isRecordSection ? [modalTab] : [];
              const customerIds = customerRowIds(c);
              const recordCustomerId = customerIds.length ? Math.min(...customerIds) : undefined;
              const overviewCards = pushed.overview2.filter(item => Object.hasOwn(WLIST_FIELD_BY_ID, item.fieldId));
              const showOverviewLinks = surfaceHas(overviewCards, "profile.details") &&
                !overviewCards.some(item => item.fieldId.startsWith("links.") || item.fieldId === "profile.main");
              const customerTopOrdersList = topOrders(c);
              const extractStyleFromSkuOrTitle = extractCustomerStyleFromSkuOrTitle;

              const analyticsStartDate = new Date();
              analyticsStartDate.setHours(0, 0, 0, 0);
              const analyticsWindowDays = GRAPH_PERIOD_DAYS[graphPeriod];
              if (analyticsWindowDays) {
                analyticsStartDate.setDate(analyticsStartDate.getDate() - (analyticsWindowDays - 1));
              } else if (isMonthlyGraphPeriod(graphPeriod)) {
                analyticsStartDate.setMonth(analyticsStartDate.getMonth() - 11, 1);
              } else {
                analyticsStartDate.setFullYear(analyticsStartDate.getFullYear() - 4, 0, 1);
              }
              const analyticsEndDate = new Date();
              analyticsEndDate.setHours(23, 59, 59, 999);
              return (
                <>
                  {/* Draft details have their own body portal below the image lightbox. */}
                  <DraftOrderModal
                    open={Boolean(draftModal)}
                    store={draftModal?.store || ""}
                    draftRef={draftModal?.ref || ""}
                    orderName={draftModal?.orderName || ""}
                    state={draftModal ? draftPayloads[draftKeyOf(draftModal.store, draftModal.ref, draftModal.orderName)] : undefined}
                    onClose={() => setDraftModal(null)}
                    onRetry={() => draftModal && loadDraft(draftModal.store, draftModal.ref, draftModal.orderName, true)}
                    thumbUrl={thumbUrl}
                    imagePreviewOpen={Boolean(lightbox)}
                    onZoom={(src, title) => setLightbox({ src, title })}
                  />

                  {/* The dialog lives *between* the two rails rather than on top of
                them. `--tdo-sidebar-w` is published by Layout (60px collapsed,
                210px open) and `--tdo-right-panel-w` by PanelHost (48px
                collapsed, its width when open), so the department rail and the
                Tools panel both stay visible and clickable while a customer is
                open — you can switch page or grab a tool without closing the
                popup first. `inset-0` covered both and was why they vanished. */}
                  {/* Rendered into <body>, not into the page.
                A `position: fixed` box is only viewport-relative while NO
                ancestor establishes a containing block, and this page sits
                inside a scroller several wrappers deep — which is why the
                scrim began BELOW the sheet's tab strip and left it showing
                above an open customer. A portal removes the question: the
                dialog is a sibling of the app root and can never be clipped,
                offset or out-painted by whatever the page does. */}
                  {createPortal(<>
                    <div
                      className="tdo-dialog-scrim fixed inset-y-0 z-[190] bg-slate-900/60 backdrop-blur-lg backdrop-saturate-150 transition-[left,right] duration-200 ease-out dark:bg-slate-950/75"
                      style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
                      onClick={() => setExpandedCustomerId(null)}
                    />
                    <div
                      className="fixed inset-y-0 z-[191] flex items-center justify-center p-2 sm:p-3 transition-[left,right] duration-200 ease-out"
                      style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
                      onClick={() => setExpandedCustomerId(null)}
                    >
                      <div
                        ref={dialog.ref}
                        tabIndex={-1}
                        role="dialog"
                        aria-modal="true"
                        aria-label={c.customer_name}
                        /* A dialog, not a second full screen. It used to be
                           `h-[calc(100vh-1rem)]` — edge to edge, which is what put a
                           pale band above and below it and made the whole thing read
                           as a page rather than something layered over one. The size
                           now comes from `useResizableDialog`: a sane default, eight
                           drag handles, and whatever the user last chose. The
                           transition is dropped while a handle is held, or every
                           pointer move would be animated against itself. */
                        className={`tdo-dialog-panel relative flex gap-4 ${dialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`}
                        style={{ width: dialog.size.w, height: dialog.size.h, maxWidth: "100%", maxHeight: "100%" }}
                        onClick={e => e.stopPropagation()}
                      >
                        {/* Eight edges and corners. They sit above the body but only
                    1.5-3.5px wide, so they never steal a click from it. */}
                        {RESIZE_HANDLES.map(h => (
                          <div
                            key={h.dir}
                            onPointerDown={e => dialog.start(e, h.dir)}
                            className={`absolute z-30 ${h.className}`}
                            aria-hidden
                          />
                        ))}
                        {/* ONE scroller, not two. This shell used to be `overflow-y-auto` while
                    the tab body inside it is ALSO a scroller — that is the two
                    scrollbars stacked at the popup's right edge. Two tracks over the
                    same content is not merely ugly: the wheel drives whichever one the
                    pointer is over, so scrolling stalls the moment you cross between
                    them, and the sticky header could be scrolled out of the popup.
                    The shell is a fixed box; only its BODY scrolls — exactly what the
                    SOP popup (`overflow-hidden`) and the Designer's Option 1 modal do,
                    which is why both already feel smooth. */}
                        <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                          {/* Header */}
                          <div className="relative z-20 shrink-0">
                            <PopupHeader crumbs="Customers" navigation={<>
                              {(() => {
                                const keys = pagedCustomers.map((row, i) => row._merged ? `merged-${row.customer_name}-${i}` : (row.id ?? `${row.store}-${row.customer_name}-${i}`));
                                const idx = keys.indexOf(expandedCustomerId as any);
                                const go = (step: number) => { const key = keys[idx + step]; if (key != null) setExpandedCustomerId(key); };
                                const navBtn = "grid h-8 w-8 place-items-center text-dark-text2 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:pointer-events-none disabled:opacity-30";
                                return idx < 0 ? null : (
                                  <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg">
                                    <button type="button" title="Previous customer" aria-label="Previous customer" disabled={idx <= 0} onClick={() => go(-1)} className={navBtn}><ChevronLeft size={16} /></button>
                                    <span className="border-x border-dark-border px-2.5 text-[11px] font-semibold tabular-nums text-dark-text3">{idx + 1} / {keys.length}</span>
                                    <button type="button" title="Next customer" aria-label="Next customer" disabled={idx >= keys.length - 1} onClick={() => go(1)} className={navBtn}><ChevronRight size={16} /></button>
                                  </div>
                                );
                              })()}
                            </>}
                              kind={<span className="tm-pillbtn"><UserRound size={13} />Customer</span>}
                              title={<h2 className="tm-ttl" title={c.customer_name}>{c.customer_name}</h2>}
                              review={{ kind: "customer", label: "Customer" }}
                              status={<>
                                {c._merged && Array.isArray(c.stores) ? (
                                  c.stores.map((s: string) => (
                                    <span key={s} className="rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-300">{s}</span>
                                  ))
                                ) : (
                                  <span className="rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-300">{c.store}</span>
                                )}</>}
                              subtitle={c.primary_persona || "No persona set"}
                              actions={<>
                                {canManageCustomerAccess && (
                                  <div className="hidden w-fit max-w-[520px] shrink rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] lg:block">
                                    <div className="flex min-w-0 items-center justify-end gap-1.5">
                                      <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                                        <Users size={12} className="text-indigo-300" />
                                        <span className="hidden xl:inline">Overview Access</span><span className="xl:hidden">Access</span>
                                      </div>
                                      <div ref={customerAccessDropdownRef} className="relative w-[170px] shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => setCustomerAccessDropdownOpen(open => !open)}
                                          className="input-field flex h-7 w-full items-center justify-between gap-1.5 px-2 text-left text-[10px]"
                                        >
                                          <span className="truncate">
                                            {selectedCustomerAccessIds.length === 0
                                              ? "Select users"
                                              : selectedCustomerAccessIds.length === 1
                                                ? customerAccessUsers.find(u => Number(u.user_id) === selectedCustomerAccessIds[0])?.name || "1 user selected"
                                                : `${selectedCustomerAccessIds.length} users selected`}
                                          </span>
                                          <ChevronDown size={13} className={`shrink-0 text-dark-text3 transition-transform ${customerAccessDropdownOpen ? "rotate-180" : ""}`} />
                                        </button>
                                        {customerAccessDropdownOpen && (
                                          <div className="absolute left-0 top-full z-50 mt-1 w-80 rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/50">
                                            <div className="mb-1 flex items-center justify-between gap-2 border-b border-dark-border/70 pb-1.5 text-[10px]">
                                              <button
                                                type="button"
                                                onClick={() => setCustomerAccessSelectedUsers(Object.fromEntries(customerAccessUsers.map(u => [u.user_id, true])) as Record<number, boolean>)}
                                                className="font-semibold text-indigo-300 hover:text-indigo-200"
                                              >
                                                Select all
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => setCustomerAccessSelectedUsers({})}
                                                disabled={selectedCustomerAccessIds.length === 0}
                                                className="font-semibold text-red-300 hover:text-red-200 disabled:cursor-not-allowed disabled:text-dark-text3 disabled:opacity-50"
                                              >
                                                Clear
                                              </button>
                                            </div>
                                            <div className="custom-scrollbar max-h-56 space-y-1 overflow-y-auto pr-1">
                                              {<PageLoadingBoundary loading={Boolean(customerAccessLoading)} compact skeleton={<PageSkeleton name="users" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-2"><SkBlock width={18} height={18} /><SkBlock width="65%" height={10} /></div>)}</div></PageSkeleton>}>{(customerAccessLoading) ? null : (customerAccessUsers.length === 0 ? (
                                                <div className="px-2 py-3 text-center text-[11px] text-dark-text3">No customer access users</div>
                                              ) : customerAccessUsers.map(user => {
                                                const checked = Boolean(customerAccessSelectedUsers[user.user_id]);
                                                const rule = getCustomerAccessUserRule(user.user_id);
                                                return (
                                                  <button
                                                    key={user.user_id}
                                                    type="button"
                                                    onClick={() => setCustomerAccessSelectedUsers(prev => ({ ...prev, [user.user_id]: !prev[user.user_id] }))}
                                                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${checked ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}`}
                                                  >
                                                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border shadow-inner ${checked ? "border-indigo-300 bg-indigo-500 text-white shadow-indigo-900/40" : "border-slate-400/80 bg-slate-700/70 text-transparent"}`}>
                                                      {checked && <Check size={11} />}
                                                    </span>
                                                    <span className="min-w-0 flex-1">
                                                      <span className="block truncate font-semibold">{user.name}</span>
                                                      <span className="block truncate text-[10px] text-dark-text3">{user.email}</span>
                                                    </span>
                                                    <span className="flex shrink-0 items-center gap-1" onClick={e => e.stopPropagation()}>
                                                      <button type="button" disabled={customerAccessSaving} onClick={() => saveCustomerAccessUserRule(user.user_id, "can_view", !rule.can_view)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_view ? "border-indigo-500/50 bg-indigo-500/25 text-indigo-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} all tabs view`}><Eye size={12} /></button>
                                                      <button type="button" disabled={customerAccessSaving} onClick={() => saveCustomerAccessUserRule(user.user_id, "can_edit", !rule.can_edit)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_edit ? "border-emerald-500/50 bg-emerald-500/25 text-emerald-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} all tabs edit`}><Edit2 size={12} /></button>
                                                    </span>
                                                  </button>
                                                );
                                              }))}</PageLoadingBoundary>}
                                            </div>
                                          </div>
                                        )}
                                      </div>

                                      {(() => {
                                        const rule = getSelectedCustomerAccessRule();
                                        return (
                                          <>
                                            <button
                                              type="button"
                                              disabled={selectedCustomerAccessIds.length === 0}
                                              onClick={() => setSelectedCustomerAllTabsAccess("can_view", !rule.can_view)}
                                              className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_view ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                              title="Can open this customer"
                                            >
                                              <Eye size={12} />
                                            </button>
                                            <button
                                              type="button"
                                              disabled={selectedCustomerAccessIds.length === 0}
                                              onClick={() => setSelectedCustomerAllTabsAccess("can_edit", !rule.can_edit)}
                                              className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_edit ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                              title="Can edit this customer"
                                            >
                                              <Edit2 size={12} />
                                            </button>
                                          </>
                                        );
                                      })()}
                                      <button aria-busy={Boolean(customerAccessSaving)}
                                        type="button"
                                        disabled={selectedCustomerAccessIds.length === 0 || customerAccessSaving}
                                        onClick={saveSelectedCustomerAllTabsAccess}
                                        className="ml-0 flex h-7 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-1.5 text-[10px] font-bold text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                                      >
                                        {customerAccessSaved ? <Check size={12} className="text-emerald-300" /> : <Shield size={12} />}
                                        {customerAccessSaving ? "Saving" : customerAccessSaved ? "Saved" : "Save"}
                                      </button>
                                    </div>
                                    {customerAccessError && (
                                      /* A failure here used to be terminal: the message
                                         sat in the bar and the only way back was to close
                                         and reopen the customer. The roster is a plain
                                         GET, so offering to try it again costs nothing
                                         and is what a timeout actually needs. */
                                      <div className="mt-1 flex items-center gap-1.5">
                                        <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-rose-600 dark:text-rose-300" title={customerAccessError}>
                                          {customerAccessError}
                                        </span>
                                        <button disabled={Boolean(customerAccessLoading)} aria-busy={Boolean(customerAccessLoading)}
                                          type="button"
                                          onClick={() => loadCustomerAccessUsers(true)}
                                          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 px-1.5 text-[9px] font-bold text-dark-text2 transition-colors duration-150 hover:border-indigo-500/40 hover:text-dark-text"
                                        >
                                          <RefreshCw size={9} />
                                          {(customerAccessLoading) ? "Refreshing…" : "Retry"}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}
                                {/* Tool tab: a bare plus with the other header icons, exactly
                      as the SOP popup does it — it is a chrome action on the
                      popup, the same kind of thing as settings and close. */}
                                <button
                                  type="button"
                                  onClick={() => setAddTabOpen(true)}
                                  title="Add a tool as a new tab"
                                  aria-label="Add a tool as a new tab"
                                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                                >
                                  <Plus size={17} />
                                </button>

                                <button ref={recordTabsButton} type="button" data-panel-trigger className={`tm-btn ghost sm ${showRecordTabs ? "on" : ""}`}
                                  aria-expanded={showRecordTabs} onClick={() => setShowRecordTabs(open => !open)}><Layers size={14} />Tabs</button>
                                {showRecordTabs && <TabsPanel api={recordLayout} onClose={closeRecordTabs} />}

                                {/* One control, one place. On Overview it offers the whole
                      catalogue ("Add Components"); on any other tab it offers
                      just that tab's own pieces ("Push to Overview"). It used to
                      be two separate controls in two different places, so it
                      appeared to jump from the header to the strip when you
                      changed tab. */}
                                {!isRecordSection && <WListPushFilter
                                  overview1Items={pushed.overview1}
                                  overview2Items={pushed.overview2}
                                  onToggle={(surface, fieldId) => pushed.requestToggle(surface, fieldId)}
                                  {/* Off Overview, the menu offers only the current tab's own
                       components. `work_order` is the Reach Outs tab's internal
                       key, kept because saved layouts reference it. */
                                  ...(modalTab !== "overview"
                                    ? {
                                      tab: modalTab === "customer_info" ? "profile" as const
                                        : modalTab === "work_order" ? "reach" as const
                                          : modalTab === "spend" ? "analytics" as const : "notes" as const,
                                      label: "Push to Overview",
                                    }
                                    : {})}
                                />}

                                {/* Overview Access moves behind a gear. It is a settings
                      screen, not a toolbar: parked open across the header it
                      took a third of the width from the customer's own name,
                      which is the thing the popup is actually about. */}

                                {/* Hairline: everything left of it adds something to the
                      popup, everything right of it acts on the popup. */}
                                <span className="mx-0.5 h-5 w-px shrink-0 bg-dark-border" aria-hidden />

                                {/* Step through the customers on this page without closing.
                      Keys are built exactly as the table rows build them. */}


                                {/* For when a resize drag goes wrong. */}
                                <button
                                  type="button"
                                  onClick={dialog.reset}
                                  title="Reset popup size"
                                  aria-label="Reset popup size"
                                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                                >
                                  <RotateCcw size={16} />
                                </button>
                                <button
                                  type="button" aria-label="Close customer" onClick={() => setExpandedCustomerId(null)}
                                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40"
                                >
                                  <X size={17} />
                                </button>
                              </>}
                            />
                          </div>

                          {/* Tab strip — also a drop target: a tool dropped here becomes
                    a tab of its own, the same as the plus in the header. SOP had
                    this; the customer popup never did, which is why dropping a
                    tool beside the tabs appeared to do nothing at all. */}
                          <div
                            onDragOver={e => {
                              if (!isWidgetDrag(e)) return;
                              // Without preventDefault the browser refuses the drop.
                              e.preventDefault();
                              /* A "move"-only drag is incompatible with a "copy" effect and
                                 is silently rejected, so mirror the drag's own intent. */
                              e.dataTransfer.dropEffect = Array.from(e.dataTransfer.types)
                                .some(t => t.toLowerCase() === "fromslot") ? "move" : "copy";
                              if (!tabStripDrop) setTabStripDrop(true);
                            }}
                            onDragLeave={e => {
                              // Also fires when crossing onto a child; only clear on exit.
                              if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                              setTabStripDrop(false);
                            }}
                            onDrop={e => {
                              if (!isWidgetDrag(e)) return;
                              e.preventDefault();
                              setTabStripDrop(false);
                              const widgetId = e.dataTransfer.getData("widgetId");
                              const def = widgetId ? REGISTRY_BY_ID[widgetId] : null;
                              if (!def) return;
                              /* Dragged off a gap: MOVE it onto the strip. Without this the
                                 tool became a tab and stayed where it was — one drag, two
                                 copies. */
                              const fromSlot = e.dataTransfer.getData("fromSlot");
                              if (fromSlot) wlistTools.remove(fromSlot, widgetId);
                              const id = modalToolTabs.addTab(def.id, def.label);
                              setModalTab(id as typeof modalTab);
                            }}
                            className={`tm-e product-popup-tabs transition-colors duration-150 ${tabStripDrop
                                ? "border-dark-accent bg-dark-accent/10"
                                : "border-dark-border"
                              }`}
                          >
                            <div className="contents" role="tablist" aria-label="Customer sections">
                              {modalTabs.map(t => {
                                const isActive = modalTab === t.key;
                                return (
                                  <button
                                    key={t.key}
                                    type="button" data-popup-tab role="tab" aria-selected={isActive}
                                    /* Switching tab does NOTHING but switch tab. This
                                       used to also force the Work side panel open on
                                       `work_order`, so simply reading the Work tab threw
                                       a panel across half the popup that nobody asked
                                       for. The panel is opened by the WORK button in the
                                       header and by nothing else. */
                                    onClick={() => setModalTab(t.key)}
                                    /* Hovering a tab with a tool in hand opens it. The tab
                                       is not itself a drop target — it only reveals its
                                       own gaps, which are. */
                                    onDragOver={e => {
                                      if (!isWidgetDrag(e)) return;
                                      e.preventDefault();
                                      if (modalTab !== t.key) setModalTab(t.key);
                                    }}
                                  >
                                    {t.icon}
                                    {t.label}
                                  </button>
                                );
                              })}
                              {customModalTabs.map(ct => {
                                const isActive = modalTab === (ct.id as typeof modalTab);
                                return (
                                  <div
                                    key={ct.id}
                                    className="group/ct relative flex items-center"
                                  >
                                    <button
                                      type="button" data-popup-tab role="tab" aria-selected={isActive}
                                      onClick={() => setModalTab(ct.id as typeof modalTab)}
                                      onDragOver={e => {
                                        if (!isWidgetDrag(e)) return;
                                        e.preventDefault();
                                        if (modalTab !== (ct.id as typeof modalTab)) setModalTab(ct.id as typeof modalTab);
                                      }}

                                    >
                                      <LayoutGrid size={12} />
                                      {ct.label}
                                    </button>
                                    {/* Asks first, like every tool: cached keeps the tab's
                              contents, permanent erases them. Admin-only, as tool
                              removal is everywhere. */}
                                    {modalToolTabs.canRemove && (
                                      <button
                                        type="button"
                                        title={`Delete the ${ct.label} tab`}
                                        onClick={e => {
                                          e.stopPropagation();
                                          modalToolTabs.requestRemove(ct);
                                        }}
                                        className="mr-1.5 cursor-pointer rounded p-0.5 opacity-70 transition-all duration-150 hover:bg-black/20 hover:opacity-100"
                                      >
                                        <Trash2 size={11} />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>


                          </div>
                          {/* Content */}
                          <ToolDropArea className="isolate min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-5 py-4 space-y-4" onAdd={addWlistToolAt} onMoveSlot={moveWlistToolTo}>

                            {/* ── Two drop systems were running at once ────────────────
                      `AttachedWidgetSlot` brought its own drop target and its
                      own dashed "drop here" box, on top of the gaps and the
                      ToolDropArea that now handle this. That is why several
                      indicators appeared for one drag, and why every tab opened
                      with a band of empty space at the top: the slot reserved a
                      hit area whether or not anything was in it.

                      It is replaced by a normal gap bound to the SAME slot key,
                      so tools anyone has already attached to this tab still
                      appear — with the same chrome as every other placed tool —
                      and there is exactly one drop system left. */}
                            <SectionToolGap
                              slotKey={`wlist_${modalTab}`}
                              ids={wlistTools.attached[`wlist_${modalTab}`] ?? []}
                              data={wlistPanelData}
                              onRemove={(k, widgetId) => wlistTools.requestRemove(k, widgetId, "this tab")}
                              settings={wlistTools.settings}
                              onSettings={(settingsKey, patch) => wlistTools.patchSettings(settingsKey, patch)}
                            />

                            {/* - OVERVIEW TAB - */}
                            {modalTab === "overview" && (
                              <>
                                {/* Keep Overview on its saved movable-card layout. */}
                                {(
                                  <div className="mb-4" ref={el => { wlistBoardRef.current.overview2 = el; }}>
                                    {!overviewLayoutField && wlistLayoutBar("overview2", pushed.overview2.length)}
                                    <WListPushSurface
                                      surface="overview2"
                                      items={pushed.overview2}
                                      ctx={{
                                        ...fieldCtx,
                                        /* Both slots carry the REAL section. Handing these
                                           `null` is what made a pushed Work or Analytics
                                           card render its empty state — the component was
                                           there, it just had nothing to draw. */
                                        workOrdersSlot: renderCustomerWorkSection(c),
                                        analyticsSlot: surfaceHas(pushed.overview2, "analytics.main")
                                          ? renderCustomerAnalyticsSection(c)
                                          : null,
                                        analyticsChartSlot: surfaceHas(pushed.overview2, "analytics.chart")
                                          ? renderCustomerAnalyticsSection(c, "chart")
                                          : null,
                                        analyticsStylesSlot: surfaceHas(pushed.overview2, "analytics.styles")
                                          ? renderCustomerAnalyticsSection(c, "styles")
                                          : null,
                                        renderDetailsSlot: (actions, fieldId) => renderCustomerDetailsSection(c, actions, fieldId === overviewLayoutField ? wlistLayoutBar("overview2", pushed.overview2.length, true) : null),
                                        /* One tile per field, so a single-field card on
                                           Overview draws the real box rather than a
                                           read-only imitation of it. */
                                        detailFieldSlots: customerDetailFieldSlots(c),
                                        /* Whole tabs, so a pinned tab is the real tab. */
                                        reachHowToSlot: renderReachOutsSection(c, "channels"),
                                        reachOutsSlot: renderReachOutsSection(c),
                                        reachLogSlot: renderReachOutsSection(c, "log"),
                                        orderDetailsSlot: renderCustomerOrderDetailsSection(),
                                      }}
                                      onRemove={uid => pushed.requestRemove("overview2", uid)}
                                      onMove={(uid, x, y) => pushed.move("overview2", uid, x, y)}
                                      onResize={(uid, w, h, manual) => pushed.resize("overview2", uid, w, h, manual)}
                                      emptyLabel=""
                                      minHeight={overviewCards.length || !toolsForSlot("wlist_overview2").ids.length ? 0 : 320}
                                      detailsFooter={showOverviewLinks ? <LinkContactBody ctx={fieldCtx} includeExtra /> : undefined}
                                      attachedIds={toolsForSlot("wlist_overview2").ids}
                                      attachedSettings={toolsForSlot("wlist_overview2").settings}
                                      attachedPositions={toolsForSlot("wlist_overview2").positions}
                                      onAttachedRemove={id => wlistTools.requestRemove("wlist_overview2", id, "this Overview")}
                                      onAttachedSettingsChange={(id, patch) => wlistTools.patchSettings(`wlist_overview2_${id}`, patch)}
                                      onAttachedMove={(id, x, y) => wlistTools.movePosition(`wlist_overview2_${id}`, x, y)}
                                      onAttachedResize={(id, w, h, manual) => wlistTools.resizePosition(`wlist_overview2_${id}`, w, h, manual)}
                                      /* Attached AND placed where it was dropped — `attach` alone left
                                         the tool positionless, so it was auto-flowed to the bottom. */
                                      onAttachedDrop={(id, x, y) => {
                                        wlistTools.attach("wlist_overview2", id);
                                        if (x !== undefined && y !== undefined) wlistTools.movePosition(`wlist_overview2_${id}`, x, y);
                                      }}
                                    />
                                    {/* Nothing placed on Overview (e.g. Customer Details was removed): show the details instead of a blank board (tester BUG-184). */}
                                    {!overviewCards.length && !toolsForSlot("wlist_overview2").ids.length && renderCustomerDetailsSection(c)}
                                  </div>
                                )}
                                {wlistToolGap("overview_top", "overview")}

                              </>
                            )}
                            {/* The bottom boundary for Overview. Every other tab has a
                      top AND a bottom gap; without this one, a tool aimed at the
                      foot of Overview had only the top gap to route to and
                      landed above everything — the same bug the other four tabs
                      had. */}
                            {wlistToolGap("overview_bottom", "overview")}

                            {/* - CUSTOMER INFO TAB -
                      The Customer Details block, STATIC. It is welded to this
                      tab rather than being a movable card, because this tab is
                      the one guaranteed place the customer's own facts are
                      always found. `renderCustomerDetailsSection` is the single
                      implementation, so this and any pushed Overview card show
                      the same live section — same state, same handlers, same
                      inline editing — and cannot drift apart. */}
                            {wlistToolGap("customer_info_top", "customer_info")}
                            {modalTab === "customer_info" && (
                              /* `rounded-md`, not the `rounded-2xl` the neighbouring
                                 tabs still use: the company design system reserves the
                                 larger radii for marketing surfaces and asks operational
                                 dashboards to hold one radius. */
                              <div className="space-y-3">
                                <div className="rounded-md border border-dark-border bg-dark-bg2 p-4">
                                  {renderCustomerDetailsSection(c)}
                                </div>
                                <LinkContactBody ctx={fieldCtx} includeExtra />
                              </div>
                            )}

                            {wlistToolGap("customer_info_bottom", "customer_info")}

                            {/* - LINK SECTION (was its own tab) -
                      Second email/phone, socials, other address and details —
                      more facts about the customer, so they live under Customer
                      Info. The old tab's tool slots (`wlist_links`, the
                      `links_*` gaps) are rendered here under their original
                      keys, so tools already attached to it are not lost. */}
                            {modalTab === "customer_info" && (
                              <SectionToolGap
                                slotKey="wlist_links"
                                ids={wlistTools.attached.wlist_links ?? []}
                                data={wlistPanelData}
                                onRemove={(k, widgetId) => wlistTools.requestRemove(k, widgetId, "this tab")}
                                settings={wlistTools.settings}
                                onSettings={(settingsKey, patch) => wlistTools.patchSettings(settingsKey, patch)}
                              />
                            )}
                            {wlistToolGap("links_top", "customer_info")}
                            <CustomerRecordSections key={recordCustomerId ?? expandedCustomerId} customerId={recordCustomerId}
                              sections={recordSections} canEdit={canEditCustomerDetails} />
                            {wlistToolGap("links_bottom", "customer_info")}

                            {/* - CUSTOM TOOL TABS -
                      A tool given a tab of its own. `WidgetBoundary` wraps it so
                      one misbehaving widget cannot take the whole customer popup
                      down with it — the tab shows the failure and the rest of the
                      popup keeps working. */}
                            {customModalTabs.map(ct => {
                              if (modalTab !== (ct.id as typeof modalTab)) return null;
                              const def = REGISTRY_BY_ID[ct.widgetId];
                              if (!def) {
                                return (
                                  <p key={ct.id} className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-6 text-center text-[12px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                                    This tab's tool is no longer available. Remove the tab with the × beside its name.
                                  </p>
                                );
                              }
                              const Body = def.Body;
                              return (
                                <div key={ct.id} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg">
                                  <WidgetBoundary
                                    label={ct.label}
                                    onReset={() => modalToolTabs.requestRemove(ct)}
                                  >
                                    <Body
                                      data={{ items: [], stages: [], connectionKey: "" }}
                                      settings={modalToolTabs.settingsFor(ct, def.defaults)}
                                      onSettingsChange={patch => modalToolTabs.patchSettings(ct, patch)}
                                    />
                                  </WidgetBoundary>
                                </div>
                              );
                            })}

                            {/* - REACH OUTS TAB - */}
                            {wlistToolGap("work_top", "work_order")}
                            {modalTab === "work_order" && (
                              <div className="min-h-[520px]">
                                {renderReachOutsSection(c)}
                              </div>
                            )}
                            {wlistToolGap("work_bottom", "work_order")}


                            {/* - SPEND TAB - revenue chart + KPIs (same content as old popup) - */}
                            {wlistToolGap("analytics_top", "spend")}
                            {modalTab === "spend" && renderCustomerAnalyticsSection(c)}
                            {wlistToolGap("analytics_bottom", "spend")}

                            {/* - ORDER DETAILS SECTION (was its own tab) -
                      The order history sits under the spend it adds up to. The
                      old tab's tool slots are kept under their original keys so
                      attached tools carry over. */}
                            {modalTab === "spend" && (
                              <SectionToolGap
                                slotKey="wlist_order_details"
                                ids={wlistTools.attached.wlist_order_details ?? []}
                                data={wlistPanelData}
                                onRemove={(k, widgetId) => wlistTools.requestRemove(k, widgetId, "this tab")}
                                settings={wlistTools.settings}
                                onSettings={(settingsKey, patch) => wlistTools.patchSettings(settingsKey, patch)}
                              />
                            )}
                            {modalTab === "spend" && (orderDetailsState !== "idle" || Boolean(orderDetails?.orders.length)) && renderCustomerOrderDetailsSection()}
                            {wlistToolGap("order_details_bottom", "spend")}

                            {/* - NOTES TAB - Manager (private) + Agent (shared), auto-save - */}
                            {wlistToolGap("notes_top", "notes")}
                            {modalTab === "notes" && (
                              <div className="grid gap-4 grid-cols-2">
                                {/* Manager Notes - private per-user */}
                                <div className="group rounded-2xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.07] via-indigo-500/[0.02] to-transparent p-4 flex flex-col shadow-lg shadow-indigo-500/[0.04] hover:border-indigo-500/40 transition-colors">
                                  <div className="flex items-center justify-between mb-3 pb-3 border-b border-indigo-500/15">
                                    <div className="flex items-center gap-2">
                                      <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 border border-indigo-500/25 shadow-sm shadow-indigo-500/20">
                                        <StickyNote size={13} className="text-indigo-300" />
                                      </div>
                                      <div>
                                        <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-300 leading-none">Manager Notes</div>
                                        <div className="text-[9px] text-indigo-400/60 mt-0.5">Private</div>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[9px] text-dark-text3">
                                      {savingPrivateNote
                                        ? <span className="inline-flex items-center gap-1 text-indigo-300"> Saving</span>
                                        : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-indigo-400/50" /> Only you</span>}
                                    </div>
                                  </div>
                                  <DatedNoteEditor
                                    tone="indigo"
                                    minHeight={260}
                                    value={privateNoteDraft}
                                    disabled={!canEditNotes}
                                    onChange={next => {
                                      if (!canEditNotes) return;
                                      setPrivateNoteDraft(next);
                                      schedulePrivateNoteSave(customerKey, next);
                                    }}
                                    placeholder="Private note for today - only you can see this..."
                                  />
                                </div>

                                {/* Agent Notes - shared */}
                                <div className="group rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-cyan-500/[0.07] via-cyan-500/[0.02] to-transparent p-4 flex flex-col shadow-lg shadow-cyan-500/[0.04] hover:border-cyan-500/40 transition-colors">
                                  <div className="flex items-center justify-between mb-3 pb-3 border-b border-cyan-500/15">
                                    <div className="flex items-center gap-2">
                                      <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 border border-cyan-500/25 shadow-sm shadow-cyan-500/20">
                                        <Users size={13} className="text-cyan-300" />
                                      </div>
                                      <div>
                                        <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 leading-none">Agent Notes</div>
                                        <div className="text-[9px] text-cyan-400/60 mt-0.5">Shared</div>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[9px] text-dark-text3">
                                      {savingAgentNote
                                        ? <span className="inline-flex items-center gap-1 text-cyan-300"> Saving</span>
                                        : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-cyan-400/50" /> Team-wide</span>}
                                    </div>
                                  </div>
                                  <DatedNoteEditor
                                    tone="cyan"
                                    minHeight={260}
                                    value={agentNoteDraft}
                                    disabled={!canEditNotes}
                                    onChange={next => {
                                      if (!canEditNotes) return;
                                      setAgentNoteDraft(next);
                                      scheduleAgentNoteSave(c.customer_name, next);
                                    }}
                                    placeholder={canEditNotes ? "Shared note for today - everyone on the team can see this..." : "Read-only"}
                                  />
                                </div>
                              </div>
                            )}
                            {wlistToolGap("notes_bottom", "notes")}
                          </ToolDropArea>
                        </div>
                      </div>
                    </div>
                  </>, document.body)}
                </>
              );
            })()}
          </>
        )}
        {selectedLeadWorkOrderId != null && (
          <WorkOrderDetail
            workOrderId={selectedLeadWorkOrderId}
            isAdmin={auth.canEdit("work_orders")}
            onClose={() => setSelectedLeadWorkOrderId(null)}
            onUpdated={() => {
              if (selectedLead) loadLeadWorkOrders(selectedLead);
            }}
          />
        )}
        {selectedCustomerWorkOrderId != null && (
          <WorkOrderDetail
            workOrderId={selectedCustomerWorkOrderId}
            isAdmin={auth.canEdit("work_orders")}
            onClose={() => setSelectedCustomerWorkOrderId(null)}
            onUpdated={() => {
              if (expandedCustomer?.customer_name) loadCustomerWorkOrders(expandedCustomer.customer_name);
            }}
          />
        )}
        {/* Premium Toast Notification */}
        {toast && (
          <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[9999] max-w-sm w-full animate-in slide-in-from-top duration-300">
            <div className="rounded-xl border border-indigo-500/20 bg-dark-bg2/90 backdrop-blur-xl p-4 shadow-2xl shadow-black/40 ring-1 ring-white/10">
              <div className="flex items-start gap-3">
                {toast.type === "success" && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                    <Check className="h-5 w-5" />
                  </div>
                )}
                {toast.type === "error" && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-500/10 text-red-400">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                )}
                {toast.type === "warning" && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                )}
                {toast.type === "info" && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-400">
                    <Info className="h-5 w-5" />
                  </div>
                )}
                <div className="flex-1 space-y-1">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-dark-text1">
                    {toast.title || (toast.type === "success" ? "Success" : toast.type === "error" ? "Error" : "Notification")}
                  </h4>
                  <div className="text-[11px] leading-relaxed text-dark-text2 whitespace-pre-line">
                    {toast.message}
                  </div>
                </div>
                <button
                  onClick={() => setToast(null)}
                  className="rounded-lg p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text1 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}
        {/* The Tools panel belongs on Overview and Whiteboard only — the two
          surfaces a tool can actually be dropped onto. It publishes
          `--tdo-right-panel-w`, which is what lets the customer popup above
          stop short of it instead of burying it. */}
        {showToolPanel && (
          // The page padding reserves the fixed rail; its spacer must not add a gap.
          <div className="absolute h-0 w-0 overflow-visible">
            <ErrorBoundary>
              <PanelHost
                boardData={wlistPanelData}
                layout={panelLayout}
                setLayout={setPanelLayout}
                saving={panelSaving}
                draggedLibId={draggedLibId}
                onLibDropped={() => setDraggedLibId(null)}
                onAddWidget={addPanelWidget}
                onToggleSearch={() => window.dispatchEvent(new CustomEvent("toggleGlobalSearch"))}
              />
            </ErrorBoundary>
          </div>
        )}
      </div>
    </TableControlsWorkspace>
  );
}
