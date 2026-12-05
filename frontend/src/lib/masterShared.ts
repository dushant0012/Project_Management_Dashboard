import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { useLocation } from "react-router-dom";
import { request } from "./api";
import { loadUserPreference, saveUserPreference } from "./columnPrefs";
import type { AuditLook } from "./auditLook";
import { fontStack } from "./googleFonts";

/**
 * Master Template shared settings.
 * A Master editor's change on the Master Template screen is saved once for everyone.
 * A person's own later change on another page wins for them until the Master changes again.
 */
export type MasterSharedKey = "products.columns" | "products.columnWidths" | "products.additionalPinnedColumns" | "products.allPageSize" | "master.look" | "audit.look" | "master.filters" | "master.productColumns";
/** Custom dropdown columns the client turned into filters on the Master / Products filter bar (column ids). */
/** products: pill columns shown as a dropdown in the filter row; pills: shown as one-click pill buttons above the table. */
export type MasterFilters = { products?: string[]; pills?: string[]; hidden?: string[] };
type Entry = { value: unknown; updated_at: string };
type Snapshot = { loaded: boolean; canEdit: boolean; canEditAudit?: boolean; values: Partial<Record<MasterSharedKey, Entry>> };

let snapshot: Snapshot = { loaded: false, canEdit: false, values: {} };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = (next: Snapshot) => { snapshot = next; listeners.forEach(listener => listener()); };

export function loadMasterShared(force = false): Promise<void> {
  if (inflight && !force) return inflight;
  inflight = request<{ values: Snapshot["values"]; can_edit: boolean; can_edit_audit?: boolean }>("/master-template/shared")
    .then(data => emit({ loaded: true, canEdit: Boolean(data.can_edit), canEditAudit: Boolean(data.can_edit_audit), values: data.values || {} }))
    .catch(() => emit({ ...snapshot, loaded: true }));
  return inflight;
}

