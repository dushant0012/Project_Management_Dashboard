import { PanelTitle } from "../components/products/PanelTitle";
import {
  FilterToolbar, AdjustableColumnsProvider, useAdjustableColumnCells, RefreshButton,
  FiltersColumnsDropdown, PinnedColumnsDropdown, type ColumnOverrides,
  PRODUCT_TABLE_HEADER_PILL, ProductTablePagination
} from "../components/custom-pages/Filters";

import { Modal } from "../components/panel/Modal";
import { Children, cloneElement, isValidElement, type ReactElement } from "react";
import { EmojiLibraryPicker } from "../components/custom-pages/EmojiLibraryPicker";
import { DraggableColorPicker } from "../components/custom-pages/DraggableColorPicker";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { STICKY_EDGE, STICKY_SEAM } from "./products/constants";
import ColorableTable from "../components/table/ColorableTable";

import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { marketingToolbarDates, useMarketingDateRange } from "../components/marketingFilters";
import { OrdersToolbar as MarketingToolbar, OrdersPageTitle as MarketingPageTitle } from "../components/orders/OrdersToolbar";
import React, { useState, useEffect, useMemo, useCallback, useRef, lazy } from "react";
import type { useAuth } from "../hooks/useAuth";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import {
  Calendar,
  RefreshCw,
  Mail,
  Users,
  Search,
  MessageSquare,
  Clock,
  ExternalLink,
  FileText,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Settings,
  X,
  Gauge,
  Activity,
  Building2,
  Send,
  DollarSign,
  Smartphone,
  UserPlus,
  ImagePlus,
  ImageOff,
  Trash2,
  Eye,
  Upload,
  Images,
  BarChart3,
} from "lucide-react";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { LazyPane } from "../lib/lazyPane";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { ConfirmDialog } from "../components/customer-master/ConfirmDialog";
import {
  FilterPill,
  Lightbox,
  StatusChip,
  TabBar,
  Tag,
  TypeChip,
  type PillOption,
} from "../components/klaviyo/ui";
import { type HeaderTone } from "../components/ColumnPill";
import { ToggleSwitch } from "../components/ui/ToggleSwitch";
import { EMAIL_SOURCES, emailSourceOfRow } from "../components/klaviyo/emailAuditModel";
import MessageDetailModal, { messageDetailKey, type DetailRow } from "../components/klaviyo/MessageDetailModal";
import KlaviyoHealth from "../components/klaviyo/KlaviyoHealth";
import { ChoiceMenu } from "../components/task_management/ui";
import { AddColumnHeader, DeletableColumnHeader } from "../components/InlineSheetColumnControls";
import { getCampaignImage } from "../lib/campaignImages";
import {
  useGetKlaviyoTotalsQuery,
  useLazyGetKlaviyoTotalsQuery,
  useGetKlaviyoMessagesQuery,
  useGetKlaviyoCustomerIntelligenceQuery,
  useGetKlaviyoAccountUsageQuery,
  useRefreshKlaviyoAccountUsageMutation,
  useSyncKlaviyoMutation,
} from "../store/klaviyoApi";
import type {
  KlaviyoDailyTotal,
  KlaviyoMessagePerformance,
  KlaviyoAccountUsage,
} from "../types";
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Cell,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Area,
} from "recharts";


const MESSAGE_LOG_CSV_COLUMNS = ["Source", "Message", "Type", "Status", "Sent", "Delivered", "Open %", "Click %", "Unsub %", "Revenue", "Bounced", "Spam", "Skipped"].map(label => ({ key: label, label }));
const messageLogCsvRows = (rows: DetailRow[]): unknown[][] => rows.flatMap(row => {
  const source = emailSourceOfRow(row);
  if (!source) return [];
  return [[
    EMAIL_SOURCES.find(s => s.key === source)?.label ?? source, row.message_name || row.title, row.message_type ?? "", row.status ?? "",
    row.campaign_send_date || row.scheduled_date || row.last_date || "", row.delivered, row.open_rate_pct ?? "", row.click_rate_pct ?? "",
    row.unsubscribe_rate_pct ?? "", row.revenue_generated, row.bounced ?? "", row.spam_complaints ?? "", row.skipped_sends ?? "",
  ]];
});
const EmailAuditPanel = lazy(() => import("../components/klaviyo/EmailAuditPanel"));

interface Props {
  auth: ReturnType<typeof useAuth>;
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function fmtNumber(n: number): string {
  if (!n || n <= 0) return "—";
  return n.toLocaleString("en-US");
}

/* ── Header colour, by what a column MEANS ───────────────────────────────
   Not one tone per column picked by eye — one tone per KIND of column, so
   the header row groups itself: who the email is, when it went, how many it
   reached, how people engaged, what it earned, and what went wrong. Scanning
   for "the money columns" becomes a colour, not a read. Both tables share
   the map, which is why a WDO sheet's REVENUE header is the same green as
   the Klaviyo table's. */
function headerTone(key: string): HeaderTone {
  if (/^(type|channel|message_type)$/.test(key)) return "violet";
  if (key === "status") return "teal";
  if (/date|^day$/.test(key)) return "sky";
  if (/^(delivered|delivery_rate)$/.test(key)) return "indigo";
  if (/open|click|conversion/.test(key)) return "cyan";
  if (/revenue|orders|aov|spend/.test(key)) return "emerald";
  if (/bounce|spam|skip|unsub/.test(key)) return "rose";
  return "slate"; // names, subjects, styles — identity columns stay neutral
}

/* The column menu keys off `ALL_COLUMNS` keys ("open_rate", "unsubscribe_rate"),
   the header pills off SORT keys ("open_rate_pct", "unsubscribe_rate_pct").
   Same meanings, two vocabularies — so both go through `headerTone`, and a
   column wears one colour in the menu and in the header. */
function columnTone(key: string): HeaderTone {
  return headerTone(key === "message" || key === "attribute" ? "name" : key);
}

/* ── Filter vocabularies ──────────────────────────────────────────────────
   One place per filter, so the pill, its popover dot and anything that later
   reads the same value cannot drift. "All" carries the neutral `slate` tone
   on purpose: an unset filter should look unset, and only a NARROWED filter
   lights its pill up. The two Klaviyo accounts feed the `klaviyo` source;
   `tdo`/`wdo`/`kos`/`im` are the three Shopify stores' own sheets. */
const SOURCE_OPTIONS: PillOption[] = [
  { value: "all",     label: "All sources", tone: "slate" },
  { value: "klaviyo", label: "Klaviyo", tone: "indigo" },
  { value: "tdo",     label: "TDO",     tone: "emerald" },
  { value: "wdo",     label: "WDO",     tone: "cyan" },
  { value: "kos",     label: "KOS",     tone: "amber" },
  { value: "im",      label: "IM",      tone: "violet" },
];

/* Campaign = one send to many people. Flow = Klaviyo's automation (Shopify
   calls the same thing an automation) — the abandoned-cart series and so on.
   Tones match the chips used down in the table. */
const TYPE_OPTIONS: PillOption[] = [
  { value: "All",      label: "All types", tone: "slate" },
  { value: "Campaign", label: "Campaign",  tone: "violet" },
  { value: "Flow",     label: "Flow",      tone: "cyan" },
];

const STATUS_OPTIONS: PillOption[] = [
  { value: "All",    label: "All statuses", tone: "slate" },
  { value: "Active", label: "Active",       tone: "emerald" },
  { value: "Draft",  label: "Draft",        tone: "amber" },
];

const PRESETS: { label: string; days: number }[] = [
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
  { label: "60d", days: 60 },
  { label: "90d", days: 90 },
];
type MessageSortKey = "delivered" | "bounced" | "spam_complaints" | "skipped_sends" | "open_rate_pct" | "click_rate_pct" | "unsubscribe_rate_pct" | "revenue_generated" | "attribute_name" | "message_name" | "message_type" | "status" | "last_date";
type StoreSortKey = "email_campaign_name" | "revenue_generated" | "orders_driven" | "aov" | "top_purchased_styles" | "subject_line" | "channel" | "status" | "scheduled_date" | "sent_date_campaign" | "open_rate" | "click_rate" | "conversion_rate" | "spend" | "delivered" | "delivery_rate" | "bounced" | "skipped" | "spam" | "type" | "unsubscribe" | "day";
type SortDir = "asc" | "desc";
type KlaviyoSheetColumn = { name: string; col_index: number; letter?: string };
type KlaviyoStorePayload = {
  rows: any[];
  columns?: KlaviyoSheetColumn[];
  sheet_key?: string;
  headers?: string[];
  /* The endpoint reports a misconfigured or unreadable sheet as a 200 with
     this set — configuration, not an outage — so it never reaches a catch
     and has to be checked explicitly by every caller. */
  error?: string | null;
  last_updated?: string | null;
};

const KLAVIYO_STORE_SHEET_KEYS: Record<string, string> = {
  wdo: "klaviyo_message_log_wdo",
  kos: "klaviyo_message_log_kos",
  im: "klaviyo_message_log_im",
};

const KLAVIYO_MESSAGE_BASE_HEADERS = new Set([
  "store",
  "day",
  "name",
  "emailcampaignname",
  "emailcampaignname",
  "campaignname",
  "subject",
  "subjectline",
  "channel",
  "type",
  "status",
  "scheduleddate",
  "sentdate",
  "sentdatecampaign",
  "revenue",
  "revenuegenerated",
  "orders",
  "ordersdriven",
  "aov",
  "toppurchasedstyles",
  "topstyles",
  "spend",
  "delivered",
  "deliveryrate",
  "open",
  "opend",
  "openrate",
  "click",
  "clickrate",
  "conversionrate",
  "bounced",
  "skipped",
  "spam",
  "unsubscribe",
  "unsubscribed",
]);

function normSheetHeader(value: string) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function formatDisplayDate(dateStr: string | null | undefined): string {
  if (!dateStr || dateStr === "—") return "—";
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const monthIdx = parseInt(isoMatch[2], 10) - 1;
    const day = parseInt(isoMatch[3], 10);
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${MONTHS[monthIdx]} ${day}`;
    }
  }
  return dateStr;
}

// Converts any date string ("May 31", "Jun 4", "2026-05-31") to a
// zero-padded ISO-like string "YYYY-MM-DD" for reliable lexicographic sorting.
function parseSortableDate(dateStr: string | null | undefined): string {
  if (!dateStr || dateStr === "—") return "";
  // Already ISO: "2026-05-31"
  const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return isoMatch[0];
  // Short format: "May 31" or "May 3"
  const MONTHS: Record<string, string> = {
    Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
    Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
  };
  const shortMatch = dateStr.match(/^([A-Za-z]{3})\s+(\d{1,2})(?:,?\s*(\d{4}))?/);
  if (shortMatch) {
    const month = MONTHS[shortMatch[1]] || "00";
    const day = shortMatch[2].padStart(2, "0");
    const year = shortMatch[3] || "2026";
    return `${year}-${month}-${day}`;
  }
  return dateStr;
}

function todayISO(): string {
  return isoDay(new Date());
}

function daysAgoISO(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return isoDay(d);
}

function diffDays(start: string, end: string): number {
  if (!start || !end) return 0;
  return Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
}

type DailyMetric = { delivered: number; opened: number; clicked: number; revenue: number };

function getMetricTrend(
  dailyData: DailyMetric[],
  metric: "open_rate" | "click_rate" | "revenue"
): "up" | "down" | null {
  if (dailyData.length < 2) return null;
  const half = Math.floor(dailyData.length / 2);
  const firstHalf = dailyData.slice(0, half);
  const secondHalf = dailyData.slice(half);
  const sum = (arr: DailyMetric[], key: keyof DailyMetric) =>
    arr.reduce((s, d) => s + (d[key] ?? 0), 0);
  if (metric === "revenue") {
    const first = sum(firstHalf, "revenue");
    const second = sum(secondHalf, "revenue");
    if (first === second) return null;
    return second > first ? "up" : "down";
  }
  const firstDel = sum(firstHalf, "delivered");
  const secondDel = sum(secondHalf, "delivered");
  if (firstDel === 0 || secondDel === 0) return null;
  if (metric === "open_rate") {
    const first = sum(firstHalf, "opened") / firstDel;
    const second = sum(secondHalf, "opened") / secondDel;
    if (Math.abs(second - first) < 0.001) return null;
    return second > first ? "up" : "down";
  }
  if (metric === "click_rate") {
    const first = sum(firstHalf, "clicked") / firstDel;
    const second = sum(secondHalf, "clicked") / secondDel;
    if (Math.abs(second - first) < 0.001) return null;
    return second > first ? "up" : "down";
  }
  return null;
}

function matchesStatusFilter(statusVal: string | null | undefined, filter: string, delivered = 0, msgType = ""): boolean {
  if (!filter || filter === "All") return true;
  let st = (statusVal || "").toLowerCase();
  if (!st) {
    st = delivered > 0 ? (msgType === "Campaign" ? "sent" : "active") : "draft";
  }
  if (filter === "Active") {
    return st.includes("active") || st.includes("sent") || st.includes("live") || st.includes("completed");
  }
  if (filter === "Draft") {
    return st.includes("draft") || st.includes("inactive") || st.includes("paused");
  }
  return true;
}

// Small creative thumbnail shown to the left of the campaign/flow name.
// A curated store-folder manifest image wins when one exists (hand-picked,
// always looks clean); otherwise directSrc — Klaviyo's own auto-captured
// preview (see klaviyo_previews.py) — then a neutral icon. Hover/click
// enlarge behavior mirrors the product image thumbnails in ProductsPage.tsx.
function CampaignThumb({
  store,
  name,
  directSrc,
  onHover,
  onLeave,
  onClick,
  canPreview = true,
}: {
  store: string;
  name: string | null | undefined;
  directSrc?: string | null;
  onHover: (url: string, rect: DOMRect) => void;
  onLeave: () => void;
  onClick: (url: string) => void;
  canPreview?: boolean;
}) {
  const [failedManifest, setFailedManifest] = useState(false);
  const [failedDirect, setFailedDirect] = useState(false);
  const previewAccessRef = React.useRef({ canPreview, onHover, onLeave, onClick });
  previewAccessRef.current = { canPreview, onHover, onLeave, onClick };
  const mountedRef = React.useRef(true);
  const hoveredRef = React.useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (hoveredRef.current) previewAccessRef.current.onLeave();
      hoveredRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!canPreview && hoveredRef.current) {
      hoveredRef.current = false;
      previewAccessRef.current.onLeave();
    }
  }, [canPreview]);
  const manifestSrc = getCampaignImage(store, name);
  const src = (!failedManifest && manifestSrc) ? manifestSrc : (!failedDirect ? directSrc : null);

  useEffect(() => {
    setFailedManifest(false);
    setFailedDirect(false);
  }, [name, directSrc]);

  const handleError = () => {
    if (manifestSrc && !failedManifest) {
      setFailedManifest(true);
    } else {
      setFailedDirect(true);
    }
  };

  /* 2:3, which is the shape an email creative actually is — the old 9x11
     box was nearly square, so every thumbnail was a hard crop of the header
     band and they all looked identical.

     Stepped up from 28x42 to 34x50. At 28px wide a downscaled 600px-wide
     creative has almost no legible detail left, and it went soft the moment
     the page was zoomed; 34px is still a thumbnail but it survives a zoom
     and you can tell two campaigns apart at a glance. A ring rather than a
     border keeps the edge from eating a pixel of the artwork. */
  const frame = "h-[50px] w-[34px] shrink-0 overflow-hidden rounded bg-dark-bg3 ring-1 ring-dark-border";

  if (!src) {
    return (
      <div className={`${frame} flex items-center justify-center`}>
        <Mail size={12} className="text-dark-text3/60" />
      </div>
    );
  }
  return (
    <div
      className={`${frame} transition-all duration-150 ${canPreview ? "cursor-zoom-in hover:ring-2 hover:ring-indigo-400/70 hover:brightness-105" : ""}`}
      onMouseEnter={(e) => {
        if (!mountedRef.current || !previewAccessRef.current.canPreview) return;
        hoveredRef.current = true;
        previewAccessRef.current.onHover(src, e.currentTarget.getBoundingClientRect());
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        previewAccessRef.current.onLeave();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (mountedRef.current && previewAccessRef.current.canPreview) previewAccessRef.current.onClick(src);
      }}
      title={canPreview ? "Click to enlarge" : undefined}
    >
      <img src={src} alt="" className="h-full w-full object-cover object-top" loading="lazy" onError={handleError} />
    </div>
  );
}

function TrendIndicator({ trend }: { trend: "up" | "down" | null }) {
  if (!trend) return null;
  return (
    <span
      className={`inline-flex items-center ml-0.5 ${
        trend === "up" ? "text-emerald-400" : "text-red-400"
      }`}
    >
      {trend === "up" ? <ArrowUp size={10} /> : <ArrowDown size={10} />}
    </span>
  );
}

interface ColumnConfig {
  key: string;
  label: string;
  alwaysVisible?: boolean;
}

function KlaviyoColumnRow({ children, order, styles, visibleKeys, pinnedKeys = [], ...props }: any) {
  const decorateCell = useAdjustableColumnCells();
  const cells = Children.toArray(children).map((node, index) => ({ node, index, key: isValidElement<any>(node) ? (node.props as any)["data-col"] : undefined }));
  const rank = (key?: string) => key && order.includes(key) ? order.indexOf(key) : 10000;
  const kept = cells.filter(item => !item.key || item.key.startsWith("sheet:") || !visibleKeys || visibleKeys.includes(item.key));
  const ordered = kept.filter(item => item.key && order.includes(item.key)).sort((left, right) => rank(left.key) - rank(right.key) || left.index - right.index);
  let position = 0;
  const base = kept.map(item => item.key && order.includes(item.key) ? ordered[position++] : item);
  const pinned = pinnedKeys.slice(0, 2).filter((key: string) => base.some(item => item.key === key));
  const arranged = [...pinned.flatMap((key: string) => base.filter(item => item.key === key)), ...base.filter(item => !pinned.includes(item.key))];
  const rowRef = useRef<HTMLTableRowElement>(null);
  const [firstWidth, setFirstWidth] = useState(0);
  useEffect(() => {
    const cell = rowRef.current?.cells[0];
    if (!cell || pinned.length < 2) return;
    const measure = () => setFirstWidth(cell.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(cell);
    return () => observer.disconnect();
  }, [pinned.join("|"), arranged.length]);
  const hasHeaders = arranged.some(({ node }) => isValidElement(node) && node.type === "th");
  const hasData = arranged.some(({ key }) => Boolean(key));
  const chrome = hasHeaders
    ? "[&>th]:bg-dark-bg2 [&>th]:py-2.5 [&>th]:align-middle [&>th]:text-center [&>th]:border-b-2 [&>th]:border-b-dark-border"
    : hasData ? "h-[52px] hover:!bg-dark-bg3/50 transition-colors [&>td]:align-middle [&>td]:text-center [&>td]:border-b [&>td]:border-b-dark-border/50" : "";
  return <tr {...props} ref={rowRef} className={`${props.className || ""} ${chrome}`}>{arranged.map(({ node, key }) => {
    if (!isValidElement(node)) return node;
    const element = node as ReactElement<any>;
    const appearance = key && styles[key];
    const pinIndex = pinned.indexOf(key);
    const isPinned = pinIndex >= 0;
    const header = element.type === "th" || element.type === DeletableColumnHeader;
    return decorateCell(cloneElement(element, {
      className: `${element.props.className || ""} ${isPinned ? `sticky !bg-dark-bg2 border-r border-dark-border ${header ? "z-[70]" : "z-30"}` : ""}`,
      style: { ...element.props.style, ...(appearance?.color ? { backgroundColor: `${appearance.color}25` } : {}), ...(isPinned ? { left: pinIndex === 0 ? 0 : firstWidth, boxShadow: pinIndex === pinned.length - 1 ? STICKY_EDGE : STICKY_SEAM } : {}) },
    }, element.type === "th" && appearance?.emoji ? <div className="flex items-center justify-center gap-1"><span>{appearance.emoji}</span>{element.props.children}</div> : element.props.children), key, header);
  })}</tr>;
}

const ALL_COLUMNS: ColumnConfig[] = [
  { key: "attribute", label: "Attribute" },
  { key: "message", label: "Message" },
  { key: "type", label: "Type" },
  { key: "status", label: "Status" },
  { key: "sent_date", label: "Sent Date" },
  { key: "delivered", label: "Delivered" },
  { key: "open_rate", label: "Open Rate" },
  { key: "click_rate", label: "Click Rate" },
  { key: "unsubscribe_rate", label: "Unsub" },
  { key: "revenue", label: "Revenue" },
  { key: "bounced", label: "Bounced" },
  { key: "spam", label: "Spam" },
  { key: "skipped", label: "Skipped" },
];

/* ─── Connection Sheet: Column Source Maps ────────────────────────────── */

type ConnectionSheetView = "klaviyo" | "tdo" | "wdo_kos_im";

interface CsColDef {
  key: string;
  label: string;
  source: string;
  formula?: string;
}

// Klaviyo API message table — matches the columns shown when source = "klaviyo" or "all"
const CS_KLAVIYO_COLS: CsColDef[] = [
  { key: "attribute",        label: "Attribute",        source: "Klaviyo API" },
  { key: "message",          label: "Message",          source: "Klaviyo API" },
  { key: "type",             label: "Type",             source: "Klaviyo API" },
  { key: "status",           label: "Status",           source: "Klaviyo API" },
  { key: "delivered",        label: "Delivered",        source: "Klaviyo API" },
  { key: "open_rate",        label: "Total Open Rate",  source: "Calculated (Klaviyo API)\n(Opened / Delivered) * 100", formula: "(Opened / Delivered) * 100" },
  { key: "click_rate",       label: "Total Click Rate", source: "Calculated (Klaviyo API)\n(Clicked / Delivered) * 100", formula: "(Clicked / Delivered) * 100" },
  { key: "unsubscribe_rate", label: "Unsub",            source: "Calculated (Klaviyo API)\n(Unsubscribed / Delivered) * 100", formula: "(Unsubscribed / Delivered) * 100" },
  { key: "revenue",          label: "Revenue",          source: "Klaviyo API" },
  { key: "bounced",          label: "Bounced",          source: "Klaviyo API" },
  { key: "spam",             label: "Spam",             source: "Klaviyo API" },
  { key: "skipped",          label: "Skipped",          source: "Klaviyo API" },
];

// TDO store table — matches the columns shown when source = "tdo"
const CS_TDO_COLS: CsColDef[] = [
  { key: "email_campaign_name", label: "Email Campaign Name", source: "Klaviyo API (TDO)" },
  { key: "subject_line",        label: "Subject",              source: "Klaviyo API (TDO)" },
  { key: "channel",             label: "Channel",              source: "Klaviyo API (TDO)" },
  { key: "status",              label: "Status",               source: "Klaviyo API (TDO)" },
  { key: "scheduled_date",      label: "Scheduled Date",       source: "Klaviyo API (TDO)" },
  { key: "open_rate",           label: "Open Rate",            source: "Calculated (Klaviyo API)\n(Opened / Delivered) * 100", formula: "(Opened / Delivered) * 100" },
  { key: "click_rate",          label: "Click Rate",           source: "Calculated (Klaviyo API)\n(Clicked / Delivered) * 100", formula: "(Clicked / Delivered) * 100" },
  { key: "conversion_rate",     label: "Conversion Rate",      source: "Calculated (Klaviyo API)\n(Orders / Delivered) * 100", formula: "(Orders / Delivered) * 100" },
  { key: "revenue",             label: "Revenue",              source: "Klaviyo API (TDO)" },
  { key: "orders",              label: "Orders",               source: "Klaviyo API (TDO)" },
  { key: "aov",                 label: "AOV",                  source: "Calculated (Klaviyo API)\nRevenue / Orders", formula: "Revenue / Orders" },
  { key: "top_styles",          label: "Top Styles",          source: "Klaviyo API (TDO)" },
];

// WDO / KOS / IM store table — matches the columns shown when source = "wdo"/"kos"/"im"
const CS_WDO_KOS_IM_COLS: CsColDef[] = [
  { key: "email_campaign_name", label: "Email Campaign Name", source: "Google Sheets" },
  { key: "type",                label: "Type",                source: "Google Sheets" },
  { key: "status",              label: "Status",              source: "Google Sheets" },
  { key: "revenue",             label: "Revenue",             source: "Google Sheets" },
  { key: "delivered",           label: "Delivered",           source: "Google Sheets" },
  { key: "open_rate",           label: "Open Rate",           source: "Calculated (Google Sheets)\n(Opened / Delivered) * 100", formula: "(Opened / Delivered) * 100" },
  { key: "click_rate",          label: "Click Rate",          source: "Calculated (Google Sheets)\n(Clicked / Delivered) * 100", formula: "(Clicked / Delivered) * 100" },
  { key: "bounced",             label: "Bounced",             source: "Google Sheets" },
  { key: "skipped",             label: "Skipped",             source: "Google Sheets" },
  { key: "spam",                label: "Spam",                source: "Google Sheets" },
  { key: "unsubscribe",         label: "Unsubscribe",         source: "Calculated (Google Sheets)\n(Unsubscribed / Delivered) * 100", formula: "(Unsubscribed / Delivered) * 100" },
  { key: "sent_date",           label: "Sent Date",           source: "Google Sheets" },
  { key: "top_styles",          label: "Top Styles",          source: "Google Sheets" },
];

const CS_VIEWS: { key: ConnectionSheetView; label: string; columns: CsColDef[] }[] = [
  { key: "klaviyo",    label: "Klaviyo",        columns: CS_KLAVIYO_COLS },
  { key: "tdo",        label: "TDO",            columns: CS_TDO_COLS },
  { key: "wdo_kos_im", label: "WDO / KOS / IM", columns: CS_WDO_KOS_IM_COLS },
];

export default function KlaviyoPage({ auth }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "klaviyo");
  const tabOn = useCallback((name: string) => isDashboardTabOn(dashboards, "klaviyo", name), [dashboards]);
  const canKlaviyo = Boolean(dashboard?.enabled) && auth.canView("email") && auth.canSubViewEmailKlaviyo("email") && tabOn("klaviyo");
  const canPlanEdit = canKlaviyo && auth.canEdit("email") && auth.canSubEditPush("email");
  const canFeature = useCallback((name: string) => {
    if (name === "plan_edit") return canPlanEdit;
    if (!canUseDashboardFeature(dashboard, `can_feature_email_${name}`, auth.user?.role, auth.sections?.email, dashboards)) return false;
    if ((name.startsWith("plan_") || name === "account_refresh") && !canKlaviyo) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_email_${name}`;
    while (key) {
      if (visited.has(key) || !tabOn(key.replace(/^can_feature_email_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [dashboard, dashboards, auth.user?.role, auth.sections?.email, canKlaviyo, canPlanEdit, tabOn]);
  const featureAccessRef = useRef(canFeature);
  featureAccessRef.current = canFeature;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const canNow = useCallback((name: string) => mountedRef.current && featureAccessRef.current(name), []);
  const canOverview = canFeature("overview");
  const [requestedTab, setTab] = useState("dashboard");
  const tabs = (["dashboard", "klaviyo", "connectionSheet", "connections"] as const).filter(name =>
    name === "dashboard" ? canOverview : name === "klaviyo" ? canKlaviyo : canFeature(name === "connectionSheet" ? "connection_sheet" : "connections"),
  );
  const tab = tabs.some(name => name === requestedTab) ? requestedTab : tabs[0];
  const inPanel = useWorkspaceSubtabs(tabs.map(key => ({ key, label: key === "dashboard" ? "Overview" : key === "connectionSheet" ? "Connection Sheet" : key === "connections" ? "Connections" : "Klaviyo" })), tab, key => setTab(key as never));
  const [requestedCsView, setCsView] = useState<ConnectionSheetView>("klaviyo");
  const connectionViews = CS_VIEWS.filter(view => canFeature(`cs_${view.key}`));
  const csView = connectionViews.some(view => view.key === requestedCsView) ? requestedCsView : connectionViews[0]?.key;
  useEffect(() => { if (tab && tab !== requestedTab) setTab(tab); }, [tab, requestedTab]);
  useEffect(() => { if (csView && csView !== requestedCsView) setCsView(csView); }, [csView, requestedCsView]);
  const { start, end, setStart, setEnd, setRange, grouped } = useMarketingDateRange("klaviyo.start", "klaviyo.end", daysAgoISO(30), todayISO());
  const [selectedPresetDays, setSelectedPresetDays] = useUserPreferenceState<number>("klaviyo.presetDays", 30);
  const [msgSearch, setMsgSearch] = useUserPreferenceState("klaviyo.search", "");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [msgType, setMsgType] = useUserPreferenceState("klaviyo.messageType", "All");
  const [statusFilter, setStatusFilter] = useUserPreferenceState("klaviyo.statusFilter", "All");
  const [activeSource, setActiveSource] = useUserPreferenceState<string>("klaviyo.source", "all");
  const [logMode, setLogMode] = useUserPreferenceState<"board" | "classic">("klaviyo.messageLogMode", "board");
  const [chartsHidden, setChartsHidden] = useUserPreferenceState<boolean>("klaviyo.chartsHidden", true);
  const sourceSnapshot = useMemo(() => ({ activeSource, start, end, selectedPresetDays, canOverview, userId: auth.user?.id }), [activeSource, start, end, selectedPresetDays, canOverview, auth.user?.id]);
  const sourceSnapshotRef = useRef(sourceSnapshot);
  sourceSnapshotRef.current = sourceSnapshot;
  const isCurrentSource = (snapshot: typeof sourceSnapshot) => canNow("overview") && sourceSnapshotRef.current === snapshot;
  const [storeData, setStoreData] = useState<any[] | null>(null);
  const [storeDataSource, setStoreDataSource] = useState<string | null>(null);
  const [storeSheetMeta, setStoreSheetMeta] = useState<Record<string, KlaviyoStorePayload>>({});
  const [storeLoading, setStoreLoading] = useState(false);
  const [storeError, setStoreError] = useState<string | null>(null);
  const [storeSyncing, setStoreSyncing] = useState(false);
  const [klaviyoDeletingColumnIndex, setKlaviyoDeletingColumnIndex] = useState<number | null>(null);
  const [klaviyoColumnError, setKlaviyoColumnError] = useState("");
  const [klaviyoSavingCell, setKlaviyoSavingCell] = useState<string | null>(null);
  const [messageSort, setMessageSort] = useUserPreferenceState<{ key: MessageSortKey; dir: SortDir } | null>("klaviyo.messageSort", null);
  const [storeSort, setStoreSort] = useUserPreferenceState<{ key: StoreSortKey; dir: SortDir } | null>("klaviyo.storeSort", null);
  const [allData, setAllData] = useState<Record<string, any[] | null>>({});
  const allLoadId = useRef(0);
  const [allLoading, setAllLoading] = useState(true);
  const [expandedStoreRows, setExpandedStoreRows] = useState<Record<string, boolean>>({});
  const [campaignHoverPreview, setCampaignHoverPreview] = useState<{ url: string; left: number; top: number } | null>(null);
  const [enlargedCampaignImg, setEnlargedCampaignImgState] = useState<string | null>(null);
  const setEnlargedCampaignImg = (url: string | null) => { if (url === null || canNow("image")) setEnlargedCampaignImgState(url); };
  /* The row the detail modal is showing, or null. Every table row on this page
     builds one of these and hands it over, so the modal never has to know
     which of the five sources (Klaviyo API, TDO, WDO, KOS, IM) a row came
     from — the row-to-DetailRow mapping happens at the call site. */
  const [detailRow, setDetailRow] = useState<DetailRow | null>(null);
  const [detailModalTab, setDetailModalTab] = useState("overview");
  const [chartsOpen, setChartsOpen] = useState(true); // charts always open on arrival

  /* ── Open wide ──────────────────────────────────────────────────────────
     The Message Performance Log is a 13-column sheet; every pixel the
     department rail holds is a column the user has to scroll sideways to
     read. Arriving on this page folds the rail, exactly as the Wholesale
     List does.

     `requestAnimationFrame` is load-bearing: `collapseSidebar` is listened
     for by `Layout`, this page's PARENT, and React runs child effects before
     parent effects — dispatched directly, the event fires before Layout has
     attached its listener and is dropped. Once, on mount; reopening the rail
     sticks for the rest of the visit. */
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent("collapseSidebar"));
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const handleCampaignThumbHover = (url: string, rect: DOMRect) => {
    if (!canNow("image")) return;
    const previewWidth = 150;
    const leftSpace = rect.left - previewWidth - 12;
    setCampaignHoverPreview({
      url,
      left: leftSpace > 270 ? leftSpace : rect.right + 12,
      top: Math.max(12, Math.min(rect.top + rect.height / 2 - 112, window.innerHeight - 236)),
    });
  };

  useEffect(() => {
    setStoreSort(null);
    setKlaviyoColumnError("");
    setKlaviyoDeletingColumnIndex(null);
    setKlaviyoSavingCell(null);
  }, [activeSource]);

  useEffect(() => {
    if (!canOverview) {
      setAllData({});
      setStoreData(null);
      setStoreSheetMeta({});
      setAllLoading(false);
      setStoreLoading(false);
      return;
    }
    if (activeSource === "all") {
      loadAllStores(start, end);
    } else if (activeSource !== "klaviyo") {
      handleStoreSelect(activeSource, start, end);
    }
  }, [sourceSnapshot]);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 20;

  const [visibleColumns, setVisibleColumns] = useUserPreferenceState<string[]>("klaviyo.visibleColumns", ["attribute", "message", "type", "status", "sent_date", "delivered", "open_rate", "click_rate", "unsubscribe_rate", "revenue", "bounced", "spam", "skipped"], canFeature("columns"));
  const [legacyPinnedColumns] = useUserPreferenceState<string[]>("klaviyo.pinnedColumns", ["attribute"], canFeature("columns"));
  const [pinsBySource, setPinsBySource] = useUserPreferenceState<Record<string, string[]>>("klaviyo.pinsBySource", {}, canFeature("columns"));
  const klaviyoPinnedColumns = [...new Set((pinsBySource[activeSource] ?? legacyPinnedColumns).filter(Boolean))].slice(0, 2);
  const [klaviyoColumnOrder, setKlaviyoColumnOrder] = useUserPreferenceState<string[]>("klaviyo.columnOrder", ALL_COLUMNS.map(column => column.key), canFeature("columns"));
  const [klaviyoColumnOverrides, setKlaviyoColumnOverrides] = useUserPreferenceState<ColumnOverrides>("klaviyo.columnOverrides", {}, canFeature("columns"));
  const [hiddenKlaviyoSheetColumns, setHiddenKlaviyoSheetColumns] = useUserPreferenceState<string[]>("klaviyo.hiddenSheetColumns", [], canFeature("columns"));
  const [sharedAddColumnOpen, setSharedAddColumnOpen] = useState(false);
  const [sharedColumnName, setSharedColumnName] = useState("");
  const [sharedColumnStore, setSharedColumnStore] = useState("wdo");
  const [sharedColumnAppearance, setSharedColumnAppearance] = useState<{ emoji?: string; color?: string }>({});
  const [sharedAppearancePicker, setSharedAppearancePicker] = useState<"emoji" | "color" | null>(null);
  const [sharedColumnBusy, setSharedColumnBusy] = useState(false);
  const [sharedColumnError, setSharedColumnError] = useState("");

  const [colDropdownOpen, setColDropdownOpen] = useState(false);

  const isColVisible = (key: string) => visibleColumns.includes(key);

  useEffect(() => {
    if (!visibleColumns.includes("sent_date")) {
      const statusIdx = visibleColumns.indexOf("status");
      const next = [...visibleColumns];
      next.splice(statusIdx >= 0 ? statusIdx + 1 : next.length, 0, "sent_date");
      setVisibleColumns(next);
    }
  }, [visibleColumns, setVisibleColumns]);



  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(msgSearch), 300);
    return () => clearTimeout(timer);
  }, [msgSearch]);