export async function saveMasterShared(key: MasterSharedKey, value: unknown) {
  const saved = await request<{ value: unknown; updated_at: string }>(`/master-template/shared/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify({ value }) });
  emit({ ...snapshot, values: { ...snapshot.values, [key]: { value: saved.value, updated_at: saved.updated_at } } });
}

export function useMasterShared() {
  const state = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => snapshot);
  useEffect(() => { void loadMasterShared(); }, []);
  return state;
}

const basedKey = (key: string) => `${key}.__masterVersion`;

/** Forget this person's own Master-linked layout so the Master one shows again. */
export function useMasterLayoutReset() {
  return useCallback(async (localKeys: MasterSharedKey[]) => {
    localKeys.forEach(key => saveUserPreference(basedKey(key), "reset"));
    try {
      const current = await request<{ value: Record<string, unknown> | null }>("/preferences/products.columns");
      if (current.value) await request("/preferences/products.columns", { method: "PUT", body: JSON.stringify({ value: { ...current.value, masterVersion: "reset" } }) });
    } catch { /* the reload below still shows the Master layout for local settings */ }
    window.location.reload();
  }, []);
}

/**
 * Browser-saved state that follows the Master Template.
 * On the Master screen a Master editor's changes go to everyone; elsewhere they stay personal.
 */
export function useMasterLinkedState<T>(key: MasterSharedKey, initialValue: T, { master = false }: { master?: boolean } = {}): [T, Dispatch<SetStateAction<T>>] {
  const shared = useMasterShared();
  const entry = shared.values[key];
  const [personal, setPersonal] = useState<T>(() => loadUserPreference<T>(key, initialValue));
  const [basedOn, setBasedOn] = useState<string | null>(() => loadUserPreference<string | null>(basedKey(key), null));
  const [masterDraft, setMasterDraft] = useState<{ version: string | undefined; value: T } | null>(null);
  const writesMaster = master && shared.canEdit;
  const useMaster = Boolean(entry) && basedOn !== entry?.updated_at;
  const value = writesMaster && masterDraft && masterDraft.version === entry?.updated_at ? masterDraft.value
    : useMaster ? entry!.value as T : personal;
  const valueRef = useRef(value);
  valueRef.current = value;
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const set = useCallback<Dispatch<SetStateAction<T>>>(next => {
    const resolved = typeof next === "function" ? (next as (previous: T) => T)(valueRef.current) : next;
    // No-op updates (e.g. on mount) must not publish a new Master version, which would reset everyone's own view.
    if (JSON.stringify(resolved) === JSON.stringify(valueRef.current)) return;
    valueRef.current = resolved;
    if (writesMaster) {
      setMasterDraft({ version: entry?.updated_at, value: resolved });
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { void saveMasterShared(key, resolved).catch(error => console.warn("Failed to save Master setting", key, error)); }, 400);
      return;
    }
    setPersonal(resolved);
    saveUserPreference(key, resolved);
    const version = entry?.updated_at ?? null;
    setBasedOn(version);
    saveUserPreference(basedKey(key), version);
  }, [writesMaster, entry?.updated_at, key]);

  return [value, set];
}

/** One tab of the Master product pop-up, as laid out for everyone: its place and whether it shows. The list's order is the tabs' order. */
export type MasterPopupTab = { id: string; place: "tab" | "overview"; hidden: boolean; /** A new name for the tab, for everyone. */ label?: string };
/** The Master product pop-up's own tabs after the Overview, in their standard order. A person only sees the ones they have access to. */
export const MASTER_POPUP_TABS: { id: string; label: string; desc: string }[] = [
  { id: "reachouts", label: "Work", desc: "Work orders and tasks for this product" },
  { id: "products-access", label: "Access", desc: "Who can see and edit Products; admins only" },
  { id: "connected-analytics", label: "Analytics", desc: "The product's sales chart" },
  { id: "shopify-tagging", label: "All Tags", desc: "Shopify tags and Google labels" },
  { id: "product-task-steps", label: "Subtasks", desc: "The product task's subtasks" },
  { id: "product-task-checklist", label: "Checklist", desc: "Simple ticks on the product's task" },
  { id: "product-task-files", label: "Files & Sheets", desc: "Google Sheets, Docs, Drive and links" },
  { id: "product-task-activity", label: "Activity", desc: "Comments and changes" },
  { id: "order-source-action-queue", label: "Action Queue", desc: "Orders from ShipStation Exceptions" },
  { id: "order-source-risky-orders", label: "Risky Orders", desc: "Orders from Risky Orders" },
  { id: "order-source-pre-orders", label: "Pre-orders", desc: "Orders from the Pre-order dashboard" },
  { id: "order-source-shipping-cost", label: "Shipping Cost", desc: "Orders from Shipping Cost Control" },
];
/** Parts of the product pop-up's Overview that can be switched off for everyone. */
export const MASTER_POPUP_PARTS = [
  { key: "chart", label: "Sales chart", hint: "The chart at the top of the Overview" },
  { key: "variants", label: "Variants table", hint: "Sizes and colours with their stock" },
  { key: "notes", label: "Notes", hint: "The notes card" },
] as const;
export type MasterPopupPart = typeof MASTER_POPUP_PARTS[number]["key"];
/** A saved layout over the standard list: the saved order first, tabs it doesn't know yet after, ids that no longer exist dropped. */
export function masterPopupTabs(saved?: MasterPopupTab[]): MasterPopupTab[] {
  const known = (saved || []).filter(tab => MASTER_POPUP_TABS.some(item => item.id === tab.id));
  return [...known, ...MASTER_POPUP_TABS.filter(item => !known.some(tab => tab.id === item.id)).map(item => ({ id: item.id, place: "tab" as const, hidden: false }))];
}

/** Where the Master's layout puts a pop-up's tab: matched by id, else by its name (other pages name the same tab differently inside). Null = the Master has no say. */
export function masterPopupTabFor(layout: MasterPopupTab[] | undefined, id: string, label?: string) {
  if (!layout?.length) return null;
  let index = layout.findIndex(item => item.id === id);
  if (index < 0 && label) {
    const name = label.trim().toLowerCase();
    const known = MASTER_POPUP_TABS.find(item => item.label.toLowerCase() === name);
    index = known ? layout.findIndex(item => item.id === known.id) : -1;
  }
  return index < 0 ? null : { index, hidden: layout[index].hidden, place: layout[index].place };
}
/** A pop-up's tab list in the Master's layout: hidden tabs dropped; the tabs the Master lays out swap places among themselves into its order; the rest stay put. */
export function applyMasterPopupTabs<T>(tabs: T[], layout: MasterPopupTab[] | undefined, idOf: (tab: T) => string, labelOf: (tab: T) => string | undefined): T[] {
  if (!layout?.length) return tabs;
  const at = (tab: T) => masterPopupTabFor(layout, idOf(tab), labelOf(tab));
  const shown = tabs.filter(tab => !at(tab)?.hidden);
  const shared = shown.filter(tab => at(tab));
  const ordered = [...shared].sort((a, b) => at(a)!.index - at(b)!.index);
  return shown.map(tab => at(tab) ? ordered[shared.indexOf(tab)] : tab);
}

/** Master "design": set on Master Template, applied to every page linked to the Master. */
export type Size3 = "sm" | "md" | "lg";
export type Size4 = Size3 | "xl";
export type MasterLook = {
  headerColor?: string;
  headerSize?: Size4;
  headerCase?: "upper" | "normal";
  fontSize?: Size4;
  /** A font from the library in googleFonts.ts for the tables and filters; unset = the app's own font. */
  fontFamily?: string;
  /** A different font for the column headers; unset = the same as the table. */
  headerFont?: string;
  /** Text weight; "auto" (default) leaves each page's own. */
  headerWeight?: "auto" | "400" | "500" | "600" | "700";
  rowWeight?: "auto" | "400" | "500" | "600";
  /** Space between the header letters. */
  headerSpacing?: "tight" | "normal" | "wide";
  /** Header words in their own colour instead of the header colour. */
  headerTextColor?: string;
  /** The plain words and numbers in the rows; coloured tags keep their colour. */
  rowTextColor?: string;
  rowHeight?: "compact" | "normal" | "comfortable";
  stripes?: boolean;
  gridLines?: boolean;
  filterHeight?: Size3;
  filterText?: Size3;
  buttonColor?: string;
  /** Header pills: tinted (default), filled with the colour, or text only. */
  headerStyle?: "soft" | "solid" | "plain";
  /** Stripe shade; only used while `stripes` is on. */
  stripeStyle?: "light" | "strong" | "tint";
  /** Tint the row under the mouse. */
  hover?: boolean;
  /** Equal-width digits so numbers line up down a column. */
  tabular?: boolean;
  /** Corner shape of filters and buttons. */
  corners?: "square" | "rounded" | "pill";
  buttonStyle?: "solid" | "soft" | "outline";
  /** Where a record's pop-up opens on Master pages. */
  popup?: "center" | "side" | "full";
  /** The Master product pop-up's tabs for everyone: order, hidden ones, and ones shown inside the Overview. Unset = the standard tabs. */
  popupTabs?: MasterPopupTab[];
  /** Overview parts switched off for everyone (false = hidden). */
  popupParts?: Partial<Record<MasterPopupPart, boolean>>;
  /** Linked page paths the client switched off. */
  excludedPages?: string[];
};

/** Pages on the Master list (not Audit or Task). Paths match the start of the URL. */
export const MASTER_LINKED_PAGES: { path: string; label: string }[] = [
  { path: "/master-template-1", label: "Master Template" },
  { path: "/products", label: "Products" },
  { path: "/customer-master", label: "W List" },
  { path: "/collection", label: "Collection" },
  { path: "/alt-tag", label: "Alt tag" },
  { path: "/reviews", label: "Reviews" },
  { path: "/vendor-list", label: "Vendor List" },
  { path: "/listing", label: "Listing" },
  { path: "/inventory-update", label: "Inventory Update" },
  { path: "/dropship-checker", label: "Dropship Checker" },
  { path: "/viktor-logs", label: "Viktor Logs" },
  { path: "/stylehub", label: "Pic Bank" },
  { path: "/preorder-dashboard", label: "Preorder" },
  { path: "/risky-orders", label: "Risky Orders" },
  { path: "/shipping-cost-control", label: "Shipping Cost Control" },
  { path: "/returns", label: "Returns" },
  { path: "/product-errors", label: "Listing Maintenance" },
  { path: "/vendor-tracker", label: "Vendor Tracker" },
  { path: "/warehouse", label: "Warehouse" },
  { path: "/inventory/oos", label: "Inventory › OOS" },
  { path: "/inventory/wholesale-oos", label: "Wholesale OOS" },
  { path: "/ecommerce-management/d/discounts", label: "Discount Sheet" },
  { path: "/ecommerce-management/d/size_chart", label: "Size Chart" },
  { path: "/ecommerce-management", label: "Ecommerce Dashboard" },
  { path: "/klaviyo", label: "Email / Klaviyo" },
  { path: "/custom-sheet", label: "Custom Sheets" },
  { path: "/custom-page", label: "Custom template pages" },
  { path: "/template-sheet", label: "Template Sheet" },
  { path: "/tdo-sop", label: "Employee Productivity" },
  { path: "/bot-management", label: "Bot Management" },
  { path: "/dispatch-board", label: "Dispatch Board" },
  { path: "/chargeback-risk", label: "Chargeback Risk" },
  { path: "/orders/chargeback-risk", label: "Orders › Chargeback Risk" },
];
/** Audit tabs that live inside Master pages keep their own look. */
const AUDIT_TABS = new Set(["productFeedAudit", "listing_health"]);

export function masterLinkedPage(pathname: string, search = "") {
  const tab = new URLSearchParams(search).get("tab");
  if (tab && AUDIT_TABS.has(tab)) return null;
  // Longest match first, so "/ecommerce-management/d/discounts" wins over "/ecommerce-management".
  return [...MASTER_LINKED_PAGES].sort((a, b) => b.path.length - a.path.length)
    .find(page => pathname === page.path || pathname.startsWith(`${page.path}/`)) || null;
}

/** Data attributes the CSS in index.css reads; undefined means "leave the page's own default". */
export function masterLookAttributes(look: MasterLook | undefined): Record<string, string | undefined> {
  if (!look) return {};
  const pick = <T extends string>(value: T | undefined, fallback: T) => value && value !== fallback ? value : undefined;
  return {
    "data-master-look": "",
    "data-ml-header": look.headerColor ? "" : undefined,
    "data-ml-header-size": pick(look.headerSize, "md"),
    "data-ml-header-case": pick(look.headerCase, "upper"),
    "data-ml-font": pick(look.fontSize, "md"),
    "data-ml-row": pick(look.rowHeight, "normal"),
    "data-ml-header-style": pick(look.headerStyle, "soft"),
    "data-ml-stripes": look.stripes ? pick(look.stripeStyle, "light") || "" : undefined,
    "data-ml-hover": look.hover ? "" : undefined,
    "data-ml-tabular": look.tabular ? "" : undefined,
    "data-ml-corners": pick(look.corners, "rounded"),
    "data-ml-button-style": pick(look.buttonStyle, "solid"),
    "data-ml-grid": look.gridLines ? "" : undefined,
    "data-ml-filter-h": pick(look.filterHeight, "md"),
    "data-ml-filter-text": pick(look.filterText, "md"),
    "data-ml-button": look.buttonColor ? "" : undefined,
    "data-ml-popup": pick(look.popup, "center"),
    "data-ml-family": look.fontFamily ? "" : undefined,
    "data-ml-header-family": look.headerFont ? "" : undefined,
    "data-ml-header-weight": pick(look.headerWeight, "auto"),
    "data-ml-row-weight": pick(look.rowWeight, "auto"),
    "data-ml-header-spacing": pick(look.headerSpacing, "normal"),
    "data-ml-header-text": look.headerTextColor ? "" : undefined,
    "data-ml-row-text": look.rowTextColor ? "" : undefined,
  };
}

/** Every CSS variable a look can set, so the scope can clear the ones a look leaves out. */
export const MASTER_LOOK_VARIABLES = ["--ml-header", "--ml-button", "--ml-font", "--ml-header-font", "--ml-header-text", "--ml-row-text"];

export function masterLookVariables(look: MasterLook | undefined): Record<string, string> {
  const vars: Record<string, string> = {};
  if (look?.headerColor) vars["--ml-header"] = look.headerColor;
  if (look?.buttonColor) vars["--ml-button"] = look.buttonColor;
  if (look?.fontFamily) vars["--ml-font"] = fontStack(look.fontFamily);
  if (look?.headerFont) vars["--ml-header-font"] = fontStack(look.headerFont);
  if (look?.headerTextColor) vars["--ml-header-text"] = look.headerTextColor;
  if (look?.rowTextColor) vars["--ml-row-text"] = look.rowTextColor;
  return vars;
}

/** While Master Template › Customize is open, its draft is what the Master pages show (live); null = the saved look. */
let masterDraft: MasterLook | null = null;
const draftListeners = new Set<() => void>();
export function setMasterDraft(next: MasterLook | null) { masterDraft = next; draftListeners.forEach(listener => listener()); }
const subscribeDraft = (listener: () => void) => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; };
export const useMasterDraft = () => useSyncExternalStore(subscribeDraft, () => masterDraft);

export function useMasterLook() {
  const shared = useMasterShared();
  return (shared.values["master.look"]?.value as MasterLook | undefined) || undefined;
}

/** The published look on a page linked to the Master (and not switched off for it); undefined on every other page. */
export function useLinkedMasterLook() {
  const look = useMasterLook();
  const location = useLocation();
  const page = masterLinkedPage(location.pathname, location.search);
  return page && !look?.excludedPages?.includes(page.path) ? look : undefined;
}

/** The Audit Template look: set once on Audit Template, shown on every page linked to it (the health and audit-style pages). */
export const AUDIT_LINKED_PAGES: { path: string; label: string; tabs?: string[]; defaultTab?: string }[] = [
  { path: "/audit-template", label: "Audit Template" },
  { path: "/audit", label: "Google health" },
  { path: "/oos-health", label: "Out of Stock Health" },
  { path: "/order-shipping-health", label: "Order Shipping Health" },
  { path: "/inventory/health", label: "Inventory Health" },
  { path: "/customers-support/health", label: "Customer Service Health" },
  { path: "/listing-workspace/health", label: "Listings Health" },
  { path: "/pick-desk", label: "Pick Desk" },
  { path: "/shipstation-exceptions", label: "ShipStation Exceptions" },
  { path: "/seo", label: "SEO" },
  // Only the tabs that are audit-style child pages; the other tabs of these pages keep their own look.
  { path: "/ads", label: "Ads", tabs: ["campaigns", "adsets", "ads", "live-conversions", "conversions"], defaultTab: "campaigns" },
  { path: "/product-errors", label: "Listing Maintenance", tabs: ["vendor_tracker", "incoming", "missing", "listing_queue", "vendor_coverage", "listing", "listing_health"], defaultTab: "vendor_tracker" },
  { path: "/returns", label: "Returns Health", tabs: ["returns_health"] },
  { path: "/products", label: "Image Health / Product Sync", tabs: ["imageHealth", "productSync"] },
  { path: "/klaviyo", label: "Email / Klaviyo", tabs: ["dashboard"], defaultTab: "dashboard" },
];

export function auditLinkedPage(pathname: string, search = "") {
  const tab = new URLSearchParams(search).get("tab");
  return AUDIT_LINKED_PAGES.find(page => (pathname === page.path || pathname.startsWith(`${page.path}/`))
    && (!page.tabs || page.tabs.includes(tab ?? page.defaultTab ?? ""))) || null;
}

export function useAuditLook() {
  const shared = useMasterShared();
  return { look: (shared.values["audit.look"]?.value as AuditLook | undefined) || undefined, canEdit: Boolean(shared.canEditAudit), loaded: shared.loaded };
}