  const {
    currentData: totalsRaw,
    fulfilledTimeStamp: totalsFetchedAt,
    isFetching: totalsFetching,
    isError: totalsError,
    refetch: refetchTotals,
  } = useGetKlaviyoTotalsQuery({ start, end }, { skip: !canOverview });
  const [refreshTotals, { isFetching: refreshingTotals }] = useLazyGetKlaviyoTotalsQuery();
  const refreshRequestRef = useRef<ReturnType<typeof refreshTotals> | null>(null);
  const canRefresh = canFeature("refresh");
  useEffect(() => {
    if (!canRefresh) { refreshRequestRef.current?.unsubscribe(); refreshRequestRef.current?.abort(); refreshRequestRef.current = null; }
  }, [canRefresh]);
  useEffect(() => () => { refreshRequestRef.current?.unsubscribe(); refreshRequestRef.current?.abort(); }, []);

  const {
    currentData: messagesRaw,
    isFetching: messagesFetching,
  } = useGetKlaviyoMessagesQuery({
    // This endpoint intentionally returns full history for every date preset.
    // Reuse the same response when only the dashboard dates change.
    type: msgType !== "All" ? msgType : undefined,
    search: debouncedSearch || undefined,
    limit: 5000,
  }, { skip: !canOverview });

  const {
    currentData: customerIntelRaw,
    isFetching: customerIntelFetching,
  } = useGetKlaviyoCustomerIntelligenceQuery({ start, end }, { skip: true }); // No rendered consumer on this page.

  const [syncKlaviyo, { isLoading: syncing }] = useSyncKlaviyoMutation();

  const totals = (totalsRaw as KlaviyoDailyTotal[] | undefined) ?? [];
  const maxSubscribersAbs = useMemo(() => {
    if (totals.length === 0) return 100;
    const vals = totals.map(d => d.net_new_subscribers ?? 0);
    const maxVal = Math.max(...vals);
    const minVal = Math.min(...vals);
    const maxAbs = Math.max(Math.abs(minVal), Math.abs(maxVal));
    return maxAbs > 0 ? Math.ceil(maxAbs * 1.15) : 100;
  }, [totals]);
  const chartData = useMemo(() => {
    return totals.map(d => ({
      ...d,
      abs_net_new_subscribers: Math.abs(d.net_new_subscribers ?? 0),
    }));
  }, [totals]);
  const messages = (messagesRaw as KlaviyoMessagePerformance[] | undefined) ?? [];

  const filteredMessages = useMemo(() => messages, [messages]);


  const [chartMetric, setChartMetricState] = useState<{
    messageName: string;
    attributeName: string;
    dailyData: { date: string; delivered: number; opened: number; clicked: number; revenue: number }[];
    view: "delivered" | "opened" | "clicked" | "revenue";
  } | null>(null);
  const setChartMetric = (value: typeof chartMetric) => { if (value === null || canNow("metric_chart")) setChartMetricState(value); };

  interface ChildMessage {
    message_name: string;
    attribute_name: string;
    message_type: string;
    subject_line: string;
    preview_image: string | null;
    status: string;
    delivered: number;
    opened: number;
    clicked: number;
    unsubscribed: number;
    revenue_generated: number;
    bounced: number;
    spam_complaints: number;
    skipped_sends: number;
    open_rate_pct: number | null;
    click_rate_pct: number | null;
    unsubscribe_rate_pct: number | null;
    dailyData: { date: string; delivered: number; opened: number; clicked: number; revenue: number }[];
    first_date: string;
    last_date: string;
    campaign_send_date?: string | null;
  }

  interface AttributeGroupRow {
    attribute_name: string;
    isGroup: true;
    preview_image: string | null;
    delivered: number;
    opened: number;
    clicked: number;
    unsubscribed: number;
    revenue_generated: number;
    bounced: number;
    spam_complaints: number;
    skipped_sends: number;
    open_rate_pct: number | null;
    click_rate_pct: number | null;
    unsubscribe_rate_pct: number | null;
    dailyData: { date: string; delivered: number; opened: number; clicked: number; revenue: number }[];
    messages: ChildMessage[];
    first_date: string;
    last_date: string;
    campaign_send_date?: string | null;
  }

  interface AggregatedMessage {
    message_name: string;
    attribute_name: string;
    message_type: string;
    subject_line: string;
    preview_image: string | null;
    status: string;
    delivered: number;
    opened: number;
    clicked: number;
    unsubscribed: number;
    revenue_generated: number;
    bounced: number;
    spam_complaints: number;
    skipped_sends: number;
    open_rate_pct: number | null;
    click_rate_pct: number | null;
    unsubscribe_rate_pct: number | null;
    dailyData: { date: string; delivered: number; opened: number; clicked: number; revenue: number }[];
    first_date: string;
    last_date: string;
    campaign_send_date?: string | null;
  }

  type TableRow = AttributeGroupRow | AggregatedMessage;

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!canFeature("columns")) setColDropdownOpen(false);
    if (!canFeature("details")) setDetailRow(null);
    if (!canFeature("metric_chart")) setChartMetricState(null);
    if (!canFeature("image")) { setEnlargedCampaignImgState(null); setCampaignHoverPreview(null); }
    if (!canFeature("hierarchy")) { setExpandedGroups({}); setExpandedStoreRows({}); }
  }, [canFeature]);
  useEffect(() => {
    setAllData({}); setStoreData(null); setStoreSheetMeta({});
    setDetailRow(null); setChartMetricState(null); setEnlargedCampaignImgState(null); setCampaignHoverPreview(null);
    setKlaviyoSavingCell(null); setKlaviyoDeletingColumnIndex(null); setStoreSyncing(false);
  }, [auth.user?.id]);

  /* ── Row → modal ────────────────────────────────────────────────────────
     Every row on the page is clickable and opens the detail modal. The
     guard is the whole trick: a row contains a dozen of its own controls
     (the per-metric chart buttons, the creative thumbnail, the sort pills,
     the inline sheet editors), and without it every one of those clicks
     would ALSO open the modal behind whatever they were meant to do.
     Checking for an interactive ancestor on the click target means those
     controls keep working untouched — no `stopPropagation()` had to be
     sprinkled through a hundred existing buttons. */
  const openDetail = (e: React.MouseEvent, build: () => DetailRow) => {
    if (!canNow("details")) return;
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]')) return;
    setDetailRow(build());
  };
  // Stable so EmailAuditPanel does not rebuild its board models on every page render.
  // Same permission rule as the classic table row click (openDetail).
  const openMessageFromBoard = useCallback((row: DetailRow) => { if (canNow("details")) setDetailRow(row); }, [canNow]);

  /* A grouped attribute (a flow, or a campaign that went out in several
     variants). Its children become the Activity tab's email list, which is
     the answer to "this number looks good — which email did it?". */
  const detailFromGroup = (row: AttributeGroupRow): DetailRow => ({
    title: row.attribute_name,
    attribute_name: row.attribute_name,
    message_type: row.messages.every(m => String(m.message_type).toLowerCase() === "campaign")
      ? "Campaign"
      : row.messages.every(m => String(m.message_type).toLowerCase() === "flow")
        ? "Flow"
        : "Mixed",
    status: row.messages.every(m => String(m.message_type).toLowerCase() === "campaign") ? "Sent" : "Active",
    preview_image: row.preview_image,
    source: "Klaviyo API",
    delivered: row.delivered,
    opened: row.opened,
    clicked: row.clicked,
    unsubscribed: row.unsubscribed,
    revenue_generated: row.revenue_generated,
    bounced: row.bounced,
    spam_complaints: row.spam_complaints,
    skipped_sends: row.skipped_sends,
    open_rate_pct: row.open_rate_pct,
    click_rate_pct: row.click_rate_pct,
    unsubscribe_rate_pct: row.unsubscribe_rate_pct,
    first_date: row.first_date,
    last_date: row.last_date,
    campaign_send_date: row.campaign_send_date ?? null,
    dailyData: row.dailyData,
    children: row.messages,
  });

  /* A single message — either a standalone row or one child inside a group. */
  const detailFromMessage = (m: AggregatedMessage | ChildMessage): DetailRow => ({
    title: m.message_name,
    attribute_name: m.attribute_name,
    message_name: m.message_name,
    message_type: m.message_type,
    subject_line: m.subject_line,
    status: m.status,
    preview_image: m.preview_image,
    source: "Klaviyo API",
    delivered: m.delivered,
    opened: m.opened,
    clicked: m.clicked,
    unsubscribed: m.unsubscribed,
    revenue_generated: m.revenue_generated,
    bounced: m.bounced,
    spam_complaints: m.spam_complaints,
    skipped_sends: m.skipped_sends,
    open_rate_pct: m.open_rate_pct,
    click_rate_pct: m.click_rate_pct,
    unsubscribe_rate_pct: m.unsubscribe_rate_pct,
    first_date: m.first_date,
    last_date: m.last_date,
    campaign_send_date: m.campaign_send_date ?? null,
    dailyData: m.dailyData,
  });

  /* A row out of one of the three store sheets (WDO / KOS / IM) or the TDO
     tab. These are flat sheet rows with no daily breakdown, so the modal's
     Activity tab falls back to its empty state and Info carries whatever
     extra columns the sheet happens to have. */
  const detailFromStoreRow = (r: any, source: string): DetailRow => {
    /* Already shown under their own labels elsewhere in the modal. */
    const named = new Set([
      "email_campaign_name", "subject_line", "channel", "type", "status", "scheduled_date",
      "sent_date_campaign", "revenue_generated", "orders_driven", "aov", "delivered",
      "open_rate", "click_rate", "conversion_rate", "bounced", "skipped", "spam",
      "unsubscribe", "top_purchased_styles", "day", "store", "preview_image", "id",
      "delivery_rate", "spend", "opened", "clicked", "unsubscribed",
    ]);

    /* The sheet reader's OWN bookkeeping. `__sheet_col_N` is how a column
       with no recognised header is carried through, `sheet_row` is the row
       number used to write edits back, `source_store` duplicates the store
       chip in the header. None of it means anything to someone reading a
       campaign, and all of it was leaking into the Info tab as
       "SHEET COL 3 → 41%". Matched by shape, not by a fixed list, so a new
       internal field cannot start showing up on its own. */
    const isInternal = (k: string) =>
      k.startsWith("__") ||
      k.startsWith("_") ||
      /^sheet_(row|col)/i.test(k) ||
      /^source_store$/i.test(k) ||
      /^(sheet_key|row_index|imported_at|updated_at|created_at)$/i.test(k);

    const extra: Record<string, string | number | null | undefined> = {};
    Object.entries(r || {}).forEach(([k, v]) => {
      if (named.has(k) || isInternal(k)) return;
      if (v == null || v === "" || typeof v === "object") return;
      extra[k] = v as string | number;
    });

    const num = (v: any) => {
      const n = Number(String(v ?? "").replace(/[$,%\s]/g, ""));
      return Number.isFinite(n) ? n : 0;
    };

    return {
      title: r.email_campaign_name || "(unnamed campaign)",
      message_name: r.email_campaign_name,
      subject_line: r.subject_line || undefined,
      message_type: r.type || undefined,
      status: r.status ?? null,
      channel: r.channel ?? null,
      source: source.toUpperCase(),
      delivered: num(r.delivered),
      revenue_generated: num(r.revenue_generated),
      orders_driven: r.orders_driven != null ? num(r.orders_driven) : undefined,
      aov: r.aov != null ? num(r.aov) : undefined,
      bounced: num(r.bounced),
      spam_complaints: num(r.spam),
      skipped_sends: num(r.skipped),
      open_rate_pct: r.open_rate != null ? num(r.open_rate) : null,
      click_rate_pct: r.click_rate != null ? num(r.click_rate) : null,
      unsubscribe_rate_pct: r.unsubscribe != null ? num(r.unsubscribe) : null,
      scheduled_date: r.scheduled_date ?? null,
      campaign_send_date: r.sent_date_campaign ?? null,
      top_styles: r.top_purchased_styles ?? null,
      extra,
    };
  };

  const tableData: TableRow[] = useMemo(() => {
    // Phase 1: per-message aggregates (group by attribute_name + message_name)
    const msgGroups: Record<string, {
      message_name: string;
      attribute_name: string;
      message_type: string;
      subject_line: string;
      preview_image: string | null;
      status: string | null;
      delivered: number;
      opened: number;
      clicked: number;
      unsubscribed: number;
      revenue_generated: number;
      bounced: number;
      spam_complaints: number;
      skipped_sends: number;
      dailyData: { date: string; delivered: number; opened: number; clicked: number; revenue: number }[];
      first_date: string;
      last_date: string;
      campaign_send_date: string | null;
    }> = {};

    filteredMessages.forEach(m => {
      const key = `${m.attribute_name || "__no_attr__"}_${m.message_name}`;
      if (!msgGroups[key]) {
        msgGroups[key] = {
          message_name: m.message_name,
          attribute_name: m.attribute_name || "",
          message_type: m.message_type,
          subject_line: m.subject_line,
          preview_image: m.preview_image ?? null,
          status: m.status ?? null,
          delivered: 0,
          opened: 0,
          clicked: 0,
          unsubscribed: 0,
          revenue_generated: 0,
          bounced: 0,
          spam_complaints: 0,
          skipped_sends: 0,
          dailyData: [],
          first_date: m.date,
          last_date: m.date,
          campaign_send_date: m.campaign_send_date ?? null,
        };
      }
      const g = msgGroups[key];
      if (!g.preview_image && m.preview_image) g.preview_image = m.preview_image;
      if (!g.status && m.status) g.status = m.status;
      g.dailyData.push({
        date: m.date,
        delivered: m.delivered ?? 0,
        opened: m.opened ?? 0,
        clicked: m.clicked ?? 0,
        revenue: m.revenue_generated ?? 0,
      });
      g.delivered += m.delivered ?? 0;
      g.opened += m.opened ?? 0;
      g.clicked += m.clicked ?? 0;
      g.unsubscribed += m.unsubscribed ?? 0;
      g.revenue_generated += m.revenue_generated ?? 0;
      g.bounced += m.bounced ?? 0;
      g.spam_complaints += m.spam_complaints ?? 0;
      g.skipped_sends += m.skipped_sends ?? 0;
      if (m.date < g.first_date) g.first_date = m.date;
      if (m.date > g.last_date) g.last_date = m.date;
    });

    const perMessage: ChildMessage[] = Object.values(msgGroups)
      .filter(g => {
        const winDel = g.delivered || 0;
        const hasEngagement = (g.revenue_generated || 0) > 0 || (g.opened || 0) > 0 || (g.clicked || 0) > 0;
        const st = (g.status || "").toLowerCase();
        const isDraft = st === "draft" || g.message_name.toLowerCase().includes("draft") || g.message_name.toLowerCase().includes("copy of");
        // Keep campaigns if they have deliveries, engagement, or are drafts/active
        if (g.message_type === "Campaign" && winDel === 0 && !hasEngagement && !isDraft && st === "archived") {
          return false;
        }
        return true;
      })
      .map(g => {
        const winDel = g.delivered || 0;
        const status = g.status || (winDel > 0 ? (g.message_type === "Campaign" ? "Sent" : "Active") : "Draft");
        return {
          message_name: g.message_name,
          attribute_name: g.attribute_name,
          message_type: g.message_type,
          subject_line: g.subject_line,
          preview_image: g.preview_image,
          status,
          delivered: g.delivered,
          opened: g.opened,
          clicked: g.clicked,
          unsubscribed: g.unsubscribed,
          revenue_generated: g.revenue_generated,
          bounced: g.bounced,
          spam_complaints: g.spam_complaints,
          skipped_sends: g.skipped_sends,
          open_rate_pct: winDel > 0 ? Math.min(100, Math.round((g.opened / winDel) * 10000) / 100) : null,
          click_rate_pct: winDel > 0 ? Math.min(100, Math.round((g.clicked / winDel) * 10000) / 100) : null,
          unsubscribe_rate_pct: winDel > 0 ? Math.min(100, Math.round((g.unsubscribed / winDel) * 10000) / 100) : null,
          dailyData: g.dailyData.sort((a, b) => a.date.localeCompare(b.date)),
          first_date: g.first_date,
          last_date: g.last_date,
          campaign_send_date: g.campaign_send_date,
        };
      });

    // Phase 2: group by normalized attribute_name (strip clone suffixes)
    const attrMap: Record<string, { displayName: string; messages: ChildMessage[] }> = {};
    const standalone: AggregatedMessage[] = [];

    function normalizeAttrName(name: string): string {
      return name.replace(/\s*\(clone\)\s*/gi, " ").replace(/\s+\(copy\)\s*/gi, " ").replace(/\s*\(\d+\)\s*/g, " ").replace(/\s{2,}/g, " ").trim();
    }

    function stripLeadDate(name: string): string {
      return name.replace(/^\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\s*[/-]?\s*/, "").trim();
    }

    perMessage.forEach(m => {
      if (m.attribute_name) {
        const key = normalizeAttrName(m.attribute_name);
        if (!attrMap[key]) {
          attrMap[key] = { displayName: stripLeadDate(m.attribute_name), messages: [] };
        }
        attrMap[key].messages.push(m);
      } else {
        standalone.push(m);
      }
    });

    // Phase 3: build attribute group rows with statusFilter applied to child messages
    const groups: AttributeGroupRow[] = [];
    Object.entries(attrMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([, { displayName, messages: msgs }]) => {
        const allMsgNames = msgs.map(m => m.message_name);
        const hasVPrefix = allMsgNames.some(n => /^\s*v[_\s-]/i.test(n));

        const getCloneCount = (name: string) => (name.match(/\(clone\)/gi) || []).length;
        const maxCloneCount = Math.max(...allMsgNames.map(getCloneCount));

        msgs.forEach(m => {
          const nameLower = m.message_name.toLowerCase().trim();
          const cloneCnt = getCloneCount(m.message_name);
          if (
            nameLower.includes("copy of") ||
            nameLower.includes("(copy)") ||
            nameLower.includes("(old)") ||
            nameLower.includes("draft") ||
            (hasVPrefix && !/^\s*v[_\s-]/i.test(m.message_name)) ||
            (maxCloneCount > 0 && cloneCnt < maxCloneCount)
          ) {
            m.status = "Draft";
          } else if (!m.status) {
            m.status = m.delivered > 0 ? (m.message_type === "Campaign" ? "Sent" : "Active") : "Draft";
          }
        });

        const matchedMsgs = msgs.filter(m => matchesStatusFilter(m.status, statusFilter, m.delivered, m.message_type));
        if (matchedMsgs.length === 0) return;

        // Combine daily data across matching messages in the group
        const dateMap = new Map<string, { delivered: number; opened: number; clicked: number; revenue: number }>();
        let totalDel = 0, totalOpen = 0, totalClick = 0, totalUnsub = 0, totalRev = 0, totalBounce = 0, totalSpam = 0, totalSkip = 0;
        let firstDate = "", lastDate = "";
        let maxSendDate: string | null = null;

        matchedMsgs.forEach(msg => {
          totalDel += msg.delivered;
          totalOpen += msg.opened;
          totalClick += msg.clicked;
          totalUnsub += msg.unsubscribed;
          totalRev += msg.revenue_generated;
          totalBounce += msg.bounced;
          totalSpam += msg.spam_complaints;
          totalSkip += msg.skipped_sends;
          if (msg.campaign_send_date) {
            if (!maxSendDate || msg.campaign_send_date > maxSendDate) maxSendDate = msg.campaign_send_date;
          }
          msg.dailyData.forEach(d => {
            const e = dateMap.get(d.date) || { delivered: 0, opened: 0, clicked: 0, revenue: 0 };
            e.delivered += d.delivered;
            e.opened += d.opened;
            e.clicked += d.clicked;
            e.revenue += d.revenue;
            dateMap.set(d.date, e);
            if (!firstDate || d.date < firstDate) firstDate = d.date;
            if (!lastDate || d.date > lastDate) lastDate = d.date;
          });
        });

        const combinedDaily = Array.from(dateMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, vals]) => ({ date, ...vals }));

        const winDel = totalDel || 0;
        const groupPreviewImage = matchedMsgs.find(msg => msg.preview_image)?.preview_image ?? null;
        groups.push({
          attribute_name: displayName,
          isGroup: true as const,
          preview_image: groupPreviewImage,
          delivered: totalDel,
          opened: totalOpen,
          clicked: totalClick,
          unsubscribed: totalUnsub,
          revenue_generated: totalRev,
          bounced: totalBounce,
          spam_complaints: totalSpam,
          skipped_sends: totalSkip,
          open_rate_pct: winDel > 0 ? Math.min(100, Math.round((totalOpen / winDel) * 10000) / 100) : null,
          click_rate_pct: winDel > 0 ? Math.min(100, Math.round((totalClick / winDel) * 10000) / 100) : null,
          unsubscribe_rate_pct: winDel > 0 ? Math.min(100, Math.round((totalUnsub / winDel) * 10000) / 100) : null,
          dailyData: combinedDaily,
          messages: matchedMsgs,
          first_date: firstDate,
          last_date: lastDate,
          campaign_send_date: maxSendDate,
        });
      });

    const filteredStandalone = standalone.filter(m => matchesStatusFilter(m.status, statusFilter));

    // Phase 4: combine — groups first (by last_date desc), then standalone (by last_date desc)
    const allRows: TableRow[] = [
      ...groups.sort((a, b) => b.last_date.localeCompare(a.last_date)),
      ...filteredStandalone.sort((a, b) => b.last_date.localeCompare(a.last_date)),
    ];

    return allRows;
  }, [filteredMessages, statusFilter]);

  const sortedMessages = useMemo(() => {
    if (!messageSort) {
      return [...tableData].sort((a, b) => {
        const dateCompare = b.last_date.localeCompare(a.last_date);
        return (a.attribute_name || "").localeCompare(b.attribute_name || "");
      });
    }
    return [...tableData].sort((a, b) => {
      const isStringKey = ["attribute_name", "message_name", "message_type", "status", "last_date"].includes(messageSort.key);
      if (isStringKey) {
        let aVal = "";
        let bVal = "";
        if (messageSort.key === "attribute_name") {
          aVal = a.attribute_name || "";
          bVal = b.attribute_name || "";
        } else if (messageSort.key === "message_name") {
          aVal = ("message_name" in a ? a.message_name : a.attribute_name) || "";
          bVal = ("message_name" in b ? b.message_name : b.attribute_name) || "";
        } else if (messageSort.key === "message_type") {
          aVal = ("message_type" in a ? a.message_type : "") || "";
          bVal = ("message_type" in b ? b.message_type : "") || "";
        } else if (messageSort.key === "status") {
          aVal = "Active";
          bVal = "Active";
        } else if (messageSort.key === "last_date") {
          aVal = parseSortableDate(a.campaign_send_date || a.last_date);
          bVal = parseSortableDate(b.campaign_send_date || b.last_date);
        }
        return messageSort.dir === "desc" ? bVal.localeCompare(aVal) : aVal.localeCompare(bVal);
      } else {
        const aValue = Number(a[messageSort.key] ?? 0);
        const bValue = Number(b[messageSort.key] ?? 0);
        return messageSort.dir === "desc" ? bValue - aValue : aValue - bValue;
      }
    });
  }, [tableData, messageSort]);

  const paginatedMessages = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return sortedMessages.slice(start, start + PAGE_SIZE);
  }, [sortedMessages, page]);

  useEffect(() => { setPage(1); }, [msgType, statusFilter, activeSource, debouncedSearch, messages, start, end]);

  // "Usage over time" chart window (mirrors Klaviyo's Account-usage timeframe).
  const [usageMonths, setUsageMonths] = useState<3 | 6 | 12>(12);

  // Account usage (billing usage + account details) — only fetched when the
  // "Klaviyo" tab is open, so it never adds load to the Overview. Passing
  // { start, end } keeps the usage figures in sync with the top date filter.
  const {
    currentData: accountUsageRaw,
    isFetching: accountUsageFetching,
    isError: accountUsageError,
    refetch: refetchAccountUsage,
  } = useGetKlaviyoAccountUsageQuery({ start, end }, {
    skip: !canKlaviyo || tab !== "klaviyo",
    pollingInterval: tab === "klaviyo" ? 60000 : 0,   // always-sync while open
    refetchOnFocus: true,
  });
  const accountUsage = accountUsageRaw as KlaviyoAccountUsage | undefined;
  // Force-refresh mutation: busts the backend cache (?refresh=true) and
  // invalidates the query so the Refresh button actually pulls fresh figures.
  const [refreshAccountUsage, { isLoading: accountUsageRefreshing }] =
    useRefreshKlaviyoAccountUsageMutation();

  // ── Plan Screenshots state ──────────────────────────────────────────
  interface PlanScreenshot {
    id: number;
    filename: string;
    file_path: string;
    file_exists?: boolean;
    file_size: number;
    uploaded_by: string;
    caption: string;
    uploaded_at: string;
  }
  const [planScreenshots, setPlanScreenshots] = useState<PlanScreenshot[]>([]);
  const [failedPlanImages, setFailedPlanImages] = useState<Set<number>>(() => new Set());
  const [planGalleryOpen, setPlanGalleryOpen] = useState(false);
  const [planPreviewImg, setPlanPreviewImg] = useState<string | null>(null);
  const [planUploading, setPlanUploading] = useState(false);
  const [planDeleteConfirm, setPlanDeleteConfirm] = useState<number | null>(null);
  const [planDeleteBusy, setPlanDeleteBusy] = useState(false);
  const planDeleteTarget = planDeleteConfirm === null
    ? null
    : planScreenshots.find(screenshot => screenshot.id === planDeleteConfirm) ?? null;
  const planFileRef = React.useRef<HTMLInputElement>(null);
  const planActiveRef = React.useRef(tab === "klaviyo" && canKlaviyo);
  planActiveRef.current = tab === "klaviyo" && canKlaviyo;
  const canChangePlan = () => planActiveRef.current && canNow("plan_edit");

  useEffect(() => {
    if (tab !== "klaviyo" || !canFeature("plan_gallery")) setPlanGalleryOpen(false);
    if (tab !== "klaviyo" || !canFeature("plan_image")) setPlanPreviewImg(null);
    if (tab !== "klaviyo" || !canPlanEdit) setPlanDeleteConfirm(null);
  }, [tab, canFeature, canPlanEdit]);

  // Fetch plan screenshots when Klaviyo tab is active
  useEffect(() => {
    if (tab === "klaviyo" && canKlaviyo) {
      const controller = new AbortController();
      const token = localStorage.getItem("tdo_token");
      fetch("/api/klaviyo/plan-screenshots", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: controller.signal,
      })
        .then(r => r.ok ? r.json() : [])
        .then(items => { if (!controller.signal.aborted) setPlanScreenshots(items); })
        .catch(() => {});
      return () => controller.abort();
    }
    if (!canKlaviyo) setPlanScreenshots([]);
  }, [tab, canKlaviyo]);

  async function handlePlanScreenshotUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !canChangePlan()) return;
    setPlanUploading(true);
    try {
      const token = localStorage.getItem("tdo_token");
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/klaviyo/plan-screenshots", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      if (res.ok) {
        const newItem = await res.json();
        if (canChangePlan()) setPlanScreenshots(prev => [newItem, ...prev]);
      }
    } catch { /* ignore */ }
    setPlanUploading(false);
    if (planFileRef.current) planFileRef.current.value = "";
  }

  function handleDeletePlanScreenshot(id: number) {
    if (!canChangePlan()) return;
    setPlanDeleteConfirm(id);
  }
  async function confirmDeletePlanScreenshot() {
    if (planDeleteConfirm === null || planDeleteBusy || !canChangePlan()) return;
    const screenshotId = planDeleteConfirm;
    setPlanDeleteBusy(true);
    try {
      const token = localStorage.getItem("tdo_token");
      await fetch(`/api/klaviyo/plan-screenshots/${screenshotId}`, {
        method: "DELETE",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!canChangePlan()) return;
      setPlanScreenshots(prev => prev.filter(s => s.id !== screenshotId));
      setPlanPreviewImg(null);
      setPlanDeleteConfirm(null);
    } finally {
      setPlanDeleteBusy(false);
    }
  }
  // ── end Plan Screenshots ──────────────────────────────────────────

  const loading = !totalsRaw && totalsFetching;
  const error = totalsError ? "Failed to load Klaviyo data" : null;

  async function handleSync() {
    if (!canNow("sync")) return;
    setSyncResult(null);
    try {
      const res = await syncKlaviyo().unwrap();
      if (res.success && canNow("sync")) {
        setSyncResult(`Sync completed!`);
      }
    } catch (e: any) {
      if (canNow("sync")) setSyncResult(`Sync failed: ${e?.data?.detail || e?.message || "Unknown error"}`);
    }
  }

  function handleRefresh() {
    if (!canNow("refresh")) return;
    refreshRequestRef.current?.unsubscribe();
    refreshRequestRef.current = refreshTotals({ start, end, refresh: true });
  }

  const storeApiBase = "/api/klaviyo/messaging-engagement";

  // WDO data is stored in fixed day-buckets (7/14/30/60/90); snap the selected
  // date range to the nearest bucket so the date filter stays in sync for WDO too.
  const WDO_DAY_PRESETS = [7, 14, 30, 60, 90];
  function wdoDayFromRange(s: string, e: string, presetDays = selectedPresetDays): number {
    if (WDO_DAY_PRESETS.includes(presetDays)) return presetDays;
    const days = Math.max(1, Math.round((new Date(e).getTime() - new Date(s).getTime()) / 86400000));
    return WDO_DAY_PRESETS.reduce(
      (best, p) => (Math.abs(p - days) < Math.abs(best - days) ? p : best),
      WDO_DAY_PRESETS[0],
    );
  }

  async function fetchStorePayload(store: string, s: string, e: string, presetDays = selectedPresetDays): Promise<KlaviyoStorePayload> {
    if (!isCurrentSource(sourceSnapshot)) throw new Error("Email Overview access is unavailable");
    const token = localStorage.getItem("tdo_token");

    const dayBucket = wdoDayFromRange(s, e, presetDays);
    const cacheBust = Date.now();
    const url = store === "tdo"
      ? `/api/klaviyo/messaging-engagement-tdo?start_date=${s}&end_date=${e}&_=${cacheBust}`
      : store === "wdo" || store === "kos" || store === "im"
      ? `${storeApiBase}?store=${store}&day=${dayBucket}&_=${cacheBust}`
      : `${storeApiBase}?store=${store}&start_date=${s}&end_date=${e}&_=${cacheBust}`;
    const res = await fetch(url, { cache: "no-store", headers: token ? { Authorization: `Bearer ${token}` } : {} });

    if (!res.ok) throw new Error((await res.json()).detail || "Failed to load");
    const json = await res.json();
    return {
      ...json,
      rows: json.rows ?? [],
    };
  }

  async function fetchStoreRows(store: string, s: string, e: string, presetDays = selectedPresetDays): Promise<any[]> {
    const payload = await fetchStorePayload(store, s, e, presetDays);
    if (["wdo", "kos", "im"].includes(store)) {
      setStoreSheetMeta(prev => ({ ...prev, [store]: payload }));
    }
    return payload.rows ?? [];
  }

  async function loadAllStores(s: string, e: string) {
    const snapshot = sourceSnapshot;
    if (!isCurrentSource(snapshot)) return;
    const loadId = ++allLoadId.current;
    setAllLoading(true);
    setAllData({});

    const stores = ["tdo", "wdo", "kos", "im"];
    const presetDays = selectedPresetDays;
    const results = await Promise.allSettled(stores.map(async st => {
      try {
        const payload = await fetchStorePayload(st, s, e, presetDays);
        if (isCurrentSource(snapshot) && loadId === allLoadId.current) {
          setAllData(prev => ({ ...prev, [st]: payload.rows }));
          if (["wdo", "kos", "im"].includes(st)) {
            setStoreSheetMeta(prev => ({ ...prev, [st]: payload }));
          }
        }
        return payload;
      } catch (error) {
        if (isCurrentSource(snapshot) && loadId === allLoadId.current) {
          setAllData(prev => ({ ...prev, [st]: null }));
        }
        throw error;
      }
    }));
    if (!isCurrentSource(snapshot) || loadId !== allLoadId.current) return;

    setAllData({
      tdo: results[0].status === "fulfilled" ? results[0].value.rows : null,
      wdo: results[1].status === "fulfilled" ? results[1].value.rows : null,
      kos: results[2].status === "fulfilled" ? results[2].value.rows : null,
      im: results[3].status === "fulfilled" ? results[3].value.rows : null,
    });

    /* "All" fetches four sources at once, so one broken store used to vanish
       into a quietly shorter table. Name the ones that failed — a store
       missing from a combined view is exactly the thing nobody notices. */
    const failures = stores
      .map((st, i) => {
        const r = results[i];
        if (r.status === "rejected") return `${st.toUpperCase()}: ${r.reason?.message || "failed to load"}`;
        const err = (r.value as any)?.error;
        return err ? `${st.toUpperCase()}: ${err}` : null;
      })
      .filter(Boolean);
    setStoreError(failures.length ? failures.join(" · ") : null);
    setStoreSheetMeta(prev => ({
      ...prev,
      ...(results[1].status === "fulfilled" ? { wdo: results[1].value } : {}),
      ...(results[2].status === "fulfilled" ? { kos: results[2].value } : {}),
      ...(results[3].status === "fulfilled" ? { im: results[3].value } : {}),
    }));
    setAllLoading(false);
  }

  async function handleStoreSelect(store: string, startDate?: string, endDate?: string) {
    const snapshot = sourceSnapshot;
    if (!isCurrentSource(snapshot)) return;
    setStoreLoading(true);
    setStoreError(null);
    const s = startDate || start;
    const e = endDate || end;
    try {
      const json = await fetchStorePayload(store, s, e);
      if (!isCurrentSource(snapshot)) return;
      if (["wdo", "kos", "im"].includes(store)) {
        setStoreSheetMeta(prev => ({ ...prev, [store]: json }));
      }
      /* A 200 carrying an `error` is still a failure — the endpoint uses it
         for "this store has no sheet of its own", which is configuration,
         not an outage, and so never throws. Show it. */
      if (json.error) setStoreError(String(json.error));
      setStoreData(json.rows ?? []);
      setStoreDataSource(store);
    } catch (e: any) {
      if (!isCurrentSource(snapshot)) return;
      setStoreError(e.message);
      setStoreData(null);
    } finally {
      if (isCurrentSource(snapshot)) setStoreLoading(false);
    }
  }

  async function handleSyncStore() {
    const snapshot = sourceSnapshot;
    if (!canNow("sync_store") || !isCurrentSource(snapshot) || activeSource === "klaviyo" || activeSource === "all") return;
    setStoreSyncing(true);
    setStoreError(null);
    try {
      const token = localStorage.getItem("tdo_token");
      const url = activeSource === "tdo"
        ? `/api/klaviyo/sync-messaging-engagement-tdo`
        : `/api/klaviyo/sync-messaging-engagement?store=${activeSource}`;
      const res = await fetch(url, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error((await res.json()).detail || "Sync failed");
      if (canNow("sync_store") && isCurrentSource(snapshot)) await handleStoreSelect(activeSource);
    } catch (e: any) {
      if (canNow("sync_store") && isCurrentSource(snapshot)) setStoreError(e.message);
    } finally {
      if (isCurrentSource(snapshot)) setStoreSyncing(false);
    }
  }

  const canEdit = canFeature("sheet_edit");
  const activeStoreMeta = ["wdo", "kos", "im"].includes(activeSource) ? storeSheetMeta[activeSource] : null;
  const activeStoreSheetKey = activeStoreMeta?.sheet_key || KLAVIYO_STORE_SHEET_KEYS[activeSource] || "";
  const customStoreColumns = useMemo(() => {
    if (!activeStoreMeta?.columns?.length) return [];
    return activeStoreMeta.columns.filter((column) => {
      const header = String(column.name || "").trim();
      return Boolean(header) && !KLAVIYO_MESSAGE_BASE_HEADERS.has(normSheetHeader(header));
    });
  }, [activeStoreMeta]);
  const allCustomStoreColumns = useMemo(() => {
    if (activeSource !== "all") return [];
    const byIndex = new Map<number, KlaviyoSheetColumn>();
    for (const store of ["wdo", "kos", "im"]) {
      for (const column of storeSheetMeta[store]?.columns || []) {
        const header = String(column.name || "").trim();
        if (header && !KLAVIYO_MESSAGE_BASE_HEADERS.has(normSheetHeader(header))) {
          byIndex.set(column.col_index, column);
        }
      }
    }
    return Array.from(byIndex.values()).sort((a, b) => a.col_index - b.col_index);
  }, [activeSource, storeSheetMeta]);

  const sheetMenuColumns = activeSource === "all" ? allCustomStoreColumns : ["wdo", "kos", "im"].includes(activeSource) ? customStoreColumns : [];
  const columnMenuDefinitions = [...ALL_COLUMNS.filter(column => !["tdo", "wdo", "kos", "im"].includes(activeSource) || column.key !== "message"), ...sheetMenuColumns.map(column => ({ key: `sheet:${activeSource}:${column.col_index}`, label: column.name || `Column ${column.col_index + 1}` }))];
  const isSheetColumnVisible = (index: number) => !hiddenKlaviyoSheetColumns.includes(`sheet:${activeSource}:${index}`);
  const refreshActiveStoreRows = async () => {
    if (!isCurrentSource(sourceSnapshot)) return;
    if (activeSource === "all") {
      await loadAllStores(start, end);
    } else if (["wdo", "kos", "im"].includes(activeSource)) {
      await handleStoreSelect(activeSource, start, end);
    }
  };

  const addKlaviyoStoreColumn = async (name: string) => {
    const snapshot = sourceSnapshot;
    if (!canNow("sheet_edit") || !isCurrentSource(snapshot) || !activeStoreSheetKey) return;
    setKlaviyoColumnError("");
    await api.templateSheet.forSheet(activeStoreSheetKey).addColumn({ name });
    if (canNow("sheet_edit") && isCurrentSource(snapshot)) await refreshActiveStoreRows();
  };

  const deleteKlaviyoStoreColumn = async (column: KlaviyoSheetColumn) => {
    const snapshot = sourceSnapshot;
    if (!canNow("sheet_edit") || !isCurrentSource(snapshot) || !activeStoreSheetKey || klaviyoDeletingColumnIndex !== null) return;
    const label = column.name || column.letter || `Column ${column.col_index + 1}`;
    if (!window.confirm(`Delete column "${label}" from ${activeSource.toUpperCase()} message log?`)) return;
    if (!canNow("sheet_edit") || !isCurrentSource(snapshot)) return;

    setKlaviyoDeletingColumnIndex(column.col_index);
    setKlaviyoColumnError("");
    try {
      await api.templateSheet.forSheet(activeStoreSheetKey).deleteColumn(column.col_index);
      if (canNow("sheet_edit") && isCurrentSource(snapshot)) await refreshActiveStoreRows();
    } catch (err: any) {
      if (canNow("sheet_edit") && isCurrentSource(snapshot)) setKlaviyoColumnError(err?.message || "Failed to delete column.");
    } finally {
      if (isCurrentSource(snapshot)) setKlaviyoDeletingColumnIndex(null);
    }
  };

  const saveKlaviyoStoreCell = async (sheetKey: string, sheetRow: number, colIndex: number, value: string) => {
    const key = `${sheetKey}:${sheetRow}:${colIndex}`;
    const snapshot = sourceSnapshot;
    if (!canNow("sheet_edit") || !isCurrentSource(snapshot) || !sheetKey || klaviyoSavingCell === key) return;

    setKlaviyoSavingCell(key);
    setKlaviyoColumnError("");
    try {
      await api.templateSheet.forSheet(sheetKey).updateCell({ sheet_row: sheetRow, col_index: colIndex, value });
      if (canNow("sheet_edit") && isCurrentSource(snapshot)) await refreshActiveStoreRows();
    } catch (err: any) {
      if (canNow("sheet_edit") && isCurrentSource(snapshot)) setKlaviyoColumnError(err?.message || "Failed to save cell.");
    } finally {
      if (isCurrentSource(snapshot)) setKlaviyoSavingCell(null);
    }
  };

  const renderKlaviyoCustomCell = (row: any, column: KlaviyoSheetColumn, fallbackStore?: string) => {
    const store = String(row.__store || row.source_store || fallbackStore || activeSource || "").toLowerCase();
    const sheetKey = storeSheetMeta[store]?.sheet_key || KLAVIYO_STORE_SHEET_KEYS[store] || "";
    const sheetRow = Number(row.sheet_row || row._sheet_row);
    const colIndex = Number(column.col_index);
    const value = String(row[`__sheet_col_${colIndex}`] ?? row[column.name] ?? "");
    const editKey = `${sheetKey}:${sheetRow}:${colIndex}`;
    const isSaving = klaviyoSavingCell === editKey;
    const canEditCell = Boolean(canEdit && sheetKey && Number.isFinite(sheetRow) && Number.isFinite(colIndex));

    return (
      <div className="relative">
        <input
          key={`${editKey}:${canEditCell}`}
          defaultValue={value}
          disabled={!canEditCell || isSaving}
          placeholder="-"
          onFocus={() => {
            if (!canEditCell) {
              setKlaviyoColumnError("Cannot edit this row because sheet row metadata is missing. Refresh after backend restart.");
            }
          }}
          onBlur={(event) => {
            const nextValue = event.currentTarget.value;
            if (canEditCell && nextValue !== value) {
              saveKlaviyoStoreCell(sheetKey, sheetRow, colIndex, nextValue);
            }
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
          className="h-8 w-44 rounded-md border border-transparent bg-transparent px-2 text-[11px] text-dark-text2 outline-none placeholder:text-dark-text3/50 hover:border-dark-border focus:border-dark-accent focus:bg-dark-bg3 disabled:cursor-not-allowed disabled:opacity-60"
          title={canEditCell ? "Type and press Enter to save" : "Missing sheet row metadata"}
        />
        {isSaving && <span role="status" className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-accent text-[9px]">Saving…</span>}
      </div>
    );
  };

  function applyPreset(days: number) {
    setSelectedPresetDays(days);
    setStart(daysAgoISO(days));
    setEnd(todayISO());
  }

  function toggleMessageSort(key: MessageSortKey) {
    setMessageSort(prev => {
      if (prev?.key === key) {
        return { key, dir: prev.dir === "desc" ? "asc" : "desc" };
      }
      return { key, dir: "desc" };
    });
  }

  function renderMessageSortHeader(label: string, key: MessageSortKey, align: "left" | "right" | "center" = "center") {
    const isActive = messageSort?.key === key;
    const Icon = !isActive ? ArrowUpDown : messageSort.dir === "desc" ? ArrowDown : ArrowUp;

    return (
      <button
        type="button"
        className={`${PRODUCT_TABLE_HEADER_PILL} select-none hover:bg-indigo-500/20`}
        onClick={() => toggleMessageSort(key)}
        title={`Sort ${label} ${isActive && messageSort.dir === "desc" ? "low to high" : "high to low"}`}
      >
        <span>{label}</span>
        <Icon size={10} className={isActive ? "" : "opacity-50"} />
      </button>
    );
  }

  const sortedStoreData = useMemo(() => {

    const rawData = storeData ?? [];
    const dayBucket = wdoDayFromRange(start, end, selectedPresetDays);
    const dayScopedData = activeSource === "wdo" || activeSource === "kos" || activeSource === "im"
      ? (rawData.some(row => Number(row.day) > 0) ? rawData.filter(row => Number(row.day) === dayBucket) : rawData)
      : rawData;
    const supportsMessageType = activeSource === "tdo" || activeSource === "wdo" || activeSource === "kos" || activeSource === "im";
    const typeFilteredData = supportsMessageType && msgType !== "All"
      ? dayScopedData.filter(row => String(row.type || "").toLowerCase() === msgType.toLowerCase())
      : dayScopedData;

    const data = statusFilter !== "All"
      ? typeFilteredData.filter(row => matchesStatusFilter(row.status || (Number(row.delivered) > 0 ? "Active" : "Draft"), statusFilter))
      : typeFilteredData;

    if (!storeSort) return data;
    return [...data].sort((a, b) => {
      // sent_date_campaign can be "May 31", "Jun 4", or ISO "2026-05-31" — normalize before comparing
      if (storeSort.key === "sent_date_campaign") {
        const aVal = parseSortableDate(a.sent_date_campaign);
        const bVal = parseSortableDate(b.sent_date_campaign);
        return storeSort.dir === "desc" ? bVal.localeCompare(aVal) : aVal.localeCompare(bVal);
      }
      const isStringKey = [
        "email_campaign_name",
        "top_purchased_styles",
        "subject_line",
        "channel",
        "status",
        "scheduled_date",
        "type",
      ].includes(storeSort.key);
      if (isStringKey) {
        const aVal = (a[storeSort.key] ?? "").toString();
        const bVal = (b[storeSort.key] ?? "").toString();
        return storeSort.dir === "desc" ? bVal.localeCompare(aVal) : aVal.localeCompare(bVal);
      } else {
        const getNumericValue = (val: any) => {
          if (val === null || val === undefined) return 0;
          if (typeof val === 'number') return val;
          const str = val.toString().trim().replace('%', '');
          const parsed = parseFloat(str);
          return isNaN(parsed) ? 0 : parsed;
        };
        const aVal = getNumericValue(a[storeSort.key]);
        const bVal = getNumericValue(b[storeSort.key]);
        return storeSort.dir === "desc" ? bVal - aVal : aVal - bVal;
      }
    });
  }, [storeData, storeSort, msgType, activeSource, start, end, selectedPresetDays]);

  /* ── Every name the Klaviyo API already accounts for ────────────────────
     Built from the FULL message set, never from the current page, so the
     de-duplication below cannot change as you page through. Both the
     attribute (group) name and the individual message name go in, because a
     TDO sheet row may be named after either one. */
  const klaviyoNameKeys = useMemo(() => {
    const norm = (v: string | null | undefined) =>
      String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const keys = new Set<string>();
    filteredMessages.forEach(m => {
      const a = norm(m.attribute_name);
      const n = norm(m.message_name);
      if (a) keys.add(a);
      if (n) keys.add(n);
    });
    return keys;
  }, [filteredMessages]);

  const allCombinedRows = useMemo(() => {
    if (activeSource !== "all") return [];
    const norm = (v: string | null | undefined) =>
      String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const dayBucket = wdoDayFromRange(start, end, selectedPresetDays);
    const raw = ["tdo", "wdo", "kos", "im"].flatMap((store) => {
      const storeRows = allData[store] ?? [];
      const dayScoped = storeRows.some((r: any) => Number(r.day) > 0)
        ? storeRows.filter((r: any) => Number(r.day) === dayBucket)
        : storeRows;

      /* ── The double-count ────────────────────────────────────────────
         In "All" the table renders the Klaviyo API rows AND the store
         rows in one body. TDO's feed is a TSV export of the SAME Klaviyo
         account the API sync pulls, so a TDO campaign appeared twice and
         anyone adding up a column got double the real number.

         Dropped by name, and ONLY for TDO. Not by dropping the TDO feed
         wholesale — the TSV can carry campaigns from outside the API
         sync window, and those are real rows worth keeping. And not for
         WDO/KOS/IM: those are different stores with their own sheets, so
         two of them legitimately running a campaign called "NEW ARRIVALS
         2026" are two different sends, not a duplicate. */
      const deduped = store === "tdo"
        ? dayScoped.filter((r: any) => !klaviyoNameKeys.has(norm(r.email_campaign_name)))
        : dayScoped;

      return deduped.map((r: any) => ({ ...r, __store: store }));
    });

    const filtered = raw.filter((r: any) => {
      const matchesType = msgType === "All" || String(r.type || "").toLowerCase() === msgType.toLowerCase();
      const matchesStat = statusFilter === "All" || matchesStatusFilter(r.status || (Number(r.delivered) > 0 ? "Active" : "Draft"), statusFilter);
      const matchesQuery = !debouncedSearch || (r.email_campaign_name || "").toLowerCase().includes(debouncedSearch.toLowerCase());
      return matchesType && matchesStat && matchesQuery;
    });

    if (!messageSort) return filtered;

    return [...filtered].sort((a: any, b: any) => {
      // Sent Date sort — normalize mixed date formats for correct chronological order
      if (messageSort.key === "last_date") {
        const aVal = parseSortableDate(a.sent_date_campaign || a.scheduled_date);
        const bVal = parseSortableDate(b.sent_date_campaign || b.scheduled_date);
        return messageSort.dir === "desc" ? bVal.localeCompare(aVal) : aVal.localeCompare(bVal);
      }
      // Name sort
      if (messageSort.key === "attribute_name") {
        const aVal = (a.email_campaign_name || "").toLowerCase();
        const bVal = (b.email_campaign_name || "").toLowerCase();
        return messageSort.dir === "desc" ? bVal.localeCompare(aVal) : aVal.localeCompare(bVal);
      }
      // Type sort
      if (messageSort.key === "message_type") {
        const aVal = (a.type || "").toLowerCase();
        const bVal = (b.type || "").toLowerCase();
        return messageSort.dir === "desc" ? bVal.localeCompare(aVal) : aVal.localeCompare(bVal);
      }
      // Numeric sorts (delivered, revenue, etc.)
      const numericKeys: Record<string, string> = {
        delivered: "delivered",
        revenue: "revenue_generated",
        open_rate: "open_rate",
        click_rate: "click_rate",
        bounced: "bounced",
        spam: "spam_complaints",
        skipped: "skipped_sends",
      };
      const numKey = numericKeys[messageSort.key] ?? messageSort.key;
      const aNum = parseFloat(String(a[numKey] ?? "0").replace(/[^0-9.-]/g, "")) || 0;
      const bNum = parseFloat(String(b[numKey] ?? "0").replace(/[^0-9.-]/g, "")) || 0;
      return messageSort.dir === "desc" ? bNum - aNum : aNum - bNum;
    });
  }, [activeSource, allLoading, allData, start, end, selectedPresetDays, msgType, statusFilter, debouncedSearch, messageSort, klaviyoNameKeys]);

  /* ── One page, one window ───────────────────────────────────────────────
     In "All" the table body renders TWO lists — the Klaviyo API rows and
     the store-sheet rows — but each used to slice itself by `page`
     independently. So page 1 showed messages[0..20) AND storeRows[0..20):
     forty rows on a page of twenty, while the footer counted only the store
     rows, leaving the Klaviyo rows out of the total entirely. Short pages,
     an undercounted footer, and rows that were unreachable on the last page.

     They are one list now. The Klaviyo rows occupy indices [0, K) of the
     combined sequence and the store rows [K, K + S), and each block takes
     the slice of the shared window that falls inside its own range — so a
     page holds exactly PAGE_SIZE rows across the two blocks, and the footer
     counts every row that can actually be reached. */
  const activeRowsCount = activeSource === "all"
    ? sortedMessages.length + allCombinedRows.length
    : sortedMessages.length;
  const totalPages = Math.max(1, Math.ceil(activeRowsCount / PAGE_SIZE));
  useEffect(() => { setPage(p => Math.min(p, totalPages)); }, [totalPages]);

  /* The store rows sit AFTER the Klaviyo rows in the combined sequence, so
     their window is the shared one shifted back by however many Klaviyo
     rows there are, clamped into their own range. */
  const paginatedAllRows = useMemo(() => {
    if (activeSource !== "all") return [];
    const offset = sortedMessages.length;
    const from = Math.max(0, (page - 1) * PAGE_SIZE - offset);
    const to = Math.max(0, page * PAGE_SIZE - offset);
    return allCombinedRows.slice(from, to);
  }, [allCombinedRows, page, sortedMessages.length, activeSource]);

  // The detailFrom* helpers are recreated each render but only read their arguments, so the memo depends on the data arrays (all memoized above) and the source.
  const detailNavigationRows: DetailRow[] = useMemo(() => activeSource === "all"
    ? [...sortedMessages.map(row => "isGroup" in row && row.isGroup ? detailFromGroup(row as AttributeGroupRow) : detailFromMessage(row as AggregatedMessage)), ...allCombinedRows.map(row => detailFromStoreRow(row, row.__store || "store"))]
    : ["wdo", "kos", "im", "tdo"].includes(activeSource) ? sortedStoreData.map(row => detailFromStoreRow(row, activeSource))
    : sortedMessages.map(row => "isGroup" in row && row.isGroup ? detailFromGroup(row as AttributeGroupRow) : detailFromMessage(row as AggregatedMessage)),
  [activeSource, sortedMessages, allCombinedRows, sortedStoreData]);
  const detailNavigationIndex = detailRow ? detailNavigationRows.findIndex(row => messageDetailKey(row) === messageDetailKey(detailRow)) : -1;
  const navigateDetail = (direction: -1 | 1) => { const index = detailNavigationIndex + direction; if (detailNavigationIndex < 0 || index < 0 || index >= detailNavigationRows.length || !canNow("details")) return; setPage(Math.floor(index / PAGE_SIZE) + 1); setDetailRow(detailNavigationRows[index]); };
  function toggleStoreSort(key: StoreSortKey) {
    setStoreSort(prev => {
      if (prev?.key === key) {
        return { key, dir: prev.dir === "desc" ? "asc" : "desc" };
      }
      return { key, dir: "desc" };
    });
  }

  function renderStoreSortHeader(label: string, key: StoreSortKey, align: "left" | "right" | "center" = "center") {
    const isActive = storeSort?.key === key;
    const Icon = !isActive ? ArrowUpDown : storeSort.dir === "desc" ? ArrowDown : ArrowUp;

    /* Same pill as the Klaviyo table's headers — the store sheets and the
       API table are one dashboard and must not look like two. Labels arrive
       SHOUTED from the call sites ("EMAIL CAMPAIGN NAME"); the pill title-
       cases them so the header row reads as a row of chips rather than a
       wall of capitals. */
    return (
      <button
        type="button"
        className={`${PRODUCT_TABLE_HEADER_PILL} select-none hover:bg-indigo-500/20`}
        onClick={() => toggleStoreSort(key)}
        title={`Sort ${label} ${isActive && storeSort.dir === "desc" ? "low to high" : "high to low"}`}
      >
        <span>{label}</span>
        <Icon size={10} className={isActive ? "" : "opacity-50"} />
      </button>
    );
  }

  const currentSpan = diffDays(start, end);
  const activePreset = PRESETS.find(p => p.days === currentSpan - 1 && end === todayISO());

  /* ── Full-bleed canvas ──────────────────────────────────────────────────
     This is an operational sheet, not an article. It used to sit in
     `p-6 max-w-[1400px]`, which capped a 13-column table at 1400px and left
     a dead grey margin on every monitor wider than that — the exact thing
     the TDO viewport standard forbids. It is now a flex column: a shrink-0
     header that stays put, and ONE scroll region under it, so the page has a
     single vertical scrollbar instead of the page-plus-table pair it had. */
  return (
    <AdjustableColumnsProvider key={activeSource} scope={`klaviyo.${activeSource}`} columns={columnMenuDefinitions.map(column => ({ ...column, width: column.key === "attribute" ? 280 : column.key === "message" ? 240 : 140 }))} order={klaviyoColumnOrder} onOrderChange={setKlaviyoColumnOrder} locked={klaviyoPinnedColumns} disabled={!canFeature("columns")}>
    <PageLoadingBoundary
      skeletonKey="klaviyo"
      tab={tab}
      scope="page"
      name="Klaviyo"
      loading={tab === "klaviyo" ? accountUsageFetching && !accountUsage : tab === "dashboard" && (loading || (activeSource === "all" && allLoading && !Object.values(allData).some(rows => rows !== null)) || (activeSource !== "all" && activeSource !== "klaviyo" && storeLoading && (storeDataSource !== activeSource || !storeData)))}
      error={tab === "klaviyo" ? accountUsageError : Boolean(error || storeError)}
      columns={ALL_COLUMNS.filter(column => isColVisible(column.key)).map(column => ({ ...column, kind: column.key === "status" || column.key === "type" ? "dropdown" as const : "text" as const }))}
    >
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-dark-bg">
      <div className="shrink-0 space-y-3 border-b border-dark-border px-5 pb-3 pt-4">
      {/* Top Bar */}
      {/* The strapline under the title is gone — it repeated what the page's
          own tabs and column headers already say, and it was costing the
          sheet a row of height on every screen. The wrapper div goes with
          it, so the title is a direct flex child and sits on the toolbar's
          own centre line instead of being centred against a two-line block
          that no longer has two lines. */}
      <div className={grouped ? "contents" : "flex flex-col justify-between gap-3 md:flex-row md:items-center"}>
        <MarketingPageTitle><PanelTitle className="text-xs font-bold leading-none">Email Marketing &amp; Klaviyo</PanelTitle></MarketingPageTitle>
        <MarketingToolbar><FilterToolbar
          updatedAt={tab === "dashboard" && totalsRaw ? totalsFetchedAt : tab === "klaviyo" ? accountUsage?.fetched_at : undefined}
          pinned={<PinnedColumnsDropdown
            tabs={SOURCE_OPTIONS}
            selectedTab={activeSource}
            columns={columnMenuDefinitions.filter(column => (column.key.startsWith("sheet:") ? activeSource !== "all" && !hiddenKlaviyoSheetColumns.includes(column.key) : visibleColumns.includes(column.key)))}
            pinned={klaviyoPinnedColumns}
            disabled={!canFeature("columns")}
            onTabChange={source => { setStoreData(null); setStoreError(null); setActiveSource(source); }}
            onToggle={key => {
              if (!canNow("columns")) return;
              setPinsBySource(previous => {
                const current = [...new Set((previous[activeSource] ?? legacyPinnedColumns).filter(Boolean))].slice(0, 2);
                return { ...previous, [activeSource]: current.includes(key) ? current.filter(item => item !== key) : current.length < 2 ? [...current, key] : current };
              });
            }}
            onClear={() => { if (canNow("columns")) setPinsBySource(previous => ({ ...previous, [activeSource]: [] })); }}
          />}
          columns={<FiltersColumnsDropdown config={{
            columns: [...new Set([...klaviyoColumnOrder, ...columnMenuDefinitions.map(column => column.key)])].map(key => columnMenuDefinitions.find(column => column.key === key)).filter((column): column is ColumnConfig => Boolean(column)).map(column => column.label),
            visibleColumns: columnMenuDefinitions.filter(column => column.key.startsWith("sheet:") ? !hiddenKlaviyoSheetColumns.includes(column.key) : visibleColumns.includes(column.key)).map(column => column.label), disabled: !canFeature("columns"),
            onToggleColumn: label => { if (!canNow("columns")) return; const key = columnMenuDefinitions.find(column => column.label === label)?.key; if (!key) return; if (key.startsWith("sheet:")) { setHiddenKlaviyoSheetColumns(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]); return; } setVisibleColumns(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]); },
            onShowAll: () => { setVisibleColumns(ALL_COLUMNS.map(column => column.key)); setHiddenKlaviyoSheetColumns([]); },
            onReset: () => { setVisibleColumns(ALL_COLUMNS.map(column => column.key)); setHiddenKlaviyoSheetColumns([]); setKlaviyoColumnOrder(columnMenuDefinitions.map(column => column.key)); },
            onReorder: (source, target) => { const from = columnMenuDefinitions.find(column => column.label === source)?.key, to = columnMenuDefinitions.find(column => column.label === target)?.key; if (!from || !to) return; const order = [...new Set([...klaviyoColumnOrder, ...columnMenuDefinitions.map(column => column.key)])]; const index = order.indexOf(to); order.splice(order.indexOf(from), 1); order.splice(index, 0, from); setKlaviyoColumnOrder(order); },
            columnOverrides: Object.fromEntries(columnMenuDefinitions.map(column => [column.label, klaviyoColumnOverrides[column.key] || {}])),
            onUpdateOverride: (label, patch) => { const key = columnMenuDefinitions.find(column => column.label === label)?.key; if (key) setKlaviyoColumnOverrides(previous => ({ ...previous, [key]: { ...previous[key], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } })); },
            onDeleteColumn: label => { const key = columnMenuDefinitions.find(column => column.label === label)?.key; if (key?.startsWith("sheet:")) setHiddenKlaviyoSheetColumns(previous => [...new Set([...previous, key])]); else if (key) setVisibleColumns(previous => previous.filter(item => item !== key)); },
            canAddColumn: canEdit && (activeSource === "all" || (["wdo", "kos", "im"].includes(activeSource) && Boolean(activeStoreSheetKey))),
            onAddColumn: () => { if (!canNow("sheet_edit")) return; setSharedColumnStore(["wdo", "kos", "im"].includes(activeSource) ? activeSource : "wdo"); setSharedColumnAppearance({}); setSharedAppearancePicker(null); setSharedColumnName(""); setSharedColumnError(""); setSharedAddColumnOpen(true); },
          }} />}
          {...marketingToolbarDates(start, end, setRange)}
          actions={<>
            {tab === "dashboard" && <button type="button" className="tm-ibtn" onClick={() => setChartsOpen(open => !open)} aria-pressed={chartsOpen}
              aria-label={chartsOpen ? "Hide charts" : "Show charts"} title={chartsOpen ? "Hide charts" : "Show charts"}><BarChart3 size={16} /></button>}
            {canFeature("sync") && <RefreshButton onRefresh={handleSync} refreshing={syncing} label="Sync API" busyLabel="Syncing..." />}
          </>}
          csvExport={logMode === "board" && canOverview
            ? { filename: `klaviyo-${activeSource}.csv`, getData: () => ({ columns: MESSAGE_LOG_CSV_COLUMNS, rows: messageLogCsvRows(detailNavigationRows) }) }
            : { tableIds: [activeSource === "all" || activeSource === "klaviyo" ? "KlaviyoPage-2" : "KlaviyoPage-3"], filename: `klaviyo-${activeSource}.csv` }}
          refresh={{ onRefresh: handleRefresh, refreshing: refreshingTotals, disabled: !canRefresh || totalsFetching }}
        /></MarketingToolbar>
      </div>

      {/* Tabs */}
      {/* The page's tabs, through the shared `TabBar`. */}
      {!inPanel && <TabBar
        tabs={tabs.map(t => ({
          key: t,
          label: t === "dashboard" ? "Overview" : t === "connectionSheet" ? "Connection Sheet" : t === "connections" ? "Connections" : "Klaviyo",
          icon: t === "dashboard" ? Gauge : t === "connectionSheet" ? FileText : t === "connections" ? Building2 : Mail,
        }))}
        value={tab ?? ""}
        onChange={setTab}
      />}
      </div>

      {/* The page's single scroll region. Everything above it is pinned. */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-8 pt-5">
      {syncResult && (
        <div className={`card text-xs py-2 px-3 flex items-center gap-2 border-l-4 ${syncResult.includes("failed")
          ? "border-red-500/50 bg-red-500/5 text-red-300"
          : "border-emerald-500/50 bg-emerald-500/5 text-emerald-300"
          }`}>
          <span>{syncResult}</span>
        </div>
      )}

      {error && (
        <div role="alert" className="card flex items-center justify-between gap-3 border-red-500/30 bg-red-500/5 text-dark-text2 text-xs">
          <span>{error}</span>
          <button type="button" disabled={totalsFetching} onClick={() => void refetchTotals()} className="btn-secondary text-xs">Retry</button>
        </div>
      )}

      {!tab ? <div className="card text-xs text-dark-text3">No Email tabs are available for your account.</div> : tab === "connectionSheet" ? (
        <div className="space-y-4">
          {/* Sub-tabs matching the dashboard source views */}
          <TabBar<ConnectionSheetView> tabs={connectionViews.map(v => ({ key: v.key, label: v.label }))} value={csView ?? "klaviyo"} onChange={setCsView} />
          {!csView && <div className="card text-xs text-dark-text3">No connection views are available for your account.</div>}

          {/* Horizontal connection table — 2 rows: Connection + Updated At */}
          <div className="card overflow-hidden">
            <div className="overflow-auto">
              <ColorableTable id="KlaviyoPage-1"><table className="w-full min-w-max text-xs border-collapse">
                <thead>
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border text-[10px] uppercase tracking-wide text-dark-text3 bg-dark-bg2">
                    <th className="sticky left-0 z-20 w-[140px] min-w-[140px] border-r border-dark-border bg-dark-bg2 px-4 py-3 text-left font-bold align-bottom">
                      Row
                    </th>
                    {(CS_VIEWS.find(v => v.key === csView)?.columns ?? []).map(col => (
                      <th key={col.key} className="w-[210px] min-w-[210px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold align-bottom last:border-r-0">
                        <div className="flex flex-col justify-end min-h-[36px]">
                          <span className="block text-dark-text text-[11px] font-bold tracking-wider" title={col.label}>{col.label}</span>
                          {col.formula ? (
                            <span className="block text-[9px] font-medium text-indigo-300/80 normal-case tracking-normal mt-0.5" title={`Formula: ${col.formula}`}>
                              {col.formula}
                            </span>
                          ) : (
                            <span className="block text-[9px] opacity-0 select-none mt-0.5">&nbsp;</span>
                          )}
                        </div>
                      </th>
                    ))}
                  </KlaviyoColumnRow>
                </thead>
                <tbody>
                  {/* Connection row */}
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border/60 hover:bg-dark-bg3/10 transition-colors">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-4 py-3.5 font-bold text-dark-text align-middle">
                      Connection
                    </td>
                    {(CS_VIEWS.find(v => v.key === csView)?.columns ?? []).map(col => (
                      <td key={col.key} className="w-[210px] min-w-[210px] border-r border-dark-border/50 px-2 py-2 text-dark-text2 align-middle last:border-r-0">
                        <span className="whitespace-pre-line text-[11px] leading-relaxed font-medium text-dark-text2">{col.source}</span>
                      </td>
                    ))}
                  </KlaviyoColumnRow>
                  {/* Updated At row */}
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="hover:bg-dark-bg3/10 transition-colors">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-4 py-3.5 font-bold text-dark-text align-middle">
                      Updated At
                    </td>
                    {(CS_VIEWS.find(v => v.key === csView)?.columns ?? []).map(col => (
                      <td key={col.key} className="w-[210px] min-w-[210px] border-r border-dark-border/50 px-2 py-2 align-middle last:border-r-0">
                        <span className="text-[11px] font-semibold text-emerald-400">
                          {new Date().toLocaleDateString("en-US", { day: "2-digit", month: "short" })}{', '}
                          {new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}
                        </span>
                      </td>
                    ))}
                  </KlaviyoColumnRow>
                </tbody>
              </table></ColorableTable>
            </div>
          </div>
        </div>
      ) : tab === "connections" ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="card border-dark-border hover:border-indigo-500/30 transition-all">
            <div className="flex items-start gap-3 mb-4">
              <div className="w-9 h-9 rounded-lg flex items-center justify-center border bg-indigo-500/10 text-indigo-300 border-indigo-500/20">
                <Mail size={16} />
              </div>
              <div>
                <h4 className="text-xs font-bold text-dark-text">Klaviyo</h4>
                <p className="text-[11px] text-dark-text3">Email marketing API</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 mb-4">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
              <span className="text-[11px] font-semibold text-indigo-300">Available</span>
            </div>
            <p className="text-xs text-dark-text3 mb-4 leading-relaxed">
              Loads Klaviyo API performance plus sheet-backed WDO/KOS campaign message logs for the Email / Klaviyo dashboard.
            </p>
            <div className="mb-4">
              <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
              <div className="flex flex-wrap gap-1.5">
                {["Email / Klaviyo", "WDO message log", "Marketing metrics", "Campaign recommendations"].map(item => (
                  <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">{item}</span>
                ))}
              </div>
            </div>
            <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
              <div className="flex justify-between items-center gap-3">
                <span className="text-dark-text3">Main list env:</span>
                <span className="text-dark-text2 font-semibold text-right">KLAVIYO_MAIN_LIST_ID</span>
              </div>
              <div className="flex justify-between items-center gap-3">
                <span className="text-dark-text3">WDO sheet env:</span>
                <span className="text-dark-text2 font-semibold text-right">WDO_CAMPAIGN_SHEET_URL</span>
              </div>
              <div className="flex justify-between items-center gap-3">
                <span className="text-dark-text3">WDO filter:</span>
                <span className="text-dark-text2 font-semibold text-right">store=wdo, Flow/Campaign</span>
              </div>
              <div className="flex justify-between items-center gap-3">
                <span className="text-dark-text3">Dashboard:</span>
                <span className="text-dark-text2 font-semibold text-right">Email / Klaviyo</span>
              </div>
            </div>
          </div>
          <div className="card border-dark-border hover:border-emerald-500/30 transition-all">
            <div className="flex items-start gap-3 mb-4">
              <div className="w-9 h-9 rounded-lg flex items-center justify-center border bg-emerald-500/10 text-emerald-300 border-emerald-500/20">
                <FileText size={16} />
              </div>
              <div>
                <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                <p className="text-[11px] text-dark-text3">Customer intelligence and WDO campaign source</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 mb-4">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
              <span className="text-[11px] font-semibold text-indigo-300">Available</span>
            </div>
            <p className="text-xs text-dark-text3 mb-4 leading-relaxed">
              Pulls lifecycle customer intelligence rows and WDO/KOS campaign performance rows used by the Klaviyo dashboard.
            </p>
            <div className="mb-4">
              <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
              <div className="flex flex-wrap gap-1.5">
                {["Customer intelligence", "WDO campaign performance", "Email strategy"].map(item => (
                  <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">{item}</span>
                ))}
              </div>
            </div>
            <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
              <div className="flex justify-between items-center gap-3">
                <span className="text-dark-text3">Customer Intel Sheet:</span>
                <a
                  href="https://docs.google.com/spreadsheets/d/1P2qDy2jRnhxNT96ZNgmGSnobwMZRa5l1bEUMvH4WG50/edit?gid=0#gid=0"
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
              <div className="flex justify-between items-center gap-3">
                <span className="text-dark-text3">WDO Campaign Sheet:</span>
                <a
                  href="https://docs.google.com/spreadsheets/d/1y59MJxuJeY-OvobF7p1okmUO73zdfRg3iQABxGP9Bn0/edit?gid=0#gid=0"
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
                <span className="text-dark-text2 font-semibold text-right">WDO_CAMPAIGN_SHEET_URL</span>
              </div>
            </div>
          </div>
        </div>
      ) : tab === "klaviyo" ? (
        <div className="space-y-4">
          {/* Header */}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                <Gauge size={16} />
              </div>
              <div>
                <h3 className="text-xs font-semibold text-dark-text leading-tight">Klaviyo Account Usage</h3>
                <p className="text-[11px] text-dark-text3">What you've used and what's left — synced to the selected date range</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {accountUsage?.fetched_at && (
                <span className="text-[10px] text-dark-text3">
                  Updated {new Date(accountUsage.fetched_at).toLocaleString("en-US", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}
                </span>
              )}
              <button aria-busy={Boolean((accountUsageRefreshing || accountUsageFetching))}
                onClick={() => { if (canNow("account_refresh")) refreshAccountUsage({ start, end }); }}
                disabled={(!canFeature("account_refresh") || accountUsageRefreshing) || Boolean((accountUsageRefreshing || accountUsageFetching))}
                className="btn-primary"
              >
                <RefreshCw size={11} />
                {accountUsageRefreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          {accountUsageFetching && !accountUsage ? null : accountUsageError ? (
            <div role="alert" className="card flex items-center justify-between gap-3 border-red-500/30 bg-red-500/5 text-xs text-dark-text2"><span>Failed to load account usage from the server. Try Refresh, or check that the backend is reachable.</span><button type="button" className="btn-secondary" disabled={accountUsageFetching} onClick={() => void refetchAccountUsage()}>Retry</button></div>
          ) : (
            <>
              {/* Account basis */}
              {accountUsage?.account && (
                <div className="card border-l-2 border-sky-500/40">
                  <div className="flex items-center gap-2 mb-3">
                    <Building2 size={14} className="text-sky-300" />
                    <h4 className="text-xs font-semibold text-dark-text uppercase tracking-wide">Account</h4>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-3">
                    {([
                      ["Organization", accountUsage.account?.contact_information?.organization_name],
                      ["Account ID", accountUsage.account?.id],
                      ["Industry", accountUsage.account?.industry],
                      ["Currency", accountUsage.account?.preferred_currency],
                      ["Timezone", accountUsage.account?.timezone],
                      ["Locale", accountUsage.account?.locale],
                      ["Sender name", accountUsage.account?.contact_information?.default_sender_name],
                      ["Sender email", accountUsage.account?.contact_information?.default_sender_email],
                    ] as [string, unknown][])
                      .filter(([, v]) => v !== undefined && v !== null && v !== "")
                      .map(([k, v]) => (
                        <div key={k}>
                          <div className="text-[10px] uppercase tracking-wide text-dark-text3">{k}</div>
                          <div className="text-xs font-medium text-dark-text truncate" title={String(v)}>{String(v)}</div>
                        </div>
                      ))}
                  </div>
                </div>
              )}
              {accountUsage?.account_error && (
                <div className="card border-amber-500/30 bg-amber-500/5 text-amber-300 text-[11px] py-2 px-3">
                  {accountUsage.account_error}
                </div>
              )}

              {/* ═══════════════════════════════════════════════════════════
                  1) WHAT'S REMAINING — the owner's headline ask. Shows plan
                     caps vs used with the amount LEFT, like Klaviyo → Billing →
                     Overview. Uses the live billing-usage API when the
                     'usage:read' scope is present (exact figures); otherwise
                     falls back to configurable plan caps against synced data so
                     the section always renders. Reflects the current billing
                     month, independent of the date filter (remaining is
                     remaining — it should not zero out for a short window).
                  ═══════════════════════════════════════════════════════════ */}
              {/* {accountUsage?.usage && accountUsage.usage.length > 0 && (
                <>
                  <div className="pt-1">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2">
                        <Gauge size={14} className="text-indigo-300" />
                        <h4 className="text-xs font-semibold text-dark-text uppercase tracking-wide">Plan Usage — What's Remaining</h4>
                      </div>
                      {accountUsage.usage_source === "derived" && (
                        <span
                          className="inline-flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-full bg-dark-bg3 text-dark-text3 border border-dark-border cursor-help"
                          title="Email figures are exact. Active-profile figures are estimated from your synced data until the 'usage:read' scope is enabled on the Klaviyo API key — then they update to Klaviyo's exact billing numbers automatically."
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-dark-text3" /> Estimated
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-dark-text3 mt-1">
                      Your monthly plan quota — resets at the start of each billing month, so it stays the same when you change the date range above.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {accountUsage.usage.map(u => {
                    const pct = u.pct != null ? Math.min(100, u.pct) : null;
                    const barColor = pct == null ? "bg-indigo-500" : pct >= 90 ? "bg-red-500" : pct >= 75 ? "bg-amber-500" : "bg-emerald-500";
                    const ringTint = pct == null ? "text-indigo-300" : pct >= 90 ? "text-red-300" : pct >= 75 ? "text-amber-300" : "text-emerald-300";
                    const fmt = (n: number | null) => n == null ? "—" : n.toLocaleString("en-US");
                    const idl = (u.id || "").toLowerCase();
                    const icon = idl.includes("profile") ? <Users size={15} />
                      : idl.includes("email") ? <Send size={15} />
                      : (idl.includes("mobile") || idl.includes("sms")) ? <Smartphone size={15} />
                      : <Gauge size={15} />;
                    const edge = idl.includes("profile") ? "border-indigo-500/50"
                      : idl.includes("email") ? "border-cyan-500/50"
                      : (idl.includes("mobile") || idl.includes("sms")) ? "border-fuchsia-500/50"
                      : "border-indigo-500/50";
                    const iconBg = idl.includes("profile") ? "bg-indigo-500/10 text-indigo-300"
                      : idl.includes("email") ? "bg-cyan-500/10 text-cyan-300"
                      : (idl.includes("mobile") || idl.includes("sms")) ? "bg-fuchsia-500/10 text-fuchsia-300"
                      : "bg-indigo-500/10 text-indigo-300";
                    const period = [u.period_start, u.period_end]
                      .filter(Boolean)
                      .map(d => new Date(d as string).toLocaleDateString("en-US", { day: "2-digit", month: "short", year: "numeric" }))
                      .join("  →  ");
                    return (
                      <div key={u.id} className={`card border-l-2 ${edge}`}>
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex items-center gap-2">
                            <span className={`w-7 h-7 rounded-lg flex items-center justify-center ${iconBg}`}>{icon}</span>
                            <div>
                              <div className="text-xs font-semibold text-dark-text">{u.label}</div>
                              {u.unit && <div className="text-[10px] text-dark-text3">in {u.unit}</div>}
                            </div>
                          </div>
                          {pct != null && <div className={`text-xs font-bold ${ringTint}`}>{pct}%</div>}
                        </div>
                        <div className="h-2.5 rounded-full bg-dark-bg3 overflow-hidden mb-2">
                          <div className={`h-full ${barColor} rounded-full transition-all`} style={{ width: `${pct ?? 0}%` }} />
                        </div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-dark-text2">
                            <span className="font-semibold text-dark-text">{fmt(u.used)}</span>
                            {u.max != null && <span className="text-dark-text3"> of {fmt(u.max)}</span>}
                          </span>
                          <span className="text-emerald-400 font-semibold">
                            {u.remaining != null ? `${fmt(u.remaining)} left` : (u.max == null ? "no cap" : "")}
                          </span>
                        </div>
                        {period && (
                          <div className="text-[10px] text-dark-text3 mt-2 pt-2 border-t border-dark-border/50">
                            Billing period: {period}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  </div>
                </>
              )} */}

              {/* ═══════════════════════════════════════════════════════════
                  2) USAGE IN SELECTED PERIOD — synced to the top date filter.
                     Pick "last 7 days" and these reflect exactly that window
                     (zero when nothing was sent), which is what the owner asked
                     for. Derived from synced Klaviyo data.
                  ═══════════════════════════════════════════════════════════ */}
              {accountUsage?.derived_usage?.period && (() => {
                const p = accountUsage.derived_usage!.period!;
                const fmtD = (d: string | null) => d ? new Date(d + "T00:00:00").toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "—";
                const windowLabel = (p.start && p.end) ? `${fmtD(p.start)} – ${fmtD(p.end)}` : "selected range";
                const cards = [
                  { icon: <Send size={15} />, label: "Emails Sent", sub: "in this period", display: p.emails_sent.toLocaleString("en-US") },
                  { icon: <UserPlus size={15} />, label: "Net New Subscribers", sub: "in this period", display: `${p.net_new_subscribers > 0 ? "+" : ""}${p.net_new_subscribers.toLocaleString("en-US")}` },
                  { icon: <DollarSign size={15} />, label: "Klaviyo Revenue", sub: "in this period", display: fmtCurrency(p.klaviyo_revenue) },
                  { icon: <Users size={15} />, label: "Active Profiles", sub: "list size at period end", display: p.active_profiles_end.toLocaleString("en-US") },
                ];
                return (
                  <>
                    <div className="pt-1">
                      <div className="flex items-center gap-2">
                        <Activity size={14} className="text-emerald-300" />
                        <h4 className="text-xs font-semibold text-dark-text uppercase tracking-wide">Usage in Selected Period</h4>
                        <span className="text-[10px] text-emerald-300/80 font-medium">{windowLabel}</span>
                      </div>
                      <p className="text-[11px] text-dark-text3 mt-1">
                        Totals for the date range chosen above — change the range (7d / 30d / 90d…) and these update.
                      </p>
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                      {cards.map((m, i) => (
                        <div key={i} className="card border-l-2 border-emerald-500/40">
                          <div className="flex items-center gap-2 mb-2 text-dark-text3">
                            <span className="text-emerald-300">{m.icon}</span>
                            <span className="text-[10px] uppercase tracking-wide">{m.label}</span>
                          </div>
                          <div className="text-xl font-bold text-dark-text leading-none">{m.display}</div>
                          <div className="text-[10px] text-dark-text3 mt-1">{m.sub}</div>
                        </div>
                      ))}
                    </div>
                  </>
                );
              })()}

              {/* ═══════════════════════════════════════════════════════════
                  3) USAGE OVER TIME — emails sent per month with a 3/6/12-month
                     timeframe toggle, mirroring Klaviyo → Billing → Account
                     usage. Overlays list-size growth for context.
                  ═══════════════════════════════════════════════════════════ */}
              {accountUsage?.derived_usage && accountUsage.derived_usage.monthly.length > 0 && (
                <div className="card border-l-2 border-violet-500/40">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
                    <h3 className="text-xs font-semibold">Usage Over Time</h3>
                    <div className="flex items-center gap-1 bg-dark-bg3 rounded-lg p-0.5">
                      {([3, 6, 12] as const).map(m => (
                        <button
                          key={m}
                          onClick={() => setUsageMonths(m)}
                          className={`px-2.5 py-1 text-[11px] rounded-md transition-colors ${usageMonths === m ? "bg-indigo-500 text-white font-medium" : "text-dark-text3 hover:text-dark-text"}`}
                        >
                          {m === 3 ? "3 months" : m === 6 ? "6 months" : "12 months"}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-[11px] text-dark-text3 mb-3">
                    Emails sent each month (bars) and how your list size grew (line).
                  </p>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart
                        data={accountUsage.derived_usage.monthly.slice(-usageMonths).map(mm => ({
                          ...mm,
                          label: new Date(mm.month + "-01").toLocaleDateString("en-US", { month: "short", year: "numeric" }),
                        }))}
                        margin={{ top: 10, right: 8, left: -10, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient id="klavEmailsBar" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#818cf8" stopOpacity={0.95} />
                            <stop offset="100%" stopColor="#6366f1" stopOpacity={0.35} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" vertical={false} />
                        <XAxis dataKey="label" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={{ stroke: "rgb(var(--chart-grid))" }} />
                        <YAxis yAxisId="left" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={[0, "auto"]} tickFormatter={(v) => v >= 1000 ? `${Math.round(v / 1000)}k` : `${v}`} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={["auto", "auto"]} tickFormatter={(v) => Math.round(v).toLocaleString()} />
                        <Tooltip cursor={{ fill: "#ffffff08" }} contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 }} labelStyle={{ color: "rgb(var(--text-secondary))" }} formatter={(value: any, name: any) => [Number(value).toLocaleString("en-US"), name]} />
                        <Legend wrapperStyle={{ fontSize: 10 }} />
                        <Bar yAxisId="left" dataKey="emails_sent" fill="url(#klavEmailsBar)" name="Emails Sent" radius={[4, 4, 0, 0]} maxBarSize={46} />
                        <Line yAxisId="right" type="monotone" dataKey="list_size" stroke="#22d3ee" strokeWidth={2.5} name="List Size" dot={{ r: 2.5, fill: "#22d3ee", strokeWidth: 0 }} activeDot={{ r: 4 }} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* API rate limits */}
              {accountUsage?.rate_limit && (() => {
                const rl = accountUsage.rate_limit!;
                const hdr = rl.headers || {};
                const remaining = hdr["RateLimit-Remaining"] ?? hdr["X-Rate-Limit-Remaining"];
                const tiles = [
                  { icon: <Activity size={15} />, label: "Burst limit", value: `${rl.burst_per_sec}/sec`, tint: "text-amber-300", bg: "bg-amber-500/10", edge: "border-amber-500/50" },
                  { icon: <Clock size={15} />, label: "Steady limit", value: `${rl.steady_per_min}/min`, tint: "text-emerald-300", bg: "bg-emerald-500/10", edge: "border-emerald-500/50" },
                  ...(remaining != null ? [{ icon: <Gauge size={15} />, label: "Calls left (this min)", value: String(remaining), tint: "text-sky-300", bg: "bg-sky-500/10", edge: "border-sky-500/50" }] : []),
                ];
                return (
                  <div className="card border-l-2 border-amber-500/40">
                    <div className="flex items-center gap-2 mb-1">
                      <Activity size={14} className="text-amber-300" />
                      <h4 className="text-xs font-semibold text-dark-text uppercase tracking-wide">API Rate Limits</h4>
                    </div>
                    <p className="text-[11px] text-dark-text3 mb-3">How fast the dashboard may query Klaviyo — well within limits.</p>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                      {tiles.map((t, i) => (
                        <div key={i} className={`rounded-lg bg-dark-bg2 border-l-2 ${t.edge} px-3 py-2.5`}>
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`w-6 h-6 rounded-md flex items-center justify-center ${t.bg} ${t.tint}`}>{t.icon}</span>
                            <span className="text-[10px] uppercase tracking-wide text-dark-text3">{t.label}</span>
                          </div>
                          <div className="text-xs font-bold text-dark-text leading-none">{t.value}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </>
          )}
        </div>
      ) : tab === "dashboard" ? (
        <div className="space-y-4">
          {chartsOpen && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="card">
              <h3 className="text-xs font-semibold mb-3">Revenue & Klaviyo Attribution</h3>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={totals} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                    <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                    <YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={[0, 'auto']} />
                    <Tooltip contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 }} labelStyle={{ color: "rgb(var(--text-secondary))" }} formatter={(value: number) => [`$${value.toFixed(2)}`, undefined]} />
                    <Legend wrapperStyle={{ fontSize: 10 }} />
                    <Bar dataKey="klaviyo_attributed_revenue" fill="#10b981" name="Klaviyo Rev" radius={[3, 3, 0, 0]} opacity={0.8} maxBarSize={40} />
                    <Line type="monotone" dataKey="total_revenue" stroke="#6366f1" strokeWidth={2} name="Total Rev" dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="card">
              <h3 className="text-xs font-semibold mb-3">List Size Growth & Net Subscribers</h3>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                    <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                    <YAxis yAxisId="left" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }}
                      tickLine={false}
                      axisLine={false}
                      domain={[0, maxSubscribersAbs]}
                      tickFormatter={(val) => Math.round(val).toLocaleString()}
                    />
                    <Tooltip
                      contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 }}
                      labelStyle={{ color: "rgb(var(--text-secondary))" }}
                      formatter={(value: any, name: any, props: any) => {
                        if (name === "Net New Subscribers") {
                          const originalVal = props.payload?.net_new_subscribers ?? 0;
                          return [originalVal.toLocaleString(), name];
                        }
                        if (typeof value === "number") {
                          return [value.toLocaleString(), name];
                        }
                        return [value, name];
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 10 }} />
                    <Area yAxisId="left" type="monotone" dataKey="total_list_size" stroke="#06b6d4" fill="#06b6d4" fillOpacity={0.05} strokeWidth={1.5} name="Total List Size" />
                    <Bar yAxisId="right" dataKey="abs_net_new_subscribers" fill="#f59e0b" name="Net New Subscribers" radius={2} maxBarSize={30}>
                      {chartData.map((entry, index) => {
                        const val = entry.net_new_subscribers ?? 0;
                        return (
                          <Cell
                            key={`cell-${index}`}
                            fill={val < 0 ? "#f43f5e" : "#f59e0b"}
                            opacity={val < 0 ? 0.85 : 0.65}
                          />
                        );
                      })}
                    </Bar>
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>}
        <KlaviyoHealth rows={detailNavigationRows} onOpen={setDetailRow}
          search={{ value: msgSearch, onChange: setMsgSearch, placeholder: "Search campaigns and flows…" }}
          toolbar={<>
            <ChoiceMenu label="Source" value={activeSource} options={SOURCE_OPTIONS.map(option => option.value)} onPick={setActiveSource}
              render={value => <span className="tm-srcopt">{SOURCE_OPTIONS.find(option => option.value === value)?.label ?? value}</span>} />
            <ChoiceMenu label="Type" value={msgType} options={TYPE_OPTIONS.map(option => option.value)} onPick={setMsgType}
              render={value => <span className="tm-srcopt">{TYPE_OPTIONS.find(option => option.value === value)?.label ?? value}</span>} />
            <ChoiceMenu label="Status" value={statusFilter} options={STATUS_OPTIONS.map(option => option.value)} onPick={setStatusFilter}
              render={value => <span className="tm-srcopt">{STATUS_OPTIONS.find(option => option.value === value)?.label ?? value}</span>} />
          </>} />
        </div>
      ) : (
        <div className="space-y-3">
          {/* Summary: one slim bar whose arrow shows or hides the two chart cards below it (hidden by default) */}
          <div className="space-y-3">
            <div className="card !px-3 !py-1.5">
              <button
                type="button"
                onClick={() => setChartsHidden(prev => !prev)}
                aria-expanded={!chartsHidden}
                aria-controls="klaviyo-charts"
                title={chartsHidden ? "Show summary charts" : "Hide summary charts"}
                className="group flex w-full items-center gap-2 text-left"
              >
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dark-text3 group-hover:bg-dark-bg2 group-hover:text-dark-text">
                  {chartsHidden ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </span>
                <span className="text-xs font-semibold">Summary</span>
              </button>
            </div>
            {!chartsHidden && (
            <div id="klaviyo-charts" className="grid grid-cols-2 gap-4">
            <div className="card">
              <h3 className="text-xs font-semibold mb-3">Revenue & Klaviyo Attribution</h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={totals} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                    <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                    <YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={[0, 'auto']} />
                    <Tooltip contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 }} labelStyle={{ color: "rgb(var(--text-secondary))" }} formatter={(value: number) => [`$${value.toFixed(2)}`, undefined]} />
                    <Legend wrapperStyle={{ fontSize: 10 }} />
                    <Bar dataKey="klaviyo_attributed_revenue" fill="#10b981" name="Klaviyo Rev" radius={[3, 3, 0, 0]} opacity={0.8} maxBarSize={40} />
                    <Line type="monotone" dataKey="total_revenue" stroke="#6366f1" strokeWidth={2} name="Total Rev" dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="card">
              <h3 className="text-xs font-semibold mb-3">List Size Growth & Net Subscribers</h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                    <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                    <YAxis yAxisId="left" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }}
                      tickLine={false}
                      axisLine={false}
                      domain={[0, maxSubscribersAbs]}
                      tickFormatter={(val) => Math.round(val).toLocaleString()}
                    />
                    <Tooltip
                      contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 }}
                      labelStyle={{ color: "rgb(var(--text-secondary))" }}
                      formatter={(value: any, name: any, props: any) => {
                        if (name === "Net New Subscribers") {
                          const originalVal = props.payload?.net_new_subscribers ?? 0;
                          return [originalVal.toLocaleString(), name];
                        }
                        if (typeof value === "number") {
                          return [value.toLocaleString(), name];
                        }
                        return [value, name];
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 10 }} />
                    <Area yAxisId="left" type="monotone" dataKey="total_list_size" stroke="#06b6d4" fill="#06b6d4" fillOpacity={0.05} strokeWidth={1.5} name="Total List Size" />
                    <Bar yAxisId="right" dataKey="abs_net_new_subscribers" fill="#f59e0b" name="Net New Subscribers" radius={2} maxBarSize={30}>
                      {chartData.map((entry, index) => {
                        const val = entry.net_new_subscribers ?? 0;
                        return (
                          <Cell
                            key={`cell-${index}`}
                            fill={val < 0 ? "#f43f5e" : "#f59e0b"}
                            opacity={val < 0 ? 0.85 : 0.65}
                          />
                        );
                      })}
                    </Bar>
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
            </div>
            )}
          </div>

          {/* Message Performance Log */}
          <div className="card relative space-y-4">
            <div className="relative z-[70] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-xs font-semibold text-dark-text">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                  <MessageSquare size={13} />
                </span>
                Message Performance Log
              </h3>

              <div className="flex items-center gap-2">
                {/* Source filter (default: All).
                    These were native `<select>` elements, which cannot be
                    themed — they rendered as OS grey boxes next to an
                    otherwise dark, pill-based toolbar. FilterPill is the
                    same control with the app's own chrome, and it tints
                    itself with the selected option's tone so an active
                    filter is visible without reading it. */}
                <div className="flex items-center gap-1.5">
                  {(storeLoading || storeSyncing || (activeSource === "all" && allLoading)) && (
                    <span role="status" className="text-[10px] text-dark-text3">Refreshing…</span>
                  )}
                  <FilterPill
                    icon={Building2}
                    label="Source"
                    value={activeSource}
                    options={SOURCE_OPTIONS}
                    onChange={(next) => {
                      setStoreData(null);
                      setStoreError(null);
                      setActiveSource(next);
                    }}
                  />
                </div>
                {activeSource !== "klaviyo" && activeSource !== "all" && canFeature("sync_store") && (
                  <button aria-busy={Boolean(storeSyncing)}
                    onClick={handleSyncStore}
                    disabled={storeSyncing}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white/80 px-2.5 text-[11px] font-bold text-slate-600 shadow-sm transition-colors hover:border-slate-300 hover:text-slate-900 disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:text-dark-text"
                    title="Run sync to fetch latest data"
                  >
                    <RefreshCw size={11} />
                    {storeSyncing ? "Syncing..." : "Sync"}
                  </button>
                )}
                <div className="relative flex items-center">
                  <Search size={12} className="absolute left-2.5 text-slate-400 dark:text-dark-text3" />
                  <input
                    type="text"
                    placeholder="Search messages..."
                    value={msgSearch}
                    onChange={(e) => setMsgSearch(e.target.value)}
                    className="input-field h-9 text-xs w-40 pl-7 pr-7 sm:w-52"
                  />
                  {msgSearch && (
                    <button
                      type="button"
                      onClick={() => setMsgSearch("")}
                      title="Clear search"
                      className="absolute right-2 cursor-pointer rounded p-0.5 text-slate-400 transition-colors hover:text-slate-700 dark:hover:text-dark-text"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>

                {(activeSource === "klaviyo" || activeSource === "all" || activeSource === "tdo" || activeSource === "wdo" || activeSource === "kos" || activeSource === "im") && (

                  <>
                    <FilterPill icon={Mail} label="Type" value={msgType} options={TYPE_OPTIONS} onChange={setMsgType} />
                    <FilterPill icon={Activity} label="Status" value={statusFilter} options={STATUS_OPTIONS} onChange={setStatusFilter} align="right" />
                  </>
                )}
                {canOverview && (
                  <button type="button" aria-pressed={logMode === "classic"}
                    onClick={() => setLogMode(logMode === "board" ? "classic" : "board")}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white/80 px-2.5 text-[11px] font-bold text-slate-600 shadow-sm transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:text-dark-text"
                    title={logMode === "board" ? "Switch to the classic message table" : "Switch to the Sheet & Board view"}
                  >
                    Classic table
                  </button>
                )}

              </div>
            </div>

            {/* The error branch further down is only reachable for a single
                store; "All" and "Klaviyo" render the table instead, so a
                failing source needed its own notice here or it stayed
                invisible. Amber, not red: a store with no sheet configured
                is a setup gap, and the rest of the table is still valid. */}
            {storeError && (activeSource === "all" || activeSource === "klaviyo" || (logMode === "board" && canOverview)) && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <Gauge size={12} className="mt-0.5 shrink-0" />
                <span className="flex-1">{storeError}</span>
                <button type="button" disabled={activeSource === "all" ? allLoading : activeSource === "klaviyo" ? totalsFetching : storeLoading} onClick={() => void (activeSource === "all" ? loadAllStores(start, end) : activeSource === "klaviyo" ? refetchTotals() : handleStoreSelect(activeSource))} className="btn-secondary shrink-0 text-xs">Retry</button>
              </div>
            )}

            {logMode === "board" && canOverview ? (
              <LazyPane label="email checks"><EmailAuditPanel source={activeSource} rows={detailNavigationRows} onOpenMessage={canFeature("details") ? openMessageFromBoard : undefined} /></LazyPane>
            ) : (
            <>
            {/* ─── Klaviyo message table ─────────────────────────────
                Edge to edge. The log sits in a `card`, whose `p-4` was eating
                32px of a sheet that already has to scroll sideways; `-mx-4`
                gives those pixels back to the columns while the header and
                footer keep their gutter. The min-width stops the 13 columns
                from crushing into each other on a laptop — they scroll
                instead, which is readable. */}
            {(activeSource === "klaviyo" || activeSource === "all") ? (
              <div className="card -mx-4 !mt-0 flex max-h-[calc(100vh-230px)] flex-col overflow-hidden p-0">
              <div className="flex-1 overflow-auto [container-type:inline-size]">
              <ColorableTable id="KlaviyoPage-2"><table data-fixed-columns className="w-max min-w-full text-xs table-fixed border-separate border-spacing-0">
                <thead className="sticky top-0 z-[60] bg-dark-bg2">
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border bg-dark-bg2">
                    {isColVisible("attribute") && <th data-col="attribute" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Attribute", "attribute_name", "center")}</th>}
                    {isColVisible("message") && <th data-col="message" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Message", "message_name", "center")}</th>}
                    {isColVisible("type") && <th data-col="type" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Type", "message_type", "center")}</th>}
                    {isColVisible("status") && <th data-col="status" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Status", "status", "center")}</th>}
                    {isColVisible("sent_date") && <th data-col="sent_date" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Sent Date", "last_date", "center")}</th>}
                    {isColVisible("delivered") && <th data-col="delivered" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Delivered", "delivered", "center")}</th>}
                    {isColVisible("open_rate") && <th data-col="open_rate" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Open Rate", "open_rate_pct", "center")}</th>}
                    {isColVisible("click_rate") && <th data-col="click_rate" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Click Rate", "click_rate_pct", "center")}</th>}
                    {isColVisible("unsubscribe_rate") && <th data-col="unsubscribe_rate" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Unsub", "unsubscribe_rate_pct", "center")}</th>}
                    {isColVisible("revenue") && <th data-col="revenue" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Revenue", "revenue_generated", "center")}</th>}
                    {isColVisible("bounced") && <th data-col="bounced" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Bounced", "bounced", "center")}</th>}
                    {isColVisible("spam") && <th data-col="spam" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Spam", "spam_complaints", "center")}</th>}
                    {isColVisible("skipped") && <th data-col="skipped" className="px-3 py-2.5 text-center font-medium">{renderMessageSortHeader("Skipped", "skipped_sends", "center")}</th>}
                  </KlaviyoColumnRow>
                </thead>
                <tbody>
                  {activeRowsCount === 0 ? (
                    <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}>
                      <td colSpan={visibleColumns.length} className="py-8 text-center text-dark-text3 text-xs">
                        No messages found matching criteria
                      </td>
                    </KlaviyoColumnRow>
                  ) : (
                    paginatedMessages.map((row) => {
                      if ("isGroup" in row && row.isGroup) {
                        const isExpanded = canFeature("hierarchy") && !!expandedGroups[row.attribute_name];
                        const childCount = row.messages.length;
                        return (
                          <React.Fragment key={`group-${row.attribute_name}`}>
                            {/* The row opens the modal; the chevron — a real
                                button, so `openDetail`'s interactive-ancestor
                                guard skips it — still expands the group inline.
                                Two different jobs, two different targets. */}
                            <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                              className="border-b border-dark-border/40 bg-dark-bg3/10 cursor-pointer transition-colors duration-150 hover:bg-dark-bg3/30"
                              onClick={(e) => openDetail(e, () => detailFromGroup(row))}
                            >
                              {isColVisible("attribute") && (
                                <td data-col="attribute" className="px-2 py-2 text-center" title={row.attribute_name}>
                                  <div className="mx-auto grid w-[236px] grid-cols-[20px_34px_minmax(0,1fr)] items-center gap-2 text-left">
                                    <button
                                      type="button"
                                      disabled={!canFeature("hierarchy")}
                                      onClick={(e) => { e.stopPropagation(); if (canNow("hierarchy")) setExpandedGroups(prev => ({ ...prev, [row.attribute_name]: !isExpanded })); }}
                                      title={isExpanded ? "Collapse" : `Expand ${childCount} messages`}
                                      className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                                    >
                                      {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                    </button>
                                    <CampaignThumb canPreview={canFeature("image")} store="klaviyo" name={row.attribute_name} directSrc={row.preview_image} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                                    {/* No child count here. The Message column
                                        right next to it already says
                                        "2 messages" — the same number twice in
                                        adjacent columns is just clutter. */}
                                    <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-dark-text">{row.attribute_name}</span>
                                  </div>
                                </td>
                              )}
                              {isColVisible("message") && (
                                <td data-col="message" className="px-2 py-2 text-center max-w-[200px]">
                                  {isColVisible("attribute") ? (
                                    <div className="text-[10px] text-dark-text3 font-medium truncate">{childCount} messages</div>
                                  ) : (
                                    <div className="flex items-center justify-center gap-1.5 font-medium text-dark-text truncate text-[10px]">
                                      {isExpanded ? <ChevronDown size={12} className="text-dark-text3 shrink-0" /> : <ChevronRight size={12} className="text-dark-text3 shrink-0" />}
                                      <span>{row.attribute_name}</span>
                                      <span className="text-dark-text3/60 text-[10px] font-normal">({childCount})</span>
                                    </div>
                                  )}
                                </td>
                              )}
                              {isColVisible("type") && (
                                <td data-col="type" className="px-2 py-2 text-center">
                                  {(() => {
                                    const types = [...new Set(row.messages.map(m => m.message_type))];
                                    return (
                                      <div className="flex flex-wrap items-center justify-center gap-1">
                                        {types.map(t => <TypeChip key={t} type={t} />)}
                                      </div>
                                    );
                                  })()}
                                </td>
                              )}
                              {isColVisible("status") && (
                                <td data-col="status" className="px-2 py-2 text-center">
                                  {(() => {
                                    const isCampaign = row.messages.every(m => String(m.message_type).toLowerCase() === "campaign");
                                    if (isCampaign) {
                                      return <span className="text-[10px] text-dark-text3/60">—</span>;
                                    }
                                    return <StatusChip status="Active" />;
                                  })()}
                                </td>
                              )}
                              {isColVisible("sent_date") && (
                                <td data-col="sent_date" className="px-2 py-2 text-center text-[10px] text-dark-text2 whitespace-nowrap">
                                  {row.messages.every(m => String(m.message_type).toLowerCase() === "campaign") ? formatDisplayDate(row.campaign_send_date || row.last_date) : "—"}
                                </td>
                              )}
                              {isColVisible("delivered") && (
                                <td data-col="delivered" className="px-2 py-2 text-center">
                                  <button disabled={!canFeature("metric_chart")} onClick={(e) => { e.stopPropagation(); setChartMetric({ messageName: row.attribute_name, attributeName: "", dailyData: row.dailyData, view: "delivered" }); }} className="hover:underline hover:text-indigo-300 transition-colors focus:outline-none">
                                    {fmtNumber(row.delivered)}
                                  </button>
                                </td>
                              )}
                              {isColVisible("open_rate") && (
                                <td data-col="open_rate" className="px-2 py-2 text-center font-medium">
                                  <button onClick={(e) => { e.stopPropagation(); row.open_rate_pct !== null && setChartMetric({ messageName: row.attribute_name, attributeName: "", dailyData: row.dailyData, view: "opened" }); }} className="text-indigo-300 hover:text-indigo-100 hover:underline transition-colors focus:outline-none" disabled={!canFeature("metric_chart") || (row.open_rate_pct === null)}>
                                    {row.open_rate_pct !== null ? `${row.open_rate_pct.toFixed(1)}%` : "—"}
                                  </button>
                                  {row.open_rate_pct !== null && <TrendIndicator trend={getMetricTrend(row.dailyData, "open_rate")} />}
                                </td>
                              )}
                              {isColVisible("click_rate") && (
                                <td data-col="click_rate" className="px-2 py-2 text-center font-medium">
                                  <button onClick={(e) => { e.stopPropagation(); row.click_rate_pct !== null && setChartMetric({ messageName: row.attribute_name, attributeName: "", dailyData: row.dailyData, view: "clicked" }); }} className="text-indigo-300 hover:text-indigo-100 hover:underline transition-colors focus:outline-none" disabled={!canFeature("metric_chart") || (row.click_rate_pct === null)}>
                                    {row.click_rate_pct !== null ? `${row.click_rate_pct.toFixed(1)}%` : "—"}
                                  </button>
                                  {row.click_rate_pct !== null && <TrendIndicator trend={getMetricTrend(row.dailyData, "click_rate")} />}
                                </td>
                              )}
                              {isColVisible("unsubscribe_rate") && (<td data-col="unsubscribe_rate" className="px-2 py-2 text-center text-indigo-300/80">{row.unsubscribe_rate_pct !== null ? `${row.unsubscribe_rate_pct.toFixed(2)}%` : "—"}</td>)}
                              {isColVisible("revenue") && (
                                <td data-col="revenue" className="px-2 py-2 text-center font-bold">
                                  <button disabled={!canFeature("metric_chart")} onClick={(e) => { e.stopPropagation(); setChartMetric({ messageName: row.attribute_name, attributeName: "", dailyData: row.dailyData, view: "revenue" }); }} className="text-emerald-400 hover:text-emerald-300 hover:underline transition-colors focus:outline-none">
                                    {fmtCurrency(row.revenue_generated)}
                                  </button>
                                  <TrendIndicator trend={getMetricTrend(row.dailyData, "revenue")} />
                                </td>
                              )}
                              {isColVisible("bounced") && (<td data-col="bounced" className={`py-2 px-2 text-center text-[10px] ${row.bounced > 0 ? "text-red-400 font-bold" : "text-dark-text3/60"}`}>{row.bounced > 0 ? fmtNumber(row.bounced) : "—"}</td>)}
                              {isColVisible("spam") && (<td data-col="spam" className={`py-2 px-2 text-center text-[10px] ${row.spam_complaints > 0 ? "text-orange-400 font-bold" : "text-dark-text3/60"}`}>{row.spam_complaints > 0 ? fmtNumber(row.spam_complaints) : "—"}</td>)}
                              {isColVisible("skipped") && (<td data-col="skipped" className={`py-2 px-2 text-center text-[10px] ${row.skipped_sends > 0 ? "text-yellow-400 font-bold" : "text-dark-text3/60"}`}>{row.skipped_sends > 0 ? fmtNumber(row.skipped_sends) : "—"}</td>)}
                             </KlaviyoColumnRow>
                             {isExpanded && (
                               <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="text-[10px] uppercase tracking-wider text-dark-text3/60 font-bold border-b border-dark-border/20 bg-dark-bg3/20">
                                 {isColVisible("attribute") && <td data-col="attribute" className="px-3 py-1.5 text-center font-semibold text-dark-text3">ATTRIBUTE</td>}
                                 {isColVisible("message") && <td data-col="message" className="px-3 py-1.5 text-center font-semibold text-dark-text3">MESSAGE</td>}
                                 {isColVisible("type") && <td data-col="type" className="px-3 py-1.5 text-center font-semibold text-dark-text3">TYPE</td>}
                                 {isColVisible("status") && <td data-col="status" className="px-3 py-1.5 text-center font-semibold text-dark-text3">STATUS</td>}
                                 {isColVisible("sent_date") && <td data-col="sent_date" className="px-3 py-1.5 text-center font-semibold text-dark-text3">SENT DATE</td>}
                                 {isColVisible("delivered") && <td data-col="delivered" className="px-3 py-1.5 text-center font-semibold text-dark-text3">DELIVERED</td>}
                                 {isColVisible("open_rate") && <td data-col="open_rate" className="px-3 py-1.5 text-center font-semibold text-dark-text3">OPEN %</td>}
                                 {isColVisible("click_rate") && <td data-col="click_rate" className="px-3 py-1.5 text-center font-semibold text-dark-text3">CLICK %</td>}
                                 {isColVisible("unsubscribe_rate") && <td data-col="unsubscribe_rate" className="px-3 py-1.5 text-center font-semibold text-dark-text3">UNSUB %</td>}
                                 {isColVisible("revenue") && <td data-col="revenue" className="px-3 py-1.5 text-center font-semibold text-dark-text3">REVENUE</td>}
                                 {isColVisible("bounced") && <td data-col="bounced" className="px-3 py-1.5 text-center font-semibold text-dark-text3">BOUNCED</td>}
                                 {isColVisible("spam") && <td data-col="spam" className="px-3 py-1.5 text-center font-semibold text-dark-text3">SPAM</td>}
                                 {isColVisible("skipped") && <td data-col="skipped" className="px-3 py-1.5 text-center font-semibold text-dark-text3">SKIPPED</td>}
                               </KlaviyoColumnRow>
                             )}
                             {isExpanded && row.messages.map((child, childIdx) => (
                               <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                                 key={`child-${row.attribute_name}-${child.message_name}-${childIdx}`}
                                 className="cursor-pointer border-b border-dark-border/20 bg-dark-bg2/40 transition-colors duration-150 hover:bg-dark-bg3/40"
                                 onClick={(e) => openDetail(e, () => detailFromMessage(child))}
                               >
                                 {isColVisible("attribute") && (
                                   <td data-col="attribute" className="px-2 py-2 text-center">
                                     <div className="mx-auto grid w-[236px] grid-cols-[20px_34px_minmax(0,1fr)] items-center gap-2 text-left">
                                       <span className="flex h-5 w-5 shrink-0 items-center justify-center text-dark-text3/60">└</span>
                                       <CampaignThumb canPreview={canFeature("image")} store="klaviyo" name={child.message_name} directSrc={child.preview_image} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                                       <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-dark-text2" title={child.attribute_name}>{child.attribute_name}</span>
                                     </div>
                                   </td>
                                 )}
                                 {isColVisible("message") && (
                                   <td data-col="message" className="px-2 py-2 text-center">
                                     <div className={`mx-auto grid w-[236px] items-center gap-2 text-left ${
                                       isColVisible("attribute")
                                         ? "grid-cols-[minmax(0,1fr)]"
                                         : "grid-cols-[14px_34px_minmax(0,1fr)]"
                                     }`}>
                                       {!isColVisible("attribute") && (
                                         <>
                                           <span className="text-center text-[10px] text-dark-text3/60">└</span>
                                       <CampaignThumb canPreview={canFeature("image")} store="klaviyo" name={child.message_name} directSrc={child.preview_image} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                                         </>
                                       )}
                                       <div className="min-w-0">
                                         <div className="text-dark-text2 truncate text-[10px] font-medium" title={child.message_name}>
                                           {child.attribute_name && child.message_name !== child.attribute_name
                                             ? child.message_name.replace(child.attribute_name, "").replace(/^\s*[-–]\s*/, "")
                                             : child.message_name}
                                         </div>
                                         {child.subject_line && (
                                           <div className="text-[10px] text-dark-text3 font-normal truncate max-w-[200px]" title={child.subject_line}>Sub: {child.subject_line}</div>
                                         )}
                                       </div>
                                     </div>
                                   </td>
                                 )}
                                 {isColVisible("type") && (
                                   <td data-col="type" className="px-2 py-2 text-center">
                                     <TypeChip type={child.message_type} />
                                   </td>
                                 )}
                                 {isColVisible("status") && (
                                   <td data-col="status" className="px-2 py-2 text-center">
                                     <StatusChip status={child.status || (child.delivered > 0 ? (child.message_type === "Campaign" ? "Sent" : "Active") : "Draft")} />
                                   </td>
                                 )}
                                 {isColVisible("sent_date") && (
                                   <td data-col="sent_date" className="px-2 py-2 text-center text-[10px] text-dark-text2 whitespace-nowrap">
                                     {String(child.message_type).toLowerCase() === "flow" ? "—" : formatDisplayDate(child.campaign_send_date || child.last_date)}
                                   </td>
                                 )}
                                 {isColVisible("delivered") && (
                                   <td data-col="delivered" className="px-2 py-2 text-center">
                                     <button disabled={!canFeature("metric_chart")} onClick={() => setChartMetric({ messageName: child.message_name, attributeName: child.attribute_name, dailyData: child.dailyData, view: "delivered" })} className="hover:underline hover:text-indigo-300 transition-colors text-dark-text2">
                                       {fmtNumber(child.delivered)}
                                     </button>
                                   </td>
                                 )}
                                 {isColVisible("open_rate") && (
                                   <td data-col="open_rate" className="px-2 py-2 text-center font-medium">
                                     <div className="inline-flex items-center justify-center">
                                       <button onClick={() => child.open_rate_pct !== null && setChartMetric({ messageName: child.message_name, attributeName: child.attribute_name, dailyData: child.dailyData, view: "opened" })} className="text-indigo-300 hover:text-indigo-100 hover:underline transition-colors" disabled={!canFeature("metric_chart") || (child.open_rate_pct === null)}>
                                         {child.open_rate_pct !== null ? `${child.open_rate_pct.toFixed(1)}%` : "—"}
                                       </button>
                                       {child.open_rate_pct !== null && <TrendIndicator trend={getMetricTrend(child.dailyData, "open_rate")} />}
                                     </div>
                                   </td>
                                 )}
                                 {isColVisible("click_rate") && (
                                   <td data-col="click_rate" className="px-2 py-2 text-center font-medium">
                                     <div className="inline-flex items-center justify-center">
                                       <button onClick={() => child.click_rate_pct !== null && setChartMetric({ messageName: child.message_name, attributeName: child.attribute_name, dailyData: child.dailyData, view: "clicked" })} className="text-indigo-300 hover:text-indigo-100 hover:underline transition-colors" disabled={!canFeature("metric_chart") || (child.click_rate_pct === null)}>
                                         {child.click_rate_pct !== null ? `${child.click_rate_pct.toFixed(1)}%` : "—"}
                                       </button>
                                       {child.click_rate_pct !== null && <TrendIndicator trend={getMetricTrend(child.dailyData, "click_rate")} />}
                                     </div>
                                   </td>
                                 )}
                                 {isColVisible("unsubscribe_rate") && (
                                   <td data-col="unsubscribe_rate" className="px-2 py-2 text-center text-indigo-300/80">{child.unsubscribe_rate_pct !== null ? `${child.unsubscribe_rate_pct.toFixed(2)}%` : "—"}</td>
                                 )}
                                 {isColVisible("revenue") && (
                                   <td data-col="revenue" className="px-2 py-2 text-center font-bold">
                                     <div className="inline-flex items-center justify-center">
                                       <button disabled={!canFeature("metric_chart")} onClick={() => setChartMetric({ messageName: child.message_name, attributeName: child.attribute_name, dailyData: child.dailyData, view: "revenue" })} className="text-emerald-400 hover:text-emerald-300 hover:underline transition-colors">
                                         {fmtCurrency(child.revenue_generated)}
                                       </button>
                                       <TrendIndicator trend={getMetricTrend(child.dailyData, "revenue")} />
                                     </div>
                                   </td>
                                 )}
                                 {isColVisible("bounced") && (
                                   <td data-col="bounced" className={`py-2 px-2 text-center text-[10px] ${child.bounced > 0 ? "text-red-400 font-bold" : "text-dark-text3/60"}`}>{child.bounced > 0 ? fmtNumber(child.bounced) : "—"}</td>
                                 )}
                                 {isColVisible("spam") && (
                                   <td data-col="spam" className={`py-2 px-2 text-center text-[10px] ${child.spam_complaints > 0 ? "text-orange-400 font-bold" : "text-dark-text3/60"}`}>{child.spam_complaints > 0 ? fmtNumber(child.spam_complaints) : "—"}</td>
                                 )}
                                 {isColVisible("skipped") && (
                                   <td data-col="skipped" className={`py-2 px-2 text-center text-[10px] ${child.skipped_sends > 0 ? "text-yellow-400 font-bold" : "text-dark-text3/60"}`}>{child.skipped_sends > 0 ? fmtNumber(child.skipped_sends) : "—"}</td>
                                 )}
                               </KlaviyoColumnRow>
                             ))}
                          </React.Fragment>
                        );
                      }
                      const m = row as AggregatedMessage;
                      return (
                        <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                          key={m.message_name + m.attribute_name}
                          className="cursor-pointer border-b border-dark-border/40 transition-colors duration-150 odd:bg-dark-bg3/[0.06] hover:bg-dark-bg3/30"
                          onClick={(e) => openDetail(e, () => detailFromMessage(m))}
                        >
                          {isColVisible("attribute") && (
                            <td data-col="attribute" className="px-2 py-2 text-center" title={m.attribute_name}>
                              <div className="mx-auto grid w-[236px] grid-cols-[20px_34px_minmax(0,1fr)] items-center gap-2 text-left">
                                {/* An empty slot, not a missing one: a single
                                    message has nothing to expand, but its name
                                    must still start on the same x as every
                                    group's name above and below it. */}
                                <span className="h-5 w-5 shrink-0" aria-hidden="true" />
                                <CampaignThumb canPreview={canFeature("image")} store="klaviyo" name={m.attribute_name} directSrc={m.preview_image} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                                <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-dark-text">{m.attribute_name || <span className="font-normal text-dark-text3/60">—</span>}</span>
                              </div>
                            </td>
                          )}
                          {isColVisible("message") && (
                            <td data-col="message" className="px-2 py-2 text-center max-w-[200px]">
                              <div className="text-dark-text2 truncate text-[10px]">
                                {m.attribute_name && m.message_name !== m.attribute_name
                                  ? m.message_name.replace(m.attribute_name, "").replace(/^\s*[-–]\s*/, "")
                                  : m.message_name}
                              </div>
                              {m.subject_line && (
                                <div className="text-[10px] text-dark-text3 font-normal truncate">Sub: {m.subject_line}</div>
                              )}
                            </td>
                          )}
                          {isColVisible("type") && (
                            <td data-col="type" className="px-2 py-2 text-center">
                              <TypeChip type={m.message_type} />
                            </td>
                          )}
                          {isColVisible("status") && (
                            <td data-col="status" className="px-2 py-2 text-center">
                              {String(m.message_type).toLowerCase() === "campaign" ? (
                                <span className="text-[10px] text-dark-text3/60">—</span>
                              ) : (
                                <StatusChip status="Active" />
                              )}
                            </td>
                          )}
                          {isColVisible("sent_date") && (
                            <td data-col="sent_date" className="px-2 py-2 text-center text-[10px] text-dark-text2 whitespace-nowrap">
                              {String(m.message_type).toLowerCase() === "flow" ? "—" : formatDisplayDate(m.campaign_send_date || m.last_date)}
                            </td>
                          )}
                          {isColVisible("delivered") && (
                            <td data-col="delivered" className="px-2 py-2 text-center">
                              <button disabled={!canFeature("metric_chart")}
                                onClick={() => setChartMetric({
                                  messageName: m.message_name,
                                  attributeName: m.attribute_name,
                                  dailyData: m.dailyData,
                                  view: "delivered",
                                })}
                                className="hover:underline hover:text-indigo-300 transition-colors focus:outline-none"
                              >
                                {fmtNumber(m.delivered)}
                              </button>
                            </td>
                          )}
                          {isColVisible("open_rate") && (
                            <td data-col="open_rate" className="px-2 py-2 text-center font-medium">
                              <button
                                onClick={() => m.open_rate_pct !== null && setChartMetric({
                                  messageName: m.message_name,
                                  attributeName: m.attribute_name,
                                  dailyData: m.dailyData,
                                  view: "opened",
                                })}
                                className="text-indigo-300 hover:text-indigo-100 hover:underline transition-colors focus:outline-none"
                                disabled={!canFeature("metric_chart") || (m.open_rate_pct === null)}
                              >
                                {m.open_rate_pct !== null ? `${m.open_rate_pct.toFixed(1)}%` : "—"}
                              </button>
                              {m.open_rate_pct !== null && <TrendIndicator trend={getMetricTrend(m.dailyData, "open_rate")} />}
                            </td>
                          )}
                          {isColVisible("click_rate") && (
                            <td data-col="click_rate" className="px-2 py-2 text-center font-medium">
                              <button
                                onClick={() => m.click_rate_pct !== null && setChartMetric({
                                  messageName: m.message_name,
                                  attributeName: m.attribute_name,
                                  dailyData: m.dailyData,
                                  view: "clicked",
                                })}
                                className="text-indigo-300 hover:text-indigo-100 hover:underline transition-colors focus:outline-none"
                                disabled={!canFeature("metric_chart") || (m.click_rate_pct === null)}
                              >
                                {m.click_rate_pct !== null ? `${m.click_rate_pct.toFixed(1)}%` : "—"}
                              </button>
                              {m.click_rate_pct !== null && <TrendIndicator trend={getMetricTrend(m.dailyData, "click_rate")} />}
                            </td>
                          )}
                          {isColVisible("unsubscribe_rate") && (
                            <td data-col="unsubscribe_rate" className="px-2 py-2 text-center text-indigo-300/80">{m.unsubscribe_rate_pct !== null ? `${m.unsubscribe_rate_pct.toFixed(2)}%` : "—"}</td>
                          )}
                          {isColVisible("revenue") && (
                            <td data-col="revenue" className="px-2 py-2 text-center font-bold">
                              <button disabled={!canFeature("metric_chart")}
                                onClick={() => setChartMetric({
                                  messageName: m.message_name,
                                  attributeName: m.attribute_name,
                                  dailyData: m.dailyData,
                                  view: "revenue",
                                })}
                                className="text-emerald-400 hover:text-emerald-300 hover:underline transition-colors focus:outline-none"
                              >
                                {fmtCurrency(m.revenue_generated)}
                              </button>
                              <TrendIndicator trend={getMetricTrend(m.dailyData, "revenue")} />
                            </td>
                          )}
                          {isColVisible("bounced") && (
                            <td data-col="bounced" className={`py-2 px-2 text-center text-[10px] ${m.bounced > 0 ? "text-red-400 font-bold" : "text-dark-text3/60"}`}>
                              {m.bounced > 0 ? fmtNumber(m.bounced) : "—"}
                            </td>
                          )}
                          {isColVisible("spam") && (
                            <td data-col="spam" className={`py-2 px-2 text-center text-[10px] ${m.spam_complaints > 0 ? "text-orange-400 font-bold" : "text-dark-text3/60"}`}>
                              {m.spam_complaints > 0 ? fmtNumber(m.spam_complaints) : "—"}
                            </td>
                          )}
                          {isColVisible("skipped") && (
                            <td data-col="skipped" className={`py-2 px-2 text-center text-[10px] ${m.skipped_sends > 0 ? "text-yellow-400 font-bold" : "text-dark-text3/60"}`}>
                              {m.skipped_sends > 0 ? fmtNumber(m.skipped_sends) : "—"}
                            </td>
                          )}
                        </KlaviyoColumnRow>
                      );
                    })
                  )}
                  {/* All view: store rows (WDO/KOS/IM) mapped into the same Klaviyo columns — no new headers.
                      Each row expands (like Klaviyo groups) to show its detail panel. */}
                  {activeSource === "all" &&
                    paginatedAllRows.map((r: any, idx: number) => {
                      const rowKey = `store-${idx}-${r.email_campaign_name || ""}`;
                      const isExpanded = canFeature("hierarchy") && !!expandedStoreRows[rowKey];
                      return (
                        <React.Fragment key={rowKey}>
                          <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                            className="cursor-pointer border-b border-dark-border/40 transition-colors duration-150 odd:bg-dark-bg3/[0.06] hover:bg-dark-bg3/30"
                            onClick={(e) => openDetail(e, () => detailFromStoreRow(r, r.__store || "store"))}
                          >
                            {isColVisible("attribute") && (
                              <td data-col="attribute" className="px-2 py-2 text-center" title={r.email_campaign_name}>
                                <div className="mx-auto grid w-[236px] grid-cols-[20px_34px_minmax(0,1fr)] items-center gap-2 text-left">
                                  <button
                                    type="button"
                                    disabled={!canFeature("hierarchy")}
                                    onClick={(e) => { e.stopPropagation(); if (canNow("hierarchy")) setExpandedStoreRows(prev => ({ ...prev, [rowKey]: !isExpanded })); }}
                                    title={isExpanded ? "Collapse" : "Expand detail"}
                                    className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                                  >
                                    {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                  </button>
                                  <CampaignThumb canPreview={canFeature("image")} store={r.__store} name={r.email_campaign_name} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                                  <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-dark-text">{r.email_campaign_name}</span>
                                </div>
                              </td>
                            )}
                            {isColVisible("message") && <td data-col="message" className="px-2 py-2 text-center text-[10px] text-dark-text3/60">—</td>}
                            {isColVisible("type") && (
                              <td data-col="type" className="px-2 py-2 text-center">
                                {r.type ? (
                                  <TypeChip type={r.type} />
                                ) : (
                                  <span className="text-dark-text3/60 text-[10px]">—</span>
                                )}
                              </td>
                            )}
                            {isColVisible("status") && (
                              <td data-col="status" className="px-2 py-2 text-center">
                                {(() => {
                                  const isCampaign = String(r.type || "").toLowerCase() === "campaign";
                                  const statusStr = String(r.status || "");
                                  const isSent = statusStr.toLowerCase().includes("sent");
                                  const isActive = statusStr.toLowerCase().includes("active");
                                  
                                  if (isCampaign && isActive && !isSent) {
                                    return <span className="text-dark-text3/60 text-[10px]">—</span>;
                                  }

                                  return statusStr ? (
                                    <StatusChip status={statusStr} />
                                  ) : (
                                    <span className="text-dark-text3/60 text-[10px]">—</span>
                                  );
                                })()}
                              </td>
                            )}
                            {isColVisible("sent_date") && (
                              <td data-col="sent_date" className="px-2 py-2 text-center text-[10px] text-dark-text2 whitespace-nowrap">
                                {String(r.type || "").toLowerCase() === "flow" ? "—" : formatDisplayDate(r.sent_date_campaign || r.scheduled_date)}
                              </td>
                            )}
                            {isColVisible("delivered") && (
                              <td data-col="delivered" className="px-2 py-2 text-center text-[10px] text-dark-text">
                                {r.delivered != null && r.delivered !== "" && Number(r.delivered) > 0 ? Number(r.delivered).toLocaleString() : "—"}
                              </td>
                            )}
                            {isColVisible("open_rate") && <td data-col="open_rate" className="px-2 py-2 text-center text-[10px] text-dark-text2">{r.open_rate || "—"}</td>}
                            {isColVisible("click_rate") && <td data-col="click_rate" className="px-2 py-2 text-center text-[10px] text-dark-text2">{r.click_rate || "—"}</td>}
                            {isColVisible("unsubscribe_rate") && (
                              <td data-col="unsubscribe_rate" className="px-2 py-2 text-center text-[10px] text-dark-text3">
                                {r.unsubscribe !== null && r.unsubscribe !== undefined && r.unsubscribe !== "" ? r.unsubscribe : "—"}
                              </td>
                            )}
                            {isColVisible("revenue") && <td data-col="revenue" className="px-2 py-2 text-center text-[10px] font-mono text-emerald-400">{fmtCurrency(r.revenue_generated)}</td>}
                            {isColVisible("bounced") && (
                              <td data-col="bounced" className="px-2 py-2 text-center text-[10px] text-dark-text3/60">
                                {r.bounced !== null && r.bounced !== undefined && r.bounced !== "" ? r.bounced : "—"}
                              </td>
                            )}
                            {isColVisible("spam") && (
                              <td data-col="spam" className="px-2 py-2 text-center text-[10px] text-dark-text3/60">
                                {r.spam !== null && r.spam !== undefined && r.spam !== "" ? r.spam : "—"}
                              </td>
                            )}
                            {isColVisible("skipped") && (
                              <td data-col="skipped" className="px-2 py-2 text-center text-[10px] text-dark-text3/60">
                                {r.skipped !== null && r.skipped !== undefined && r.skipped !== "" ? r.skipped : "—"}
                              </td>
                            )}
                          </KlaviyoColumnRow>
                          {isExpanded && (
                            <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}>
                              <td colSpan={visibleColumns.length} className="p-0 border-b border-dark-border/20">
                                <div className="bg-dark-bg2/40 border-l-2 border-indigo-500/30">
                                  <div className="overflow-x-auto">
                                    <table className="w-full text-xs">
                                      <thead>
                                        <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border/20 bg-dark-bg3/20 text-[10px] font-semibold text-dark-text3">
                                          <td className="py-1.5 pl-10 pr-3 text-left font-semibold text-dark-text2" colSpan={2}>Message</td>
                                          <td className="px-2 py-2 text-center">Type</td>
                                          <td className="px-2 py-2 text-center">Status</td>
                                          <td className="px-2 py-2 text-center">Delivered</td>
                                          <td className="px-2 py-2 text-center">Open %</td>
                                          <td className="px-2 py-2 text-center">Click %</td>
                                          <td className="px-2 py-2 text-center">Unsub %</td>
                                          <td className="px-2 py-2 text-center">Revenue</td>
                                          <td className="px-2 py-2 text-center">Bounced</td>
                                          <td className="px-2 py-2 text-center">Spam</td>
                                          <td className="px-2 py-2 text-center">Skipped</td>
                                        </KlaviyoColumnRow>
                                      </thead>
                                      <tbody>
                                        <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border/10 hover:bg-dark-bg3/15 transition-colors">
                                          <td className="px-2 py-2 text-center">
                                            <div className="mx-auto grid w-[120px] grid-cols-[34px_minmax(0,1fr)] items-center gap-2 text-left">
                                              <CampaignThumb canPreview={canFeature("image")} store={r.__store} name={r.email_campaign_name} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                                              <span className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{r.__store}</span>
                                            </div>
                                          </td>
                                          <td className="px-2 py-2 text-center min-w-0 max-w-[220px]">
                                             <div className="min-w-0">
                                               <div className="text-dark-text2 truncate text-[10px] font-medium" title={r.email_campaign_name}>{r.email_campaign_name}</div>
                                               <div className="text-[10px] text-dark-text3 font-normal truncate max-w-[200px]">
                                                 {[
                                                   r.orders_driven !== null && r.orders_driven !== undefined ? `Orders: ${r.orders_driven}` : "",
                                                   r.aov !== null && r.aov !== undefined && r.aov !== "" ? `AOV: ${fmtCurrency(r.aov)}` : "",
                                                   r.spend > 0 ? `Spend: ${fmtCurrency(r.spend)}` : "",
                                                   r.delivery_rate ? `Delivery Rate: ${r.delivery_rate}` : "",
                                                   String(r.type || "").toLowerCase() === "campaign" && r.sent_date_campaign ? `Sent: ${r.sent_date_campaign}` : "",
                                                   r.top_purchased_styles ? `Top Styles: ${r.top_purchased_styles}` : "",
                                                 ].filter(Boolean).join("  •  ") || "—"}
                                               </div>
                                             </div>
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap">
                                            {r.type ? (
                                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${String(r.type).toLowerCase() === "campaign" ? "bg-violet-500/10 text-violet-400" : "bg-cyan-500/10 text-cyan-400"}`}>
                                                {r.type}
                                              </span>
                                            ) : (
                                              <span className="text-dark-text3/60 text-[10px]">—</span>
                                            )}
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap">
                                            {(() => {
                                              const statusStr = String(r.status || "");
                                              const isSent = statusStr.toLowerCase().includes("sent");
                                              const isActive = statusStr.toLowerCase().includes("active");
                                              return statusStr ? (
                                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                                  isActive || isSent
                                                    ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                                    : statusStr.toLowerCase().includes("failed") || statusStr.toLowerCase().includes("draft")
                                                    ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                                                    : "bg-dark-bg3 text-dark-text3 border border-dark-border"
                                                }`}>{statusStr}</span>
                                              ) : (
                                                <span className="text-dark-text3/60 text-[10px]">—</span>
                                              );
                                            })()}
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap text-dark-text2">
                                            {r.delivered != null && r.delivered !== "" && !isNaN(Number(r.delivered)) && Number(r.delivered) > 0 ? Number(r.delivered).toLocaleString() : "—"}
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap font-medium text-indigo-300">{r.open_rate || "—"}</td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap font-medium text-indigo-300">{r.click_rate || "—"}</td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap text-indigo-300/80">
                                            {r.unsubscribe !== null && r.unsubscribe !== undefined && r.unsubscribe !== "" ? r.unsubscribe : "—"}
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap font-bold text-emerald-400">{fmtCurrency(r.revenue_generated)}</td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap text-[10px] text-dark-text3/60">
                                            {r.bounced !== null && r.bounced !== undefined && r.bounced !== "" ? r.bounced : "—"}
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap text-[10px] text-dark-text3/60">
                                            {r.spam !== null && r.spam !== undefined && r.spam !== "" ? r.spam : "—"}
                                          </td>
                                          <td className="px-2 py-2 text-center whitespace-nowrap text-[10px] text-dark-text3/60">
                                            {r.skipped !== null && r.skipped !== undefined && r.skipped !== "" ? r.skipped : "—"}
                                          </td>
                                        </KlaviyoColumnRow>
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </td>
                            </KlaviyoColumnRow>
                          )}
                        </React.Fragment>
                      );
                    })}
                </tbody>
              </table></ColorableTable>
              </div>
              <ProductTablePagination
                page={page}
                totalPages={totalPages}
                pageSize={PAGE_SIZE}
                totalCount={activeRowsCount}
                noun="messages"
                onPageChange={setPage}
              />
            </div>

          ) : storeError ? (
            <div className="text-xs text-red-300 bg-red-500/5 border border-red-500/20 px-3 py-2 rounded">
              {storeError}
            </div>
          ) : storeData && storeData.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center gap-2">
              <Mail size={28} className="text-dark-text3 opacity-40" />
              <p className="text-xs text-dark-text3 italic">No data for {activeSource.toUpperCase()}.</p>
            </div>
          ) : activeSource === "tdo" || activeSource === "wdo" || activeSource === "kos" || activeSource === "im" ? (
            <div className="card -mx-4 overflow-auto p-0 max-h-[calc(100vh-230px)]">
              {klaviyoColumnError && ["wdo", "kos", "im"].includes(activeSource) && (
                <div className="border-b border-red-500/20 bg-red-500/[0.04] px-3 py-2 text-xs text-red-300">
                  {klaviyoColumnError}
                </div>
              )}
              <ColorableTable id="KlaviyoPage-3"><table data-fixed-columns className="w-max min-w-full text-xs table-fixed border-separate border-spacing-0">
                <thead className="sticky top-0 z-[60] bg-dark-bg2">
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border bg-dark-bg2">
                    <th data-col="attribute" className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("EMAIL CAMPAIGN NAME", "email_campaign_name", "center")}</th>

                    <th data-col="type" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("TYPE", "type", "center")}</th>
                    <th data-col="status" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("STATUS", "status", "center")}</th>

                    <th data-col="revenue" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("REVENUE", "revenue_generated", "center")}</th>
                    <th data-col="delivered" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("DELIVERED", "delivered", "center")}</th>
                    <th data-col="open_rate" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("OPEN RATE", "open_rate", "center")}</th>
                    <th data-col="click_rate" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("CLICK RATE", "click_rate", "center")}</th>
                    <th data-col="bounced" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("BOUNCED", "bounced", "center")}</th>
                    <th data-col="skipped" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("SKIPPED", "skipped", "center")}</th>
                    <th data-col="spam" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("SPAM", "spam", "center")}</th>
                    <th data-col="unsubscribe_rate" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("UNSUBSCRIBE", "unsubscribe", "center")}</th>


                    <th data-col="sent_date" className="px-2 py-2.5 text-center font-semibold">{renderStoreSortHeader("SENT DATE", "sent_date_campaign", "center")}</th>
                    {["wdo", "kos", "im"].includes(activeSource) && customStoreColumns.filter(column => isSheetColumnVisible(column.col_index)).map((column) => {
                      const header = column.name || column.letter || `Column ${column.col_index + 1}`;
                      const isDeleting = klaviyoDeletingColumnIndex === column.col_index;
                      return (
                        <DeletableColumnHeader data-col={`sheet:${activeSource}:${column.col_index}`}
                          key={`${column.col_index}-${header}`}
                          column={column}
                          label={header}
                          children={<span className="inline-flex items-center gap-1 rounded px-1" style={klaviyoColumnOverrides[`sheet:${activeSource}:${column.col_index}`]?.color ? { backgroundColor: `${klaviyoColumnOverrides[`sheet:${activeSource}:${column.col_index}`].color}25` } : undefined}>{klaviyoColumnOverrides[`sheet:${activeSource}:${column.col_index}`]?.emoji && <span>{klaviyoColumnOverrides[`sheet:${activeSource}:${column.col_index}`].emoji}</span>}{header}</span>}
                          canDelete={canEdit}
                          isDeleting={isDeleting}
                          deleteDisabled={klaviyoDeletingColumnIndex !== null}
                          onDelete={deleteKlaviyoStoreColumn}
                          className="group px-3 py-2.5 text-center font-medium min-w-[150px]"
                        />
                      );
                    })}
                    {["wdo", "kos", "im"].includes(activeSource) && (
                      <AddColumnHeader
                        key={`columns:${canEdit}:${activeSource}`}
                        canEdit={canEdit}
                        onAdd={addKlaviyoStoreColumn}
                        onError={setKlaviyoColumnError}
                        onStart={() => setKlaviyoColumnError("")}
                        thClassName="px-3 py-1 text-center"
                      />
                    )}
                  </KlaviyoColumnRow>
                </thead>
                <tbody>
                  {(sortedStoreData ?? []).map((r, idx) => (
                    <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                      key={idx}
                      className="cursor-pointer border-b border-dark-border/40 transition-colors duration-150 odd:bg-dark-bg3/[0.06] last:border-b-0 hover:bg-dark-bg3/30"
                      onClick={(e) => openDetail(e, () => detailFromStoreRow(r, activeSource))}
                    >
                      <td data-col="attribute" className="px-2 py-2 text-center" title={r.email_campaign_name}>
                        <div className="mx-auto grid w-[236px] grid-cols-[34px_minmax(0,1fr)] items-center gap-2 text-left">
                          <CampaignThumb canPreview={canFeature("image")} store={activeSource} name={r.email_campaign_name} onHover={handleCampaignThumbHover} onLeave={() => setCampaignHoverPreview(null)} onClick={setEnlargedCampaignImg} />
                          <span className="min-w-0 truncate text-[11px] font-semibold text-dark-text">{r.email_campaign_name}</span>
                        </div>
                      </td>

                      <td data-col="type" className="px-2 py-2 text-center">
                        {r.type ? (
                          <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${String(r.type).toLowerCase() === "campaign" ? "bg-violet-500/10 text-violet-400" : "bg-cyan-500/10 text-cyan-400"}`}>
                            {r.type}
                          </span>
                        ) : (
                          <span className="text-dark-text3/60 text-[10px]">—</span>
                        )}
                      </td>
                      <td data-col="status" className="px-2 py-2 text-center text-dark-text3">
                        {(() => {
                          const isCampaign = String(r.type || "").toLowerCase() === "campaign";
                          const statusStr = String(r.status || "");
                          const isSent = statusStr.toLowerCase().includes("sent");
                          const isActive = statusStr.toLowerCase().includes("active");

                          if (isCampaign && isActive && !isSent) {
                            return <span className="text-dark-text3/60 text-[10px]">—</span>;
                          }

                          return (
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                              isActive || isSent
                                ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                : statusStr.toLowerCase().includes("failed")
                                ? "bg-red-500/10 text-red-300 border border-red-500/20"
                                : "bg-dark-bg3 text-dark-text3 border border-dark-border"
                            }`}>
                              {statusStr || "—"}
                            </span>
                          );
                        })()}
                      </td>

                      <td data-col="revenue" className="px-2 py-2 text-center font-mono text-emerald-400">
                        {fmtCurrency(r.revenue_generated)}
                      </td>
                      <td data-col="delivered" className="px-2 py-2 text-center font-mono text-dark-text">
                        {r.delivered && Number(r.delivered) > 0 ? Number(r.delivered).toLocaleString() : "—"}
                      </td>
                      <td data-col="open_rate" className="px-2 py-2 text-center font-mono text-dark-text2">
                        {r.open_rate || "—"}
                      </td>
                      <td data-col="click_rate" className="px-2 py-2 text-center font-mono text-dark-text2">
                        {r.click_rate || "—"}
                      </td>
                      <td data-col="bounced" className="px-2 py-2 text-center font-mono text-dark-text3">
                        {r.bounced || "0"}
                      </td>
                      <td data-col="skipped" className="px-2 py-2 text-center font-mono text-dark-text3">
                        {r.skipped || "0"}
                      </td>
                      <td data-col="spam" className="px-2 py-2 text-center font-mono text-dark-text3">
                        {r.spam || "0"}
                      </td>
                      <td data-col="unsubscribe_rate" className="px-2 py-2 text-center font-mono text-dark-text3">
                        {r.unsubscribe || "0"}
                      </td>


                      <td data-col="sent_date" className="px-2 py-2 text-center text-dark-text2 font-mono text-[10px] whitespace-nowrap">
                        {String(r.type || "").toLowerCase() === "campaign" ? formatDisplayDate(r.sent_date_campaign) : "—"}
                      </td>
                      {["wdo", "kos", "im"].includes(activeSource) && customStoreColumns.filter(column => isSheetColumnVisible(column.col_index)).map((column) => (
                        <td data-col={`sheet:${activeSource}:${column.col_index}`} key={`${r.sheet_row || idx}-${column.col_index}`} className="px-2 py-2 text-center min-w-[150px] align-top">
                          {renderKlaviyoCustomCell(r, column, activeSource)}
                        </td>
                      ))}
                      {["wdo", "kos", "im"].includes(activeSource) && <td className="px-2 py-2 text-center" />}
                    </KlaviyoColumnRow>
                  ))}
                </tbody>
              </table></ColorableTable>
            </div>
          ) : activeSource === "tdo" ? (
            <div className="card -mx-4 overflow-auto p-0 max-h-[calc(100vh-230px)]">
              <ColorableTable id="KlaviyoPage-4"><table data-fixed-columns className="w-max min-w-full text-xs table-fixed border-separate border-spacing-0">
                <thead className="sticky top-0 z-[60] bg-dark-bg2">
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border bg-dark-bg2">
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("EMAIL CAMPAIGN NAME", "email_campaign_name", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("SUBJECT", "subject_line", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("CHANNEL", "channel", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("STATUS", "status", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("SCHEDULED DATE", "scheduled_date", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("OPEN RATE", "open_rate", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("CLICK RATE", "click_rate", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("CONVERSION RATE", "conversion_rate", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("REVENUE", "revenue_generated", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("ORDERS", "orders_driven", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("AOV", "aov", "center")}</th>
                  </KlaviyoColumnRow>
                </thead>
                <tbody>
                  {(sortedStoreData ?? []).map((r, idx) => (
                    <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                      key={idx}
                      className="cursor-pointer border-b border-dark-border/40 transition-colors duration-150 odd:bg-dark-bg3/[0.06] last:border-b-0 hover:bg-dark-bg3/30"
                      onClick={(e) => openDetail(e, () => detailFromStoreRow(r, activeSource))}
                    >
                      <td className="px-2 py-2 text-center font-semibold text-dark-text truncate max-w-[200px]" title={r.email_campaign_name}>
                        {r.email_campaign_name}
                      </td>
                      <td className="px-2 py-2 text-center text-dark-text3 truncate max-w-[200px]" title={r.subject_line}>
                        {r.subject_line || "—"}
                      </td>
                      <td className="px-2 py-2 text-center text-dark-text3">
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                          r.channel === "Shopify Email"
                            ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                            : r.channel === "Klaviyo Email" || r.channel === "Flow" || r.channel === "Campaign"
                            ? "bg-indigo-500/10 text-indigo-400 border border-indigo-500/20"
                            : "bg-dark-bg3 text-dark-text3 border border-dark-border"
                        }`}>
                          {r.channel}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-center text-dark-text3">
                        {(() => {
                          const isCampaign = String(r.channel || "").toLowerCase() === "campaign" || String(r.type || "").toLowerCase() === "campaign";
                          const statusStr = String(r.status || "");
                          const isSent = statusStr.toLowerCase().includes("sent");
                          const isActive = statusStr.toLowerCase().includes("active");
                          
                          if (isCampaign && isActive && !isSent) {
                            return <span className="text-dark-text3/60 text-[10px]">—</span>;
                          }

                          return statusStr ? (
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                              isActive || isSent
                                ? "bg-emerald-500/10 text-emerald-400"
                                : "bg-dark-bg3 text-dark-text3"
                            }`}>
                              {statusStr}
                            </span>
                          ) : (
                            <span className="text-dark-text3/60 text-[10px]">—</span>
                          );
                        })()}
                      </td>
                      <td className="px-2 py-2 text-center text-dark-text3 font-mono text-[10px]">
                        {r.scheduled_date || "—"}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-dark-text">
                        {r.open_rate || "—"}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-dark-text">
                        {r.click_rate || "—"}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-indigo-300">
                        {r.conversion_rate || "—"}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-emerald-400">
                        {fmtCurrency(r.revenue_generated)}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-dark-text">
                        {r.orders_driven.toLocaleString()}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-indigo-400">
                        {fmtCurrency(r.aov)}
                      </td>
                    </KlaviyoColumnRow>
                  ))}
                </tbody>
              </table></ColorableTable>
            </div>
          ) : (
            <div className="card -mx-4 overflow-auto p-0 max-h-[calc(100vh-230px)]">
              <ColorableTable id="KlaviyoPage-5"><table data-fixed-columns className="w-full text-xs">
                <thead className="sticky top-0 z-[60] bg-dark-bg2">
                  <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns} className="border-b border-dark-border bg-dark-bg2">
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("EMAIL CAMPAIGN NAME", "email_campaign_name", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("REVENUE", "revenue_generated", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("ORDERS", "orders_driven", "center")}</th>
                    <th className="px-3 py-2.5 text-center font-medium">{renderStoreSortHeader("AOV", "aov", "center")}</th>
                  </KlaviyoColumnRow>
                </thead>
                <tbody>
                  {(sortedStoreData ?? []).map((r, idx) => (
                    <KlaviyoColumnRow pinnedKeys={klaviyoPinnedColumns} order={klaviyoColumnOrder} styles={klaviyoColumnOverrides} visibleKeys={visibleColumns}
                      key={idx}
                      className="cursor-pointer border-b border-dark-border/40 transition-colors duration-150 odd:bg-dark-bg3/[0.06] last:border-b-0 hover:bg-dark-bg3/30"
                      onClick={(e) => openDetail(e, () => detailFromStoreRow(r, activeSource))}
                    >
                      <td className="px-2 py-2 text-center font-semibold text-dark-text truncate max-w-[300px]" title={r.email_campaign_name}>
                        {r.email_campaign_name}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-emerald-400">
                        {fmtCurrency(r.revenue_generated)}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-dark-text">
                        {r.orders_driven.toLocaleString()}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-indigo-400">
                        {fmtCurrency(r.aov)}
                      </td>
                    </KlaviyoColumnRow>
                  ))}
                </tbody>
              </table></ColorableTable>
            </div>
          )}
            </>
            )}

            </div>
          </div>
      )}
      </div>

      {canFeature("metric_chart") && chartMetric && (
        <div 
          className="tdo-dialog-scrim fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setChartMetric(null)}
        >
          <div 
            className="bg-dark-bg2 border border-dark-border rounded-xl p-6 w-full max-w-2xl space-y-4 shadow-2xl relative animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <button disabled={!canFeature("metric_chart")}
              onClick={() => setChartMetric(null)}
              className="absolute top-4 right-4 text-dark-text3 hover:text-dark-text hover:bg-dark-bg3 p-1.5 rounded-lg transition-all"
              title="Close modal"
            >
              ✕
            </button>
            
            <div>
              <h3 className="text-xs font-bold text-dark-text">
                {chartMetric.view === "delivered" ? "Delivered" : chartMetric.view === "opened" ? "Opens" : chartMetric.view === "clicked" ? "Clicks" : "Revenue"} History
              </h3>
              <p className="text-[11px] text-dark-text3 mt-0.5 font-medium">
                {chartMetric.messageName}
                {chartMetric.attributeName && ` (${chartMetric.attributeName})`}
              </p>
            </div>

            <div className="bg-dark-bg3/50 rounded-lg px-3 py-2 inline-block">
              <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Total in Period</div>
              <div className={`text-xs font-bold ${chartMetric.view === "delivered" ? "text-indigo-300" : chartMetric.view === "opened" ? "text-purple-400" : chartMetric.view === "clicked" ? "text-cyan-400" : "text-emerald-400"}`}>
                {chartMetric.view === "revenue"
                  ? fmtCurrency(chartMetric.dailyData.reduce((s, d) => s + d.revenue, 0))
                  : fmtNumber(chartMetric.dailyData.reduce((s, d) => s + d[chartMetric.view], 0))
                }
              </div>
            </div>

            <div className="h-64 bg-dark-bg/30 rounded-lg p-2">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartMetric.dailyData} margin={{ top: 20, right: 10, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                  <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} interval="preserveStartEnd" />
                  <YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={45} />
                  <Tooltip
                    contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 8, fontSize: 10 }}
                    labelStyle={{ color: "rgb(var(--text-secondary))" }}
                    formatter={(value: number, name: string) => {
                      if (chartMetric.view === "revenue") return [`$${value.toFixed(2)}`, name];
                      return [fmtNumber(value), name];
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey={chartMetric.view}
                    stroke={
                      chartMetric.view === "delivered" ? "#4f46e5" :
                      chartMetric.view === "opened" ? "#a855f7" :
                      chartMetric.view === "clicked" ? "#22d3ee" : "#10b981"
                    }
                    strokeWidth={2}
                    name={chartMetric.view === "delivered" ? "Delivered" : chartMetric.view === "opened" ? "Opened" : chartMetric.view === "clicked" ? "Clicked" : "Revenue"}
                    dot={{ r: 3 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            
            <div className="flex justify-end pt-2">
              <button disabled={!canFeature("metric_chart")} 
                onClick={() => setChartMetric(null)} 
                className="btn-primary text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {canFeature("image") && campaignHoverPreview && (
        <div
          className="pointer-events-none fixed z-[100] h-56 w-[150px] overflow-hidden rounded-lg bg-dark-bg3 shadow-[0_18px_50px_rgba(2,6,23,0.45)] ring-1 ring-white/15"
          style={{ left: campaignHoverPreview.left, top: campaignHoverPreview.top }}
        >
          <img src={campaignHoverPreview.url} alt="" className="h-full w-full object-cover object-top" />
        </div>
      )}
      {/* Creative preview. The old version dropped a bare `<img>` onto a
          translucent black sheet with no plate behind it, so an email with a
          white or transparent background sat on a muddy rectangle with the
          dashboard bleeding through it — the "very bad background" in the
          brief. `Lightbox` gives it an opaque neutral plate, a real frame, a
          caption bar and an Escape key. */}
      {canFeature("image") && enlargedCampaignImg && (
        /* No subtitle. "Click outside or press Esc to close" was instruction
           text for something every overlay already does, printed on every
           open — the close button's own tooltip says it once, to whoever
           looks for it. */
        <Lightbox src={enlargedCampaignImg} title="Email creative" onClose={() => setEnlargedCampaignImg(null)} />
      )}

      {/* Row detail — Overview / Info / Activity. Folds the department rail
          on open, the same way the Wholesale List's dialogs do. */}
      {sharedAddColumnOpen && <Modal title="Add column" width={440} busy={sharedColumnBusy} formDialog onClose={() => !sharedColumnBusy && setSharedAddColumnOpen(false)}><form className="space-y-4 p-5" onSubmit={async event => { event.preventDefault(); if (sharedColumnBusy || !canNow("sheet_edit")) return; const name = sharedColumnName.trim(); if (!name) return; const snapshot = sourceSnapshot; setSharedColumnBusy(true); setSharedColumnError(""); try {
        const store = activeSource === "all" ? sharedColumnStore : activeSource;
        const sheetKey = storeSheetMeta[store]?.sheet_key || KLAVIYO_STORE_SHEET_KEYS[store];
        if (!sheetKey || !isCurrentSource(snapshot)) return;
        await api.templateSheet.forSheet(sheetKey).addColumn({ name });
        if (!canNow("sheet_edit") || !isCurrentSource(snapshot)) return;
        const payload = await fetchStorePayload(store, start, end);
        if (!canNow("sheet_edit") || !isCurrentSource(snapshot)) return;
        setStoreSheetMeta(previous => ({ ...previous, [store]: payload }));
        const column = (payload.columns || []).find((item: KlaviyoSheetColumn) => item.name?.trim() === name);
        if (column) setKlaviyoColumnOverrides(previous => ({ ...previous, [`sheet:${store}:${column.col_index}`]: sharedColumnAppearance }));
        await refreshActiveStoreRows();
        if (isCurrentSource(snapshot)) {
          setSharedAddColumnOpen(false);
          if (activeSource === "all") { setStoreData(null); setStoreError(null); setActiveSource(store); }
        }
      } catch (error: any) { setSharedColumnError(error?.message || "Could not add column"); } finally { setSharedColumnBusy(false); } }}>{activeSource === "all" && <div className="text-xs font-semibold"><div className="mb-1">Source (opens after adding)</div><CustomDropdown ariaLabel="New column source" className="w-full" value={sharedColumnStore} disabled={sharedColumnBusy} onChange={setSharedColumnStore} options={["wdo", "kos", "im"].map(store => ({ value: store, label: store.toUpperCase() }))} portal matchTriggerWidth /></div>}<label className="block text-xs font-semibold">Column name<input autoFocus required maxLength={120} disabled={sharedColumnBusy} className="input-field mt-1 w-full" value={sharedColumnName} onChange={event => setSharedColumnName(event.target.value)} /></label><div className="space-y-2">
        <div className="text-xs font-semibold">Column appearance</div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-secondary" disabled={sharedColumnBusy} aria-expanded={sharedAppearancePicker === "emoji"} onClick={() => setSharedAppearancePicker(current => current === "emoji" ? null : "emoji")}>{sharedColumnAppearance.emoji || "Choose emoji"}</button>
          <button type="button" className="btn-secondary inline-flex items-center gap-2" disabled={sharedColumnBusy} aria-expanded={sharedAppearancePicker === "color"} onClick={() => setSharedAppearancePicker(current => current === "color" ? null : "color")}><span aria-hidden className="h-4 w-4 rounded border border-dark-border" style={{ backgroundColor: sharedColumnAppearance.color || "transparent" }} />Choose color</button>
          {(sharedColumnAppearance.emoji || sharedColumnAppearance.color) && <button type="button" className="text-xs text-dark-text3" disabled={sharedColumnBusy} onClick={() => { setSharedColumnAppearance({}); setSharedAppearancePicker(null); }}>Clear</button>}
        </div>
        {!sharedColumnBusy && sharedAppearancePicker === "emoji" && <EmojiLibraryPicker height={280} onSelect={emoji => { setSharedColumnAppearance(previous => ({ ...previous, emoji })); setSharedAppearancePicker(null); }} />}
        {!sharedColumnBusy && sharedAppearancePicker === "color" && <DraggableColorPicker value={sharedColumnAppearance.color || "#6366F1"} onChange={color => setSharedColumnAppearance(previous => ({ ...previous, color }))} />}
      </div>{sharedColumnError && <p role="alert" className="text-xs text-red-600">{sharedColumnError}</p>}<div className="flex justify-end gap-2"><button type="button" className="btn-secondary" disabled={sharedColumnBusy} onClick={() => setSharedAddColumnOpen(false)}>Cancel</button><button className="btn-primary" disabled={sharedColumnBusy || !sharedColumnName.trim()}>{sharedColumnBusy ? "Adding..." : "Add column"}</button></div></form></Modal>}
      {canFeature("details") && detailRow && <MessageDetailModal key={messageDetailKey(detailRow)} canEdit={canEdit} selectedTab={detailModalTab} onTabChange={setDetailModalTab} position={detailNavigationIndex + 1 || 1} total={detailNavigationRows.length} onPrevious={detailNavigationIndex > 0 ? () => navigateDetail(-1) : undefined} onNext={detailNavigationIndex >= 0 && detailNavigationIndex < detailNavigationRows.length - 1 ? () => navigateDetail(1) : undefined} row={detailRow} onClose={() => setDetailRow(null)} canUseFeature={canFeature} />}

      {/* ═══════════════════════════════════════════════════════════════
          Plan Screenshots Gallery Modal
      ═══════════════════════════════════════════════════════════════ */}
      {planGalleryOpen && tab === "klaviyo" && canFeature("plan_gallery") && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 z-[90] bg-slate-950/65 backdrop-blur-sm dark:bg-black/60 dark:backdrop-blur-sm" onClick={() => setPlanGalleryOpen(false)} />
          <div className="fixed inset-0 z-[91] flex items-center justify-center p-6" onClick={() => setPlanGalleryOpen(false)}>
            <div
              className="relative w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl overflow-hidden border border-cyan-300/70 bg-white shadow-2xl shadow-cyan-500/10 ring-1 ring-white/55 dark:border-transparent dark:bg-[rgb(var(--surface))] dark:ring-0"
              onClick={e => e.stopPropagation()}
            >
              {/* Gradient border effect */}
              <div className="absolute inset-0 rounded-2xl pointer-events-none" style={{
                padding: "1px",
                background: "linear-gradient(135deg, #06b6d4, #22d3ee, #34d399, #10b981, #06b6d4)",
                WebkitMask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
                WebkitMaskComposite: "xor",
                maskComposite: "exclude",
                borderRadius: "1rem",
              }} />

              {/* Header */}
              <div className="relative flex items-center justify-between gap-3 px-5 py-4 border-b border-cyan-200/60 bg-white/35 dark:border-white/5 dark:bg-transparent">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/20 border border-cyan-500/20">
                    <Images size={16} className="text-cyan-300" />
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-slate-950 dark:text-white">Plan Screenshots</h3>
                    <p className="text-[10px] text-slate-500 dark:text-gray-400">Upload daily plan remaining visuals for the team</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button aria-busy={Boolean(planUploading)}
                    onClick={() => { if (canChangePlan()) planFileRef.current?.click(); }}
                    disabled={planUploading || !canPlanEdit}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-600 to-emerald-600 px-3.5 py-2 text-[11px] font-bold !text-white shadow-lg shadow-cyan-500/20 transition-all hover:from-cyan-500 hover:to-emerald-500 hover:shadow-cyan-500/30 disabled:opacity-50 [&_*]:!text-white"
                  >
                    <Upload size={12} />
                    {planUploading ? "Uploading…" : "Upload"}
                  </button>
                  <button
                    onClick={() => setPlanGalleryOpen(false)}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-white"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {/* Gallery grid */}
              <div className="relative flex-1 overflow-y-auto px-5 py-4 bg-white/20 dark:bg-transparent">
                {planScreenshots.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-500/10 to-emerald-500/10 border border-cyan-500/15">
                      <ImagePlus size={28} className="text-cyan-400/60" />
                    </div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-gray-300">No screenshots yet</p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-gray-500">Upload your first plan screenshot to get started</p>
                    <button
                      disabled={!canPlanEdit || planUploading}
                      onClick={() => { if (canChangePlan()) planFileRef.current?.click(); }}
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-cyan-500/30 bg-cyan-500/5 px-4 py-2 text-[11px] font-semibold text-cyan-300 transition-all hover:border-cyan-400/50 hover:bg-cyan-500/10"
                    >
                      <Upload size={12} /> Choose an image
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {planScreenshots.map(s => (
                      <div
                        key={s.id}
                        className="group relative overflow-hidden rounded-xl border border-slate-200 bg-white transition-all hover:border-cyan-500/30 hover:bg-cyan-50 dark:border-white/5 dark:bg-white/[0.02] dark:hover:bg-cyan-500/[0.03] hover:shadow-lg hover:shadow-cyan-500/5"
                      >
                        <div
                          className="aspect-video overflow-hidden"
                          onClick={() => { if (s.file_exists !== false && !failedPlanImages.has(s.id) && canNow("plan_image") && planActiveRef.current) setPlanPreviewImg(s.file_path); }}
                        >
                          {s.file_exists === false || failedPlanImages.has(s.id) ? (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-md bg-slate-50 px-3 text-center text-slate-600 dark:bg-white/[0.03] dark:text-gray-300" role="status">
                              <ImageOff size={22} className="text-slate-400 dark:text-gray-500" aria-hidden="true" />
                              <span className="text-[11px] font-medium">Image file is missing, please re-upload</span>
                            </div>
                          ) : (
                            <img src={s.file_path} alt={s.filename} className="h-full w-full cursor-pointer object-cover object-top transition-transform duration-300 group-hover:scale-105" loading="lazy" onError={() => setFailedPlanImages(prev => new Set(prev).add(s.id))} />
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                          <div className="min-w-0">
                            <div className="truncate text-[10px] font-semibold text-slate-700 dark:text-gray-300">{s.uploaded_by || "—"}</div>
                            <div className="text-[9px] text-slate-500 dark:text-gray-500">
                              {new Date(s.uploaded_at).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })}
                              {" · "}
                              {new Date(s.uploaded_at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true })}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                            <button
                              disabled={!canFeature("plan_image") || s.file_exists === false || failedPlanImages.has(s.id)}
                              onClick={() => { if (s.file_exists !== false && !failedPlanImages.has(s.id) && canNow("plan_image") && planActiveRef.current) setPlanPreviewImg(s.file_path); }}
                              className="flex h-6 w-6 items-center justify-center rounded-md bg-slate-100 text-slate-500 hover:bg-indigo-100 hover:text-indigo-700 transition-colors dark:bg-white/5 dark:text-gray-400 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300"
                              title="Preview"
                            >
                              <Eye size={11} />
                            </button>
                            <button
                              disabled={!canPlanEdit}
                              onClick={() => handleDeletePlanScreenshot(s.id)}
                              className="flex h-6 w-6 items-center justify-center rounded-md bg-slate-100 text-slate-500 hover:bg-red-100 hover:text-red-700 transition-colors dark:bg-white/5 dark:text-gray-400 dark:hover:bg-red-500/20 dark:hover:text-red-300"
                              title="Delete"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* ═══════════════════════════════════════════════════════════════
          Plan Screenshot Full-Screen Preview
      ═══════════════════════════════════════════════════════════════ */}
      {planPreviewImg && tab === "klaviyo" && canFeature("plan_image") && (
        <Lightbox src={planPreviewImg} title="Plan screenshot" onClose={() => setPlanPreviewImg(null)} />
      )}

      {/* ═══════════════════════════════════════════════════════════════
          Plan Screenshot Delete Confirmation Modal
      ═══════════════════════════════════════════════════════════════ */}
      <ConfirmDialog
        open={planDeleteConfirm !== null && tab === "klaviyo" && canPlanEdit}
        title="Delete screenshot?"
        detail={planDeleteTarget && (
          <>
            This action cannot be undone.{" "}
            <strong className="inline-block max-w-[220px] truncate align-bottom font-bold text-dark-text" title={planDeleteTarget.filename}>
              {planDeleteTarget.filename}
            </strong>{" "}
            will be permanently removed from the plan gallery.
          </>
        )}
        icon={<Trash2 size={18} />}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        busy={planDeleteBusy}
        busyLabel="Deleting…"
        canConfirm={canPlanEdit}
        confirmVariant="solid"
        size="md"
        onCancel={() => { if (!planDeleteBusy) setPlanDeleteConfirm(null); }}
        onConfirm={() => void confirmDeletePlanScreenshot()}
      />
    </div>
    </PageLoadingBoundary>
    </AdjustableColumnsProvider>
  );
}
