import { PanelTitle } from "../components/products/PanelTitle";
import { AI_TEMPLATE_PATHS } from "../v2/pages/menu";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrdersPageTitle, OrdersToolbar } from "../components/orders/OrdersToolbar";
import { SkBlock, SkCardGrid, SkTable } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { lazy, useState, useEffect, useCallback, useMemo, useRef, useContext } from "react";
import React from "react";
import { settingsWorkspaceMenu } from "../components/settings/workspaceMenu";
import { settingsMenuLeaves, type SettingsMenuItem } from "../lib/settingsMenuTree";
import { CustomPageNavigationContext } from "../components/custom-pages/CustomPageNavigation";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { changedAccessRules, permissionSnapshot, reconcileAccessRules } from "../lib/pageAccess";
import SettingsSelect from "../components/settings/SettingsSelect";
import DepartmentPicker from "../components/settings/DepartmentPicker";
import { LazyPane } from "../lib/lazyPane";

const RecycleBinTab = lazy(() => import("../components/settings/RecycleBinTab"));
const DashboardMenuTab = lazy(() => import("../components/settings/DashboardMenuTab"));
import SettingsConfirmDialog, { useSettingsBodyScrollLock as useBodyScrollLock } from "../components/settings/SettingsConfirmDialog";
import "../components/settings/settings.css";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { dashboardIcon } from "../lib/dashboardMenuIcons";
import type { DashboardFeature } from "../lib/dashboardMenu";
import type { User, VisibilityUserRules } from "../types";
import type { DepartmentOut, AdminUserOut } from "../types/workOrders";
import {
  Shield, Users, Store, RefreshCw, Clock, Database,
  Plus, Key, Eye, EyeOff, Edit3, ChevronDown, Check, X,
  UserCheck, Lock, LayoutDashboard, FileText, Search,
  ShoppingBag, Copy, ChevronLeft, ChevronRight, Activity, Wrench, AlertTriangle,
  Sliders, Trash2,
  List as ListIcon, LayoutGrid, RotateCcw, FolderOpen, Folder,
} from "lucide-react";
import SubPermissionsModal, {
  SECTION_SUB_EDIT_CONFIG,
  SECTION_SUB_VIEW_CONFIG,
  isViewLevelSubPermission,
  PUSH_SUB_PERMS,
  sectionHasPushTree,
  sectionHasSubOptions,
  countEnabledSubPerms,
  subPermKeysForSection,
  normalizeFeaturePermissions,
  hasFeatureViewAccess,
  setFeaturePermissions,
  ToggleSwitch,
  type AccessField,
  LINKED_TABS,
} from "../components/admin/SubPermissionsModal";

interface Props {
  auth: {
    user: User | null;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
  };
}

type PermissionCatalog = {
  sections: string[];
  view_fields: Record<string, string[]>;
  features?: Record<string, DashboardFeature[]>;
  feature_view_sections?: Record<string, string[]>;
};

function visibilitySectionKeys(rows: readonly VisibilityUserRules[]): string[] {
  return [...new Set(rows.flatMap(user => Object.keys(user.sections)))];
}

function sectionAccessForLevel(
  section: string, level: "none" | "view" | "edit", viewFields: Record<string, string[]>,
  features: readonly DashboardFeature[] = [],
) {
  const flags: Record<string, boolean> & { can_view: boolean; can_edit: boolean } = { can_view: level !== "none", can_edit: level === "edit" };
  if (level === "none") return normalizeFeaturePermissions(flags, features);
  (viewFields[section] || []).forEach(key => { flags[key] = true; });
  if (level === "edit") {
    (SECTION_SUB_EDIT_CONFIG[section] || []).forEach(item => { flags[item.key] = true; });
    flags.can_sub_edit = true;
    if (sectionHasPushTree(section)) PUSH_SUB_PERMS.forEach(item => { flags[item.viewKey] = true; flags[item.editKey] = true; });
  }
  features.forEach(feature => { flags[feature.key] = feature.access === "view" || level === "edit"; });
  return normalizeFeaturePermissions(flags, features);
}

function registeredPermissionSnapshots(
  users: readonly VisibilityUserRules[], features: Record<string, DashboardFeature[]>,
  viewSections: Record<string, string[]> = {},
): VisibilityUserRules[] {
  return users.map(user => ({
    ...user,
    sections: Object.fromEntries(Object.entries(user.sections).map(([section, access]) =>
      [section, normalizeFeaturePermissions(access, features[section] || [], hasFeatureViewAccess(section, user.sections, viewSections))])),
  }));
}

const SECTION_TABS_CONFIG: Record<string, { key: string; label: string }[]> = {
  ads: [
    { key: "can_sub_view_ads_conversions", label: "Conversions" },
    { key: "can_sub_view_ads_order_tracking", label: "Order Tracking" },
  ],
  email: [
    { key: "can_sub_view_email_klaviyo", label: "Klaviyo" },
  ],
  seo: [
    { key: "can_sub_view_seo_sheet_data", label: "Sheet Data" },
  ],
  product_errors: [
    { key: "can_sub_view_product_errors_inventory_update", label: "Inventory Update" },
    { key: "can_sub_view_product_errors_audit_inventory", label: "Audit Inventory" },
    { key: "can_sub_view_product_errors_listing", label: "Listing" },
    { key: "can_sub_view_product_errors_oos", label: "OOS" },
    { key: "can_sub_view_product_errors_error_overview", label: "Error Overview" },
    { key: "can_sub_view_product_errors_product_error", label: "Product Error" },
  ],
  products: [
    { key: "can_sub_view_products_issues", label: "Issues" },
  ],
  returns: [
    { key: "can_sub_view_returns_returns_redo", label: "Redo Return" },
    { key: "can_sub_view_returns_manual_returns", label: "Manual Returns" },
  ],
  customer_service: [
    { key: "can_sub_view_customer_service_overview", label: "Overview" },
  ],
  w_list: [
    { key: "can_sub_view_w_list_wholesale_oos", label: "Wholesale OOS" },
  ],
  designer: [
    { key: "can_sub_view_designer_images", label: "Images" },
    { key: "can_sub_view_designer_option1", label: "Option 1" },
    { key: "can_sub_view_designer_connections", label: "Connections" },
  ],
};

type Tab = "menu" | "access" | "users" | "stores" | "sync" | "recycle";

type HotyonSyncSettingRow = {
  id: string;
  key: string;
  value: string;
  is_secret: boolean;
  updated_at?: string | null;
  updated_by?: string | null;
};

type HotyonSettingsMeta = {
  required_keys: string[];
  json_keys: string[];
  secret_keys: string[];
  key_order: string[];
};

const HOTYON_DEFAULT_META: HotyonSettingsMeta = {
  required_keys: ["HOTYON_TOP_N", "SHOPIFY_API_VERSION", "SHOPIFY_SHOP", "SHOPIFY_THEME_ID", "SYNC_MODE"],
  json_keys: ["COLLECTION_BLOCK_MAP", "DYNAMIC_COLLECTION_BLOCK_MAP", "PRODUCT_BLOG_BLOCK_MAP", "PRODUCT_COLLECTION_BLOCK_MAP"],
  secret_keys: [],
  key_order: [
    "SHOPIFY_SHOP",
    "SHOPIFY_THEME_ID",
    "SHOPIFY_SECTION_ID",
    "SHOPIFY_DYNAMIC_SECTION_ID",
    "SHOPIFY_API_VERSION",
    "HOTYON_TOP_N",
    "SHOPIFY_PRODUCT_TEMPLATE",
    "SHOPIFY_PRODUCT_SECTION_ID",
    "SHOPIFY_BLOG_TEMPLATE",
    "SHOPIFY_BLOG_SECTION_ID",
    "PRODUCT_BLOG_BLOCK_MAP",
    "PRODUCT_COLLECTION_BLOCK_MAP",
    "COLLECTION_BLOCK_MAP",
    "DYNAMIC_COLLECTION_BLOCK_MAP",
    "SYNC_MODE",
  ],
};

const HOTYON_ENV_ONLY_KEYS = new Set([
  "SHOPIFY_ADMIN_TOKEN",
  "SHOPIFY_CLIENT_ID",
  "SHOPIFY_CLIENT_SECRET",
  "HOTYON_API_KEY",
]);

const isHotyonEnvOnlyKey = (key: string) => HOTYON_ENV_ONLY_KEYS.has(key.trim().toUpperCase());

const filterHotyonMeta = (meta: HotyonSettingsMeta): HotyonSettingsMeta => ({
  required_keys: meta.required_keys.filter(key => !isHotyonEnvOnlyKey(key)),
  json_keys: meta.json_keys.filter(key => !isHotyonEnvOnlyKey(key)),
  secret_keys: meta.secret_keys.filter(key => !isHotyonEnvOnlyKey(key)),
  key_order: meta.key_order.filter(key => !isHotyonEnvOnlyKey(key)),
});

const filterHotyonRows = <T extends { key: string }>(rows: T[]): T[] => rows.filter(row => !isHotyonEnvOnlyKey(row.key));

const makeHotyonRowId = () => `hotyon-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const normalizeHotyonRows = (rows: Array<Omit<HotyonSyncSettingRow, "id">>): HotyonSyncSettingRow[] =>
  filterHotyonRows(rows).map(row => ({ ...row, id: makeHotyonRowId(), key: row.key || "", value: row.value || "", is_secret: Boolean(row.is_secret) }));

const buildDefaultHotyonRows = (meta: HotyonSettingsMeta = HOTYON_DEFAULT_META): HotyonSyncSettingRow[] => {
  const safeMeta = filterHotyonMeta(meta);
  return normalizeHotyonRows(safeMeta.key_order.map(key => ({
    key,
    value: key === "SYNC_MODE" ? "dryrun" : "",
    is_secret: safeMeta.secret_keys.includes(key),
    updated_at: null,
    updated_by: null,
  })));
};


// Scopes a user's access to their department: only that department's dashboard(s) + TDO SOP.
// Admins get everything. No department => everything locked (configure via Page Access).
// A department only grants the "hubstaff" section when it IS Hubstaff (the Hubstaff page is removed).
function sectionsForDept(
  deptName: string, role: string, available: readonly string[],
  dashboards: ReadonlyArray<{ label: string; section: string | null }> = [],
): string[] {
  if (role === "admin") return [...available];
  const d = (deptName || "").trim().toLowerCase();
  if (!d || d === "none") return [];

  const exact: Record<string, string[]> = {
    "stylehub": ["stylehub", "tdo_sop"],
    "style hub": ["stylehub", "tdo_sop"],
    "content": ["content", "tdo_sop"],
    "drive": ["drive", "tdo_sop"],
    "designer": ["designer", "tdo_sop"],
    "seo": ["seo", "tdo_sop"],
    "ads": ["ads", "tdo_sop"],
    "email / klaviyo": ["email", "tdo_sop"],
    "work orders": ["work_orders", "tdo_sop"],
    "customer service": ["customer_service", "tdo_sop"],
    "reviews": ["reviews", "tdo_sop"],
    "w list": ["w_list", "tdo_sop"],
    "products": ["products", "tdo_sop"],
    "collection": ["collection", "tdo_sop"],
    "returns": ["returns", "tdo_sop"],
    "listing": ["product_errors", "tdo_sop"],
    "listing maintenance": ["product_errors", "tdo_sop"],
    "warehouse": ["warehouse", "tdo_sop"],
    "risky orders": ["risky_orders", "tdo_sop"],
    "chargeback risk": ["chargeback_risk", "tdo_sop"],
    "shipstation": ["shipstation_exceptions", "tdo_sop"],
    "shipstation exceptions": ["shipstation_exceptions", "tdo_sop"],
    "dropship checker": ["dropship_checker", "tdo_sop"],
    "preorder dashboard": ["preorder_dashboard", "tdo_sop"],
    "task tracker": ["task_tracker", "tdo_sop"],
    "task management": ["task_management", "tdo_sop"],
    "task sheet": ["task_sheet", "tdo_sop"],
    "analytics": ["analytics", "tdo_sop"],
    "sop": ["sop", "tdo_sop"],
    "security": ["security", "tdo_sop"],
    "tdo sop": ["tdo_sop"],
    "product scraper": ["product_scraper", "tdo_sop"],
    "product listing": ["product_listing", "tdo_sop"],
    "shopify generator": ["shopify_generator", "tdo_sop"],
  };
  const matchingSections = dashboards.filter(item => item.section && (
    item.label.trim().toLowerCase() === d || item.section.replaceAll("_", " ") === d
  )).map(item => item.section!);
  return [...new Set([...(matchingSections.length ? matchingSections : exact[d] || []), "tdo_sop"])]
    .filter(section => available.includes(section));
}

const SETTINGS_RAILS: { key: Tab; label: string; hint: string; icon: React.ElementType; tone: SettingsTone }[] = [
  { key: "access", label: "Access Control", hint: "Users & Permissions", icon: Shield, tone: "violet" },
  { key: "menu", label: "Menu", hint: "Dashboards & Pages", icon: LayoutDashboard, tone: "emerald" },
  { key: "users", label: "User Management", hint: "Accounts & Security", icon: Users, tone: "blue" },
  { key: "stores", label: "Store Connections", hint: "Shopify Integrations", icon: Store, tone: "orange" },
  { key: "sync", label: "Sync Activity", hint: "System Operations", icon: Clock, tone: "amber" },
  /* Drawn only for the primary admin — see `railsForUser` below. Listed here so
     the rail keeps ONE definition; filtering at render is what hides it, rather
     than a second array that would drift from this one. */
  { key: "recycle", label: "Recycle Bin", hint: "Deleted Items", icon: Trash2, tone: "rose" },
];

// Visibility only; primary-admin authorization is still enforced by the API.
const RECYCLE_BIN_ENABLED = true;
const SYNC_PAGE_SIZE = 50;

async function readSyncPage(offset: number) {
  let rows = await api.getSyncLog(SYNC_PAGE_SIZE + 1, offset);
  // History may shrink between reads. Return to a valid page with one retry.
  if (offset > 0 && rows.length === 0) {
    offset = 0;
    rows = await api.getSyncLog(SYNC_PAGE_SIZE + 1, offset);
  }
  return { rows: rows.slice(0, SYNC_PAGE_SIZE), offset, hasMore: rows.length > SYNC_PAGE_SIZE };
}

/* The Recycle Bin is the primary admin's alone. The server refuses everyone
   else with a 404, so this is presentation — but a tab you can see and cannot
   open is worse than no tab, so it is not drawn either. */
const railsForUser = (isPrimaryAdmin: boolean) =>
  SETTINGS_RAILS.filter(r => r.key !== "recycle" || (RECYCLE_BIN_ENABLED && isPrimaryAdmin));

// ── Role badge ────────────────────────────────────────────────
// ── Spatial pill primitives ───────────────────────────────────
// Scoped pastel labels share the app's neutral light/dark surfaces.
type SettingsTone = "emerald" | "blue" | "violet" | "amber" | "rose" | "orange" | "accent" | "warm" | "danger" | "neutral";

/* One fixed rotation: every hue is used once before any repeats, so no colour dominates. */
const USER_TONES: readonly SettingsTone[] = ["violet", "blue", "amber", "rose", "emerald", "orange"];
const rotationTone = (index: number): SettingsTone => USER_TONES[index % USER_TONES.length];

const PILL_BASE = "settings-chip settings-chip-filled";

/* Category order of the sidebar. */
const ACCESS_GROUP_ORDER = ["Admin control panel", "AI Limit", "Bot Management", "Core", "Merchandising", "Generic Template", "Operations", "Dashboard", "Tool"];
/* Admin-only pages the sidebar always lists; they have no grantable permission. */
const ADMIN_ONLY_SIDEBAR_PAGES = [
  { group: "AI Limit", label: "AI Usages", icon: "BarChart3", description: "AI usage and cost tracking" },
  { group: "Bot Management", label: "Bot Management", icon: "Bot", description: "Manage the TDO bots" },
];
const GENERIC_TEMPLATE_PATHS = new Set(["/audit-template", "/master-template-1", "/task-template"]);

const GROUP_TONES: Record<string, { headerTone: SettingsTone; icon: React.ElementType }> = {
  Core: { headerTone: "emerald", icon: LayoutDashboard },
  Operations: { headerTone: "blue", icon: Activity },
  Merchandising: { headerTone: "rose", icon: ShoppingBag },
  Tool: { headerTone: "violet", icon: Wrench },
  Dashboard: { headerTone: "orange", icon: LayoutDashboard },
  "Admin control panel": { headerTone: "violet", icon: Lock },
  "Generic Template": { headerTone: "blue", icon: LayoutDashboard },
  "AI Limit": { headerTone: "violet", icon: Activity },
  "Bot Management": { headerTone: "violet", icon: Lock },
  Other: { headerTone: "neutral", icon: LayoutDashboard },
};

function KpiCard({ label, value, caption, icon: Icon, tone }: {
  label: string;
  value: number | string;
  caption: string;
  icon: React.ElementType;
  tone: SettingsTone;
}) {
  return (
    <div className="settings-card settings-kpi min-w-0 p-4">
      <div className="flex items-start justify-between gap-3">
        <span className="settings-kpi-label min-w-0 truncate" data-tone={tone}>{label}</span>
        <span className="settings-kpi-icon" data-tone={tone} aria-hidden="true"><Icon size={14} /></span>
      </div>
      <div className="mt-2.5 text-xl font-bold leading-none tabular-nums tracking-tight text-dark-text">{value}</div>
      <div className="mt-1.5 truncate text-xs text-dark-text2">{caption}</div>
    </div>
  );
}

function formatCreatedAt(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
}

function RoleBadge({ role }: { role: string }) {
  const tones: Record<string, SettingsTone> = { admin: "violet", manager: "amber", employee: "blue", user: "blue", viewer: "blue" };
  const labels: Record<string, string> = {
    admin: "Admin", manager: "Manager", employee: "Employee", user: "User", viewer: "Employee",
  };
  return <span className={PILL_BASE} data-tone={tones[role] || "neutral"}>{labels[role] ?? role}</span>;
}

function DeptBadge({ name }: { name: string | null | undefined }) {
  if (!name) return <span className="text-xs text-dark-text3">&mdash;</span>;
  return <span className={`${PILL_BASE} max-w-full`} data-tone="orange"><span className="truncate">{name}</span></span>;
}

function StatusBadge({ active }: { active: boolean }) {
  return (
    <span className={PILL_BASE} data-tone={active ? "emerald" : "rose"}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {active ? "Active" : "Inactive"}
    </span>
  );
}

function HeaderPill({ label, icon: Icon, tone = "neutral", trailing, subTrailing, className = "" }: {
  label: string;
  icon?: React.ElementType;
  tone?: SettingsTone;
  trailing?: React.ReactNode;
  subTrailing?: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={`settings-heading ${className}`} data-tone={tone}>
      {Icon && <Icon size={12} className="shrink-0" />}
      <span className="truncate">{label}</span>
      {trailing !== undefined && <span className="ml-1 border-l border-current/20 pl-2 tabular-nums">{trailing}</span>}
      {subTrailing !== undefined && <span className="border-l border-current/20 pl-2 tabular-nums">{subTrailing}</span>}
    </span>
  );
}

function ColumnHeader({ label, align = "left", tone = "neutral" }: {
  label: string;
  align?: "left" | "center" | "right";
  tone?: SettingsTone;
}) {
  const cell = align === "center" ? "text-center" : align === "right" ? "text-right" : "text-left";
  const row = align === "center" ? "justify-center" : align === "right" ? "justify-end" : "justify-start";
  return (
    <th scope="col" className={`px-3 py-2 ${cell}`}>
      <span className={`flex ${row}`}><HeaderPill label={label} tone={tone} /></span>
    </th>
  );
}

// ── Slide Over Drawer Component ────────────────────────────────
// Width of the docked settings panel, and the breakpoint above which docking
// is worth it. Below this the viewport is too narrow to give up 460px, so the
// panel falls back to a classic overlay.
const DOCK_PANEL_W = 460;
const DOCK_MIN_VW = 1280;

interface SlideOverDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
  /** Dock the panel beside the content (Designer tools-panel behaviour) rather
   *  than floating it over a scrim. The page reserves the width instead, so the
   *  sheet stays visible and usable while the panel is open. */
  docked?: boolean;
}


function SlideOverDrawer({ isOpen, onClose, title, children, footer, width = "max-w-lg", docked = false }: SlideOverDrawerProps) {
  // Dock only when there is room for it; narrow viewports keep the overlay.
  const [wideEnough, setWideEnough] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= DOCK_MIN_VW
  );
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${DOCK_MIN_VW}px)`);
    const onChange = () => setWideEnough(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const isDocked = docked && wideEnough;

  // A docked panel sits beside the page rather than over it, so the page must
  // keep scrolling normally — only the overlay form locks it.
  useBodyScrollLock(isOpen && !isDocked);

  /* Publish the live panel width the way PanelHost publishes its own. The page
     reserves that space with an in-flow gutter, which is what keeps the sheet
     visible next to the panel instead of buried under it. */
  useEffect(() => {
    const el = document.documentElement;
    if (isOpen && isDocked) el.style.setProperty("--tdo-settings-panel-w", `${DOCK_PANEL_W}px`);
    else el.style.removeProperty("--tdo-settings-panel-w");
    return () => { el.style.removeProperty("--tdo-settings-panel-w"); };
  }, [isOpen, isDocked]);

  /* Collapse the nav rail while a docked panel is open, so the sheet keeps the
     widest possible view — the same `collapseSidebar` event PanelHost uses.
     Only restore on close if we were the one that collapsed it; if the user had
     already collapsed the rail themselves, leave it alone. */
  useEffect(() => {
    if (!isOpen || !isDocked) return;
    const railWidth = getComputedStyle(document.documentElement)
      .getPropertyValue("--tdo-sidebar-w").trim();
    const weCollapsedIt = railWidth !== "60px";
    if (weCollapsedIt) window.dispatchEvent(new Event("collapseSidebar"));
    return () => {
      if (weCollapsedIt) window.dispatchEvent(new Event("expandSidebar"));
    };
  }, [isOpen, isDocked]);

  // Esc closes it — the docked form has no scrim to click.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <>
      {/* Backdrop starts at the sidebar's right edge. `--tdo-sidebar-w` is
          published by Layout.tsx (60px collapsed / 210px open) — the same offset
          DesignerDetailsModal and TaskTrackerView use, so the nav rail is never
          buried and stays clickable while this panel is open. It also re-flows
          on its own when the sidebar is collapsed or expanded.
          `light:` was not a configured Tailwind variant, so the old light-mode
          backdrop class compiled to nothing; one neutral scrim serves both
          themes instead. */}
      {/* No scrim when docked: the sheet beside it stays readable and clickable,
          which is the whole point of the Designer tools-panel behaviour. */}
      {!isDocked && (
        <div
          style={{ left: "var(--tdo-sidebar-w, 60px)" }}
          className="fixed inset-y-0 right-0 z-[90] bg-black/50 transition-opacity"
          onClick={onClose}
        />
      )}
      <div
        style={isDocked ? { width: DOCK_PANEL_W } : undefined}
        className={`settings-surface fixed inset-y-0 right-0 z-[91] flex flex-col border-l border-dark-border bg-dark-bg2 shadow-2xl transition-transform duration-300 ease-out ${
          isDocked ? "" : `w-full ${width} animate-in slide-in-from-right duration-200`
        }`}
      >
        {/* Sticky so the title and close button stay reachable while the body
            scrolls, with consistent gutters through the panel. */}
        <div className="sticky top-0 z-10 flex shrink-0 items-center justify-between gap-3 border-b border-dark-border bg-dark-bg2 px-4 py-2.5">
          <h3 className="settings-heading min-w-0"><span className="truncate">{title}</span></h3>
          <button onClick={onClose} aria-label="Close panel" className="settings-secondary h-8 w-8 shrink-0 !p-1.5">
            <X size={15} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 scrollbar-thin">
          {children}
        </div>
        {footer && (
          <div className="shrink-0 border-t border-dark-border bg-dark-bg2 p-4">
            {footer}
          </div>
        )}
      </div>
    </>,
    document.body
  );
}

/* Page Access resizes inside the space beside the sidebar. */
const SETTINGS_POPUP_MIN_W = 520;
const SETTINGS_POPUP_MIN_H = 400;
type SettingsPopupSize = { w: number; h: number };
type SettingsPopupDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

function clampSettingsPopupSize(size: SettingsPopupSize, bounds: SettingsPopupSize): SettingsPopupSize {
  return {
    w: Math.max(Math.min(SETTINGS_POPUP_MIN_W, bounds.w), Math.min(bounds.w, size.w)),
    h: Math.max(Math.min(SETTINGS_POPUP_MIN_H, bounds.h), Math.min(bounds.h, size.h)),
  };
}

function defaultSettingsPopupSize(bounds: SettingsPopupSize): SettingsPopupSize {
  return clampSettingsPopupSize({ w: Math.min(1160, Math.round(bounds.w * .96)), h: Math.round(bounds.h * .93) }, bounds);
}

function fitSettingsPopupSize(chosen: SettingsPopupSize | null, bounds: SettingsPopupSize): SettingsPopupSize {
  return clampSettingsPopupSize(chosen ?? defaultSettingsPopupSize(bounds), bounds);
}

function resizeSettingsPopupSize(size: SettingsPopupSize, dir: SettingsPopupDir, deltaX: number, deltaY: number, bounds: SettingsPopupSize): SettingsPopupSize {
  // Centered edges move in pairs, keeping the grabbed edge under the pointer.
  const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
  const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;
  return clampSettingsPopupSize({ w: size.w + deltaX * dx, h: size.h + deltaY * dy }, bounds);
}

const SETTINGS_POPUP_HANDLES: { dir: SettingsPopupDir; label: string; className: string }[] = [
  { dir: "n", label: "top", className: "left-5 right-5 top-0 h-2.5 cursor-ns-resize settings-resize-edge" },
  { dir: "s", label: "bottom", className: "bottom-0 left-5 right-5 h-2.5 cursor-ns-resize settings-resize-edge" },
  { dir: "w", label: "left", className: "bottom-5 left-0 top-5 w-2.5 cursor-ew-resize settings-resize-edge" },
  { dir: "e", label: "right", className: "bottom-5 right-0 top-5 w-2.5 cursor-ew-resize settings-resize-edge" },
  { dir: "nw", label: "top left", className: "left-0 top-0 h-5 w-5 cursor-nwse-resize" },
  { dir: "ne", label: "top right", className: "right-0 top-0 h-5 w-5 cursor-nesw-resize" },
  { dir: "sw", label: "bottom left", className: "bottom-0 left-0 h-5 w-5 cursor-nesw-resize" },
  { dir: "se", label: "bottom right", className: "bottom-0 right-0 h-5 w-5 cursor-nwse-resize" },
];

function useSettingsPopupSize(isOpen: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const stopDrag = useRef<((commit: boolean) => void) | null>(null);
  const readBounds = useCallback((): SettingsPopupSize => {
    const overlay = overlayRef.current;
    if (overlay) {
      const style = getComputedStyle(overlay);
      return {
        w: Math.max(0, overlay.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
        h: Math.max(0, overlay.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)),
      };
    }
    const sidebar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tdo-sidebar-w")) || 60;
    const padding = window.innerWidth >= 640 ? 40 : 24;
    return { w: Math.max(0, window.innerWidth - sidebar - padding), h: Math.max(0, window.innerHeight - padding) };
  }, []);
  // As in W List, keep the user's chosen box separate from its viewport fit.
  // Shrinking the window must not overwrite the size restored when it grows.
  const [chosen, setChosen] = useState<SettingsPopupSize | null>(null);
  const [bounds, setBounds] = useState(readBounds);
  const size = fitSettingsPopupSize(chosen, bounds);
  const applySize = useCallback((next: SettingsPopupSize) => {
    if (!ref.current) return;
    ref.current.style.width = `${next.w}px`;
    ref.current.style.height = `${next.h}px`;
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const fit = () => {
      stopDrag.current?.(false);
      const room = readBounds();
      applySize(fitSettingsPopupSize(chosen, room));
      setBounds(room);
    };
    fit();
    window.addEventListener("resize", fit);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    if (overlayRef.current) observer?.observe(overlayRef.current);
    return () => {
      stopDrag.current?.(false);
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [isOpen, readBounds, applySize, chosen]);

  const start = (event: React.PointerEvent<HTMLButtonElement>, dir: SettingsPopupDir) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current;
    if (!box) return;
    stopDrag.current?.(false);
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    const rect = box.getBoundingClientRect();
    const original = clampSettingsPopupSize({ w: rect.width, h: rect.height }, readBounds());
    const previousSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    let next = original;
    let frame = 0;
    const paint = () => {
      frame = 0;
      box.style.width = `${next.w}px`;
      box.style.height = `${next.h}px`;
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      moveEvent.preventDefault();
      next = resizeSettingsPopupSize(original, dir, moveEvent.clientX - startX, moveEvent.clientY - startY, readBounds());
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const stop = (commit: boolean) => {
      if (frame) cancelAnimationFrame(frame);
      if (commit) {
        next = clampSettingsPopupSize(next, readBounds());
        paint();
        setChosen({ ...next });
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = previousSelect;
      document.body.style.cursor = previousCursor;
      stopDrag.current = null;
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId === pointerId) stop(true);
    };
    stopDrag.current = stop;
    document.body.style.userSelect = "none";
    document.body.style.cursor = getComputedStyle(event.currentTarget).cursor;
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const reset = () => {
    stopDrag.current?.(false);
    const room = readBounds();
    applySize(defaultSettingsPopupSize(room));
    setBounds(room);
    setChosen(null);
  };
  const resizeWithKeyboard = (event: React.KeyboardEvent<HTMLButtonElement>, dir: SettingsPopupDir) => {
    if (event.key === "Home") {
      event.preventDefault();
      reset();
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 40 : 16;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    stopDrag.current?.(false);
    const next = resizeSettingsPopupSize(size, dir, dx, dy, readBounds());
    applySize(next);
    setChosen(next);
  };
  return { ref, overlayRef, size, start, reset, resizeWithKeyboard };
}

interface ResizablePopupProps {
  isOpen: boolean;
  dismissOnEscape?: boolean;
  dimBackdrop?: boolean;
  onClose: () => void;
  title: string;
  /** Rendered beside the title, e.g. a role badge or a counter. */
  titleAccessory?: React.ReactNode;
  headerActions?: React.ReactNode;
  icon?: React.ElementType;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

function ResizablePopup({ isOpen, dismissOnEscape = true, dimBackdrop = true, onClose, title, titleAccessory, headerActions, icon: Icon, children, footer }: ResizablePopupProps) {
  const { ref, overlayRef, size, start, reset, resizeWithKeyboard } = useSettingsPopupSize(isOpen);
  useBodyScrollLock(isOpen);

  useEffect(() => {
    if (!isOpen || !dismissOnEscape) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, dismissOnEscape, onClose]);

  if (!isOpen) return null;

  return createPortal(
    /* Held off the nav rail with `--tdo-sidebar-w`, the same offset the drawer
       and CenteredModal use, so the sidebar stays clickable.
       z-[95] sits below SubPermissionsModal's z-[110] — the sub-permissions
       dialog has to open on top of this one. */
    <div
      ref={overlayRef}
      style={{ left: "var(--tdo-sidebar-w, 60px)", backgroundColor: dimBackdrop ? "rgb(0 0 0 / .22)" : "transparent", backdropFilter: "none" }}
      className="settings-surface fixed bottom-0 right-0 top-0 z-[95] flex items-center justify-center p-3 sm:p-5"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={e => e.stopPropagation()}
        style={{ width: size.w, height: size.h, maxWidth: "100%", maxHeight: "100%" }}
        className="relative flex min-w-0 flex-col overflow-hidden rounded-md border border-dark-border2 bg-dark-bg2 shadow-2xl animate-in fade-in zoom-in-95 duration-150"
      >
        {SETTINGS_POPUP_HANDLES.map(h => (
          <button
            key={h.dir}
            type="button"
            aria-label={`Resize dialog from ${h.label}`}
            title="Drag or use arrow keys to resize; Home resets size"
            onPointerDown={e => start(e, h.dir)}
            onKeyDown={e => resizeWithKeyboard(e, h.dir)}
            className={`absolute z-20 !min-h-0 !min-w-0 touch-none border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-border2 ${h.className}`}
          />
        ))}

        <div
          onDoubleClick={reset}
          title="Double-click to reset size"
          className="flex shrink-0 cursor-default select-none flex-wrap items-center justify-between gap-2 border-b border-dark-border bg-dark-bg3/30 px-4 py-2.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {Icon && (
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border settings-tone-accent">
                <Icon size={13} />
              </span>
            )}
            <h3 className="settings-heading min-w-0"><span className="truncate">{title}</span></h3>
            {titleAccessory}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {headerActions}
            <button type="button" onClick={reset} aria-label="Reset dialog size" title="Reset size" className="settings-icon-tool">
              <RotateCcw size={14} />
            </button>
            <button
              onClick={onClose}
              aria-label="Close"
              className="settings-secondary h-8 w-8 shrink-0 !p-1.5"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {children}
        </div>

        {/* Visible grip, as in W List; the real drag target is the invisible corner handle above it. */}
        <span className="settings-resize-grip" aria-hidden="true" />

        {footer && (
          <div className="shrink-0 border-t border-dark-border bg-dark-bg2 px-4 py-2.5">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

// Section shell for drawer content: one heading style, one border, one inner
// rhythm — so the panel reads as grouped settings rather than stacked boxes.
function DrawerSection({ title, subtitle, children }: {
  title: string; subtitle?: string; children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="settings-heading">{title}</h4>
        {subtitle && <span className="text-xs text-dark-text3">{subtitle}</span>}
      </div>
      <div className="rounded-md border border-dark-border bg-dark-bg3/25 p-3 space-y-3">
        {children}
      </div>
    </section>
  );
}

function DrawerField({ label, hint, children }: {
  label: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium text-dark-text2">{label}</label>
      {children}
      {hint && <p className="text-xs leading-relaxed text-dark-text3">{hint}</p>}
    </div>
  );
}

// ── Centered Modal Component ────────────────────────────────
interface CenteredModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}

function CenteredModal({ isOpen, onClose, title, children }: CenteredModalProps) {
  useBodyScrollLock(isOpen);
  if (!isOpen) return null;

  return createPortal(
    <>
      {/* Held off the sidebar for the same reason as the drawer above. */}
      <div
        style={{ left: "var(--tdo-sidebar-w, 60px)" }}
        className="fixed inset-y-0 right-0 z-[90] bg-black/50 transition-opacity"
        onClick={onClose}
      />
      <div
        style={{ left: "var(--tdo-sidebar-w, 60px)" }}
        className="settings-surface fixed inset-y-0 right-0 z-[91] flex items-center justify-center p-4 pointer-events-none"
      >
        <div role="dialog" aria-modal="true" aria-label={title} className="bg-dark-bg2 border border-dark-border rounded-md w-full max-w-lg shadow-2xl overflow-hidden pointer-events-auto animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[85vh]">
          <div className="px-4 py-2.5 border-b border-dark-border flex justify-between items-center bg-dark-bg3/30 shrink-0">
            <h3 className="settings-heading min-w-0"><span className="truncate">{title}</span></h3>
            <button onClick={onClose} aria-label="Close dialog" className="settings-secondary h-8 w-8 shrink-0 !p-1.5">
              <X size={15} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 scrollbar-thin">
            {children}
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}

// ── Add User Modal (legacy simple create) ─────────────────────

// ── Admin Create User Modal ────────────────────────────────────
function AdminCreateUserModal({ departments, catalog, onClose, onCreated }: {
  departments: DepartmentOut[]; catalog: PermissionCatalog; onClose: () => void; onCreated: () => void;
}) {
  const { dashboards } = useDashboardMenu();
  const [form, setForm] = useState({ username: "", email: "", password: "", role: "employee", department_ids: [] as string[] });
  const [showPw, setShowPw] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [created, setCreated] = useState<{ username: string; email: string; password: string; accessWarning?: string } | null>(null);
  const [copied, setCopied] = useState(false);

  // Access is the union of every chosen department's dashboards (+ TDO SOP). See sectionsForDept.
  // The first chosen department is saved as the account's main department.
  const grantedSections = [...new Set(form.department_ids.flatMap(id => {
    const name = departments.find(d => String(d.id) === id)?.name ?? "";
    return sectionsForDept(name, form.role, catalog.sections, dashboards);
  }))];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (form.password.length < 6) { setErr("Password must be at least 6 characters"); return; }
    if (!form.username.trim() || !form.email.trim() || !form.password) { setErr("Username, email and password are required"); return; }

    await doCreate();
  }

  async function doCreate() {
    setSaving(true); setErr("");
    try {
      const newUser = await api.admin.users.create({
        username: form.username, email: form.email, password: form.password,
        role: form.role, department_id: form.department_ids[0] ? Number(form.department_ids[0]) : undefined
      }) as AdminUserOut;

      // The server creates non-admin accounts locked. Only these chosen
      // department grants can unlock them, and a failed save stays visible.
      let accessWarning = "";
      if (form.role !== "admin" && newUser?.id) {
        const rules = catalog.sections.map(section => ({
          user_id: newUser.id,
          section,
          ...sectionAccessForLevel(section, grantedSections.includes(section) ? "edit" : "none", catalog.view_fields, catalog.features?.[section]),
          expected_previous: { can_view: false, can_edit: false },
        }));
        try {
          await api.updateVisibility(rules);
          window.dispatchEvent(new CustomEvent("tdo:access-updated"));
        } catch {
          accessWarning = "The account was created, but page access could not be confirmed. Review its access in Page Access before use.";
        }
      }

      setCreated({ username: form.username, email: form.email, password: form.password, accessWarning });
      onCreated();
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const copyCredentials = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(`Username: ${created.username}\nEmail: ${created.email}\nPassword: ${created.password}`);
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { setErr("Could not copy credentials. Select and copy them manually."); }
  };

  /* Portalled to the body with the shared scrim, like every other dialog. It
     used to be a `fixed` div inside the page: an animated ancestor made it
     position against that box (the empty strip at the top), and a legacy
     light-mode rule rewrites `bg-black/60` to an opaque surface, which hid the
     page behind instead of dimming it. */
  return createPortal(
    <div className="settings-surface fixed inset-0 z-[9999] flex items-center justify-center overflow-y-auto p-4">
      <div className="tdo-dialog-scrim absolute inset-0 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label="Add User" className="tdo-dialog-panel relative max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-md border border-dark-border bg-dark-bg2 p-4 shadow-2xl">
        <div className="flex items-center justify-between mb-3">
          <h3 className="settings-heading"><UserCheck size={15} className="settings-accent-text" />Add User</h3>
          <button onClick={onClose} aria-label="Close add user" className="settings-secondary !p-2"><X size={16} /></button>
        </div>
        {created ? (
          <div className="space-y-3">
            {err && <p role="alert" className="text-xs settings-danger-text">{err}</p>}
            <p className="text-xs text-dark-text2">User created. Share these credentials manually:</p>
            {created.accessWarning && <p role="alert" className="text-xs settings-warm-text">{created.accessWarning}</p>}
            <div className="settings-tone-accent rounded-md p-3 font-mono text-xs space-y-1">
              <div><span className="text-dark-text3">Username: </span><span className="text-dark-text font-bold">{created.username}</span></div>
              <div><span className="text-dark-text3">Email: </span><span className="text-dark-text">{created.email}</span></div>
              <div><span className="text-dark-text3">Password: </span><span className="text-dark-text font-bold">{created.password}</span></div>
            </div>
            <div className="flex gap-2">
              <button onClick={copyCredentials} className="settings-secondary flex-1">
                <Copy size={11} /> {copied ? "Copied!" : "Copy Credentials"}
              </button>
              <button onClick={onClose} className="settings-primary flex-1">Done</button>
            </div>
          </div>
        ) : (
          <>
            {err && <div className="mb-3 p-2 bg-red-500/10 border border-red-500/20 rounded text-xs settings-danger-text">{err}</div>}
            <form onSubmit={submit} className="space-y-3">
              <div><label className="text-xs text-dark-text3 mb-1 block">Full Name / Username</label>
                <input aria-label="Full Name / Username" className="settings-field px-2.5 py-1.5 w-full" placeholder="Full name" value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))} /></div>
              <div><label className="text-xs text-dark-text3 mb-1 block">Email</label>
                <input aria-label="Email" className="settings-field px-2.5 py-1.5 w-full" type="email" placeholder="jane@example.com" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} /></div>
              <div><label className="text-xs text-dark-text3 mb-1 block">Password</label>
                <div className="relative">
                  <input aria-label="Password" className="settings-field px-2.5 py-1.5 w-full pr-8" type={showPw ? "text" : "password"} placeholder="Min 6 characters" minLength={6} required value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} />
                  <button type="button" onClick={() => setShowPw(v => !v)} aria-label={showPw ? "Hide password" : "Show password"} className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3">{showPw ? <EyeOff size={13} /> : <Eye size={13} />}</button>
                </div></div>
              <div><label className="text-xs text-dark-text3 mb-1 block">Role</label>
                <SettingsSelect
                  fullWidth
                  label="Role"
                  icon={UserCheck}
                  value={form.role}
                  onChange={role => setForm(f => ({ ...f, role }))}
                  options={[
                    { value: "employee", label: "Employee", tone: "blue" },
                    { value: "manager", label: "Manager", tone: "amber" },
                    { value: "admin", label: "Admin", tone: "violet" },
                  ]}
                /></div>
              <div><label className="text-xs text-dark-text3 mb-1 block">Departments</label>
                <DepartmentPicker departments={departments} value={form.department_ids} onChange={department_ids => setForm(f => ({ ...f, department_ids }))} /></div>
              {/* Access preview */}
              {form.role !== "admin" && (
                <div className={`rounded-md border px-3 py-2.5 text-xs ${grantedSections.length > 0 ? "settings-tone-accent" : "bg-dark-bg3 border-dark-border"}`}>
                  {grantedSections.length > 0 ? (
                    <div className="flex items-start gap-2">
                      <Shield size={12} className="settings-accent-text mt-0.5 shrink-0" />
                      <div>
                        <span className="settings-accent-text font-semibold">Auto access: </span>
                        <span className="text-dark-text2">
                          View and edit access to{" "}
                          <span className="font-bold settings-accent-text">
                            {grantedSections.length} {grantedSections.length === 1 ? "section" : "sections"}
                          </span>
                          {form.department_ids.length > 1 ? ` from ${form.department_ids.length} departments` : ""}. Adjust in Access Control.
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-dark-text3">
                      <Shield size={12} className="shrink-0" />
                      <span>No department selected. Set permissions in Access Control.</span>
                    </div>
                  )}
                </div>
              )}
              <div className="flex gap-2 pt-2">
                <button type="button" onClick={onClose} className="settings-secondary flex-1 justify-center">Cancel</button>
                <button type="submit" disabled={saving} className="settings-primary flex-1 justify-center">{saving ? "Creating…" : "Create User"}</button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ── Main SettingsPage ─────────────────────────────────────────
export default function SettingsPage({ auth }: Props) {
  const [tab, setTab] = useState<Tab>("access");
  // Recheck the server gate when the signed-in account or its role changes.
  const [isPrimaryAdmin, setIsPrimaryAdmin] = useState(false);
  const inPanel = useWorkspaceSubtabs(railsForUser(isPrimaryAdmin).map(({ key, label }) => ({ key, label })), tab, key => setTab(key as never));
  useEffect(() => {
    setIsPrimaryAdmin(false);
    if (auth.user?.role !== "admin") return;
    let cancelled = false;
    api.recycleBin.whoami()
      .then(res => { if (!cancelled) setIsPrimaryAdmin(Boolean(res?.is_primary_admin)); })
      .catch(() => { /* not the primary admin, or offline — the tab stays hidden */ });
    return () => { cancelled = true; };
  }, [auth.user?.id, auth.user?.email, auth.user?.role]);
  /* Never leave someone parked on a tab they may no longer see. */
  useEffect(() => {
    if (tab === "recycle" && (!RECYCLE_BIN_ENABLED || !isPrimaryAdmin)) setTab("access");
  }, [isPrimaryAdmin, tab]);
  // Legacy data (Page Access, Stores, Sync)
  const [users, setUsers] = useState<User[]>([]);
  const [visibility, setVisibility] = useState<VisibilityUserRules[]>([]);
  const visibilityBaseline = useRef<VisibilityUserRules[]>([]);
  const loadAllRequest = useRef(0);
  const currentVisibility = useRef(visibility);
  currentVisibility.current = visibility;
  const [loadedPermissionCatalog, setPermissionCatalog] = useState<PermissionCatalog | null>(null);
  const catalogRequest = useRef(0);
  const lastCatalogSignature = useRef<string | null>(null);
  const { dashboards, capabilities, loading: menuLoading, error: menuError } = useDashboardMenu();
  const deletedUserIds = useRef(new Set<number>());
  const directoryRequest = useRef(0);
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});
  const [syncOffset, setSyncOffset] = useState(0);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncHasMore, setSyncHasMore] = useState(false);
  const syncRequest = useRef(0);
  const syncPending = useRef(false);
  const syncPageOffset = useRef(0);
  const [stores, setStores] = useState<any[]>([]);
  const [syncLog, setSyncLog] = useState<any[]>([]);
  // New data
  const [departments, setDepartments] = useState<DepartmentOut[]>([]);
  // Gates the stale-filter sanitiser below: before the first successful fetch
  // an empty `departments` means "not loaded yet", not "none exist".
  const [deptsLoaded, setDeptsLoaded] = useState(false);
  // A failed /admin/users or /admin/departments call used to be swallowed by a
  // `.catch(() => [])`, so a 500 from the API was indistinguishable from "this
  // account genuinely has no users" — the directory just rendered empty with no
  // hint that anything was wrong. Tracked explicitly and surfaced instead.
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [adminUsers, setAdminUsers] = useState<AdminUserOut[]>([]);
  // UI state
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const [showAdminAddUser, setShowAdminAddUser] = useState(false);

  const [deptFilter, setDeptFilter] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userSearchOpen, setUserSearchOpen] = useState(false);
  const [cloneSourceId, setCloneSourceId] = useState("");

  // Views selector states
  const [accessView, setAccessView] = useState<"matrix" | "card">("matrix");
  const [usersView, setUsersView] = useState<"list" | "card">("list");

  // Drawer selected items
  const [editingPermissionUser, setEditingPermissionUser] = useState<VisibilityUserRules | null>(null);
  const [autoSave, setAutoSave] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const accessSaveInFlight = useRef(false);
  const ownAccessSaveAt = useRef(0);
  const [accessSaveRound, setAccessSaveRound] = useState(0);
  // Which dashboard row has its sub-permissions popup open, if any.
  const [subPermTarget, setSubPermTarget] = useState<{ userId: number; sectionKey: string; defaultSize?: SettingsPopupSize } | null>(null);
  // Free-text filter over the Page Access dashboard list.
  const [accessSearch, setAccessSearch] = useState("");
  // Access Control hides deactivated accounts by default; this reveals them.
  const [showDeactivated, setShowDeactivated] = useState(false);
  const [editingUser, setEditingUser] = useState<AdminUserOut | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUserOut | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const drawerUserId = useRef<number | null>(null);
  const drawerSession = useRef(0);
  const userRequests = useRef<Record<string, number>>({});
  if (drawerUserId.current !== (editingUser?.id ?? null)) {
    drawerUserId.current = editingUser?.id ?? null;
    drawerSession.current += 1;
  }
  const [selectedStore, setSelectedStore] = useState<any | null>(null);
  const [selectedSyncLog, setSelectedSyncLog] = useState<any | null>(null);

  // Drawer password reset states
  const [drawerPw, setDrawerPw] = useState("");
  const [showDrawerPw, setShowDrawerPw] = useState(false);
  const [savingPw, setSavingPw] = useState(false);
  const [pwErr, setPwErr] = useState("");
  const [pwDone, setPwDone] = useState(false);

  // Drawer username states
  const [drawerUsername, setDrawerUsername] = useState("");
  const [savingUsername, setSavingUsername] = useState(false);
  const [usernameErr, setUsernameErr] = useState("");
  const [usernameDone, setUsernameDone] = useState(false);

  const [showHotyonSettings, setShowHotyonSettings] = useState(false);
  const [hotyonRows, setHotyonRows] = useState<HotyonSyncSettingRow[]>([]);
  const [hotyonMeta, setHotyonMeta] = useState<HotyonSettingsMeta>(filterHotyonMeta(HOTYON_DEFAULT_META));
  const [hotyonLoading, setHotyonLoading] = useState(false);
  const [hotyonSaving, setHotyonSaving] = useState(false);
  const [hotyonShowSecrets, setHotyonShowSecrets] = useState<Record<string, boolean>>({});
  const [hotyonError, setHotyonError] = useState("");

  const isAdmin = auth.user?.role === "admin";

  // The menu is the display catalogue; permission keys remain canonical so
  // aliases such as Ads and Social Media edit the same saved access rule.
  const liveSectionKeys = useMemo(() => [...new Set([
    ...dashboards.flatMap(item => item.section ? [item.section, ...item.access_sections] : item.access_sections),
    ...capabilities.map(item => item.section),
  ])], [dashboards, capabilities]);
  const registeredFeatures = useMemo(() => {
    const definitions = { ...(loadedPermissionCatalog?.features || {}) };
    const bySection = new Map<string, Map<string, DashboardFeature>>();
    for (const dashboard of dashboards) {
      if (!dashboard.section) continue;
      const features = bySection.get(dashboard.section) || new Map<string, DashboardFeature>();
      for (const feature of dashboard.features || []) features.set(feature.key, feature);
      bySection.set(dashboard.section, features);
    }
    for (const [section, features] of bySection) definitions[section] = [...features.values()];
    return Object.fromEntries(Object.entries(definitions).filter(([section]) => liveSectionKeys.includes(section)));
  }, [dashboards, loadedPermissionCatalog, liveSectionKeys]);
  const catalogSignature = useMemo(() => JSON.stringify([
    dashboards.map(item => [item.id, item.section, item.access_sections, item.features || []]),
    capabilities.map(item => item.section),
  ]), [dashboards, capabilities]);
  const featureViewSections = useMemo(() => {
    const sources: Record<string, string[]> = {};
    for (const dashboard of dashboards) {
      if (!dashboard.section || !dashboard.features?.length) continue;
      sources[dashboard.section] = [...new Set([...(sources[dashboard.section] || []), dashboard.section, ...dashboard.access_sections])];
    }
    return sources;
  }, [dashboards]);
  const permissionCatalog = useMemo(() => loadedPermissionCatalog && !menuLoading && !menuError ? {
    ...loadedPermissionCatalog,
    sections: loadedPermissionCatalog.sections.filter(section => liveSectionKeys.includes(section)),
    features: registeredFeatures,
    feature_view_sections: featureViewSections,
  } : null, [loadedPermissionCatalog, liveSectionKeys, registeredFeatures, featureViewSections, menuLoading, menuError]);
  const enabledSectionKeys = useMemo(() => liveSectionKeys.filter(section => {
    const capability = capabilities.find(item => item.section === section);
    const owners = dashboards.filter(item => item.access_sections.includes(section) ||
      capability?.owner_sections?.some(owner => item.access_sections.includes(owner)));
    // A tab inside an enabled dashboard (Customer Service → Missed Calls) stays grantable
    // even when its standalone page is off in Menu.
    const hostEnabled = dashboards.some(item => item.enabled && !item.admin_only && item.section &&
      (LINKED_TABS[item.section] || []).some(tab => tab.section === section));
    if (hostEnabled) return true;
    return owners.length ? owners.some(item => item.enabled && !item.admin_only)
      : Boolean(capability && !capability.owner_sections?.length);
  }), [liveSectionKeys, dashboards, capabilities]);
  const editableSectionKeys = useMemo(() => (permissionCatalog?.sections || []).filter(section =>
    enabledSectionKeys.includes(section)), [permissionCatalog, enabledSectionKeys]);
  const editableSections = useMemo(() => new Set(editableSectionKeys), [editableSectionKeys]);
  const displaySections = useMemo(() => {
    const pages = dashboards.filter(item => (item.navigation !== false || item.section === "custom_pages") && item.section).map(item => ({
      key: item.id, section: item.section!, label: item.label, description: item.description,
      group: item.group, icon: dashboardIcon(item.icon), enabled: item.enabled,
      adminOnly: item.admin_only, universal: !item.admin_only && item.access_sections.length === 0,
      sharedWith: dashboards.filter(other => other.id !== item.id && other.navigation !== false && other.section === item.section).map(other => other.label),
    }));
    for (const item of capabilities) {
      if (pages.some(page => page.section === item.section)) continue;
      pages.push({
        key: `permission:${item.section}`, section: item.section, label: item.label,
        description: item.description, group: item.group, icon: dashboardIcon(item.icon),
        enabled: enabledSectionKeys.includes(item.section), adminOnly: false, universal: false, sharedWith: [],
      });
    }
    return pages;
  }, [dashboards, capabilities, enabledSectionKeys]);
  const customNavigation = useContext(CustomPageNavigationContext);
  const accessMenu = useMemo(() => settingsWorkspaceMenu(dashboards, customNavigation?.pages), [dashboards, customNavigation?.pages]);
  const availableDisplaySections = useMemo(() => displaySections.filter(item => item.enabled && !item.adminOnly), [displaySections]);
  useEffect(() => {
    setSubPermTarget(target => target && !displaySections.some(page => page.key === target.sectionKey && page.enabled && !page.adminOnly) ? null : target);
  }, [displaySections]);

  const flash = (text: string, ok = true) => {
    const message = { text, ok };
    setMsg(message);
    setTimeout(() => setMsg(current => current === message ? null : current), 4000);
  };

  const loadHotyonSettings = useCallback(async () => {
    setShowHotyonSettings(true);
    setHotyonLoading(true);
    setHotyonSaving(false);
    setHotyonError("");
    try {
      const result = await api.frontendSync.settings();
      const meta = filterHotyonMeta({
        required_keys: result.required_keys?.length ? result.required_keys : HOTYON_DEFAULT_META.required_keys,
        json_keys: result.json_keys?.length ? result.json_keys : HOTYON_DEFAULT_META.json_keys,
        secret_keys: result.secret_keys?.length ? result.secret_keys : HOTYON_DEFAULT_META.secret_keys,
        key_order: result.key_order?.length ? result.key_order : HOTYON_DEFAULT_META.key_order,
      });
      const settings = filterHotyonRows(result.settings || []);
      setHotyonMeta(meta);
      setHotyonRows(settings.length ? normalizeHotyonRows(settings) : buildDefaultHotyonRows(meta));
      setHotyonShowSecrets({});
    } catch (err: any) {
      setHotyonMeta(HOTYON_DEFAULT_META);
      setHotyonRows(buildDefaultHotyonRows(HOTYON_DEFAULT_META));
      setHotyonError(err?.message || "Failed to load Hotyon sync settings.");
    } finally {
      setHotyonLoading(false);
    }
  }, []);

  const updateHotyonRow = (id: string, patch: Partial<HotyonSyncSettingRow>) => {
    setHotyonRows(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row));
  };


  const saveHotyonSettings = async () => {
    setHotyonSaving(true);
    setHotyonError("");
    try {
      const payload = hotyonRows
        .map(row => ({
          key: row.key.trim().toUpperCase(),
          value: row.value,
          is_secret: row.is_secret || hotyonMeta.secret_keys.includes(row.key.trim().toUpperCase()),
        }))
        .filter(row => (row.key || row.value.trim()) && !isHotyonEnvOnlyKey(row.key));
      const result = await api.frontendSync.saveSettings(payload);
      setHotyonRows(normalizeHotyonRows(filterHotyonRows(result.settings || [])));
      setShowHotyonSettings(false);
      flash("Hotyon frontend sync settings saved to DB.", true);
    } catch (err: any) {
      setHotyonError(err?.message || "Failed to save Hotyon sync settings.");
    } finally {
      setHotyonSaving(false);
    }
  };

  /* ── Loading Settings: progressive, and never blank ──────────────
     Settings needs seven lists. They used to be awaited TOGETHER, so nothing
     rendered until the slowest one landed — and with no loading state the page
     spent that time claiming "0 users" and "No users match your search", which
     on live looked like Settings was broken on every open.

     Now each list is committed the moment it arrives, and the last good copy
     is kept in this browser (per admin) and painted IMMEDIATELY on open, then
     refreshed in the background. `settingsLoaded` says whether real data has
     arrived yet, so the empty state can say "Loading" instead of lying. */
  const settingsCacheKey = `tdo.settings.cache.v1.${auth.user?.id ?? "anon"}`;
  const settingsSessionToken = useRef<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const writeSettingsCache = useCallback((patch: Record<string, unknown>) => {
    try {
      if (!settingsSessionToken.current || settingsSessionToken.current !== localStorage.getItem("tdo_token")) return;
      const prev = JSON.parse(localStorage.getItem(settingsCacheKey) || "{}");
      localStorage.setItem(settingsCacheKey, JSON.stringify({ ...prev, ...patch }));
    } catch { /* quota or private mode — the live data still renders */ }
  }, [settingsCacheKey]);

  const refreshPermissionCatalog = useCallback(async (): Promise<void> => {
    const requestId = ++catalogRequest.current;
    try {
      const result = await api.getPermissionCatalog();
      if (requestId !== catalogRequest.current) return;
      setPermissionCatalog(result as PermissionCatalog);
      writeSettingsCache({ catalog: result });
      setLoadErrors(errors => { const next = { ...errors }; delete next["Permission Catalog"]; return next; });
    } catch (cause) {
      if (requestId === catalogRequest.current) setLoadErrors(errors => ({
        ...errors, "Permission Catalog": cause instanceof Error ? cause.message : "Could not refresh dashboard permissions",
      }));
    }
  }, [writeSettingsCache]);

  useEffect(() => {
    if (menuLoading || menuError) return;
    const previous = lastCatalogSignature.current;
    lastCatalogSignature.current = catalogSignature;
    if (previous !== null && previous !== catalogSignature) void refreshPermissionCatalog();
  }, [catalogSignature, menuLoading, menuError, refreshPermissionCatalog]);

  // A Menu on/off switch never changes the permission catalogue (it lists every
  // installed dashboard); real catalogue changes arrive via catalogSignature above.
  useEffect(() => () => { catalogRequest.current += 1; }, []);

  const removeUsersFromSettings = useCallback((ids: ReadonlySet<number>, confirmedDeletion = false) => {
    if (!ids.size) return;
    if (confirmedDeletion) ids.forEach(id => deletedUserIds.current.add(id));
    const keepAccess = (user: VisibilityUserRules) => !ids.has(user.user_id);
    visibilityBaseline.current = visibilityBaseline.current.filter(keepAccess);
    currentVisibility.current = currentVisibility.current.filter(keepAccess);
    setVisibility(currentVisibility.current);
    setUsers(rows => rows.filter(user => !ids.has(user.id)));
    setAdminUsers(rows => rows.filter(user => !ids.has(user.id)));
    setEditingPermissionUser(user => user && ids.has(user.user_id) ? null : user);
    setEditingUser(user => user && ids.has(user.id) ? null : user);
    setDeleteTarget(user => user && ids.has(user.id) ? null : user);
    setSubPermTarget(target => target && ids.has(target.userId) ? null : target);
    setCloneSourceId(value => ids.has(Number(value)) ? "" : value);
    try {
      const cached = JSON.parse(localStorage.getItem(settingsCacheKey) || "{}");
      writeSettingsCache({
        users: (cached.users || []).filter((user: User) => !ids.has(user.id)),
        adminUsers: (cached.adminUsers || []).filter((user: AdminUserOut) => !ids.has(user.id)),
        visibility: (cached.visibility || []).filter(keepAccess),
      });
    } catch { /* The in-memory directory is authoritative if storage is unavailable. */ }
  }, [settingsCacheKey, writeSettingsCache]);

  const applyVisibility = useCallback((incoming: VisibilityUserRules[], sectionKeys: string[]) => {
    const members = incoming.filter(user => !deletedUserIds.current.has(user.user_id));
    const memberIds = new Set(members.map(user => user.user_id));
    removeUsersFromSettings(new Set(currentVisibility.current.filter(user => !memberIds.has(user.user_id)).map(user => user.user_id)));
    const reconciled = reconcileAccessRules(currentVisibility.current, visibilityBaseline.current, members, sectionKeys);
    visibilityBaseline.current = reconciled.baseline;
    currentVisibility.current = reconciled.current;
    setVisibility(reconciled.current);
    setEditingPermissionUser(user => user ? reconciled.current.find(item => item.user_id === user.user_id) || null : null);
  }, [removeUsersFromSettings]);

  /* Paint the last good copy before any request is made. */
  useEffect(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(settingsCacheKey) || "null");
      if (!cached) return;
      if (cached.users) setUsers(cached.users);
      if (cached.catalog) setPermissionCatalog(cached.catalog);
      if (cached.visibility) applyVisibility(cached.visibility, cached.catalog?.sections ?? visibilitySectionKeys(cached.visibility));
      if (cached.stores) setStores(cached.stores);
      if (cached.syncLog) setSyncLog(cached.syncLog.slice(0, SYNC_PAGE_SIZE));
      if (cached.departments) { setDepartments(cached.departments); setDeptsLoaded(true); }
      if (cached.adminUsers) setAdminUsers(cached.adminUsers);
    } catch { /* a corrupt cache is ignored; live data follows */ }
  }, [settingsCacheKey, applyVisibility]);

  const loadAll = useCallback(async () => {
    const requestId = ++loadAllRequest.current;
    const identityRequest = ++directoryRequest.current;
    const catalogReadId = ++catalogRequest.current;
    const syncReadId = ++syncRequest.current;
    syncPending.current = true;
    setSyncLoading(true);
    const current = () => requestId === loadAllRequest.current;
    const identityCurrent = () => current() && identityRequest === directoryRequest.current;
    const errors: Record<string, string> = {};
    const fail = (name: string) => (e: unknown) => {
      errors[name] = e instanceof Error ? e.message : "Could not load data";
    };
    /* The catalog shapes how access rows are reconciled, so access waits for
       it — but nothing else waits for anything. */
    const catalogReq = api.getPermissionCatalog().then(res => {
      if (!current() || catalogReadId !== catalogRequest.current) return null;
      setPermissionCatalog(res as PermissionCatalog);
      writeSettingsCache({ catalog: res });
      return res as PermissionCatalog;
    }).catch(e => { fail("Permission Catalog")(e); return null; });

    const tasks = [
      catalogReq,
      api.getVisibility().then(async res => {
        const catalog = await catalogReq;
        if (!identityCurrent()) return;
        applyVisibility(res as VisibilityUserRules[], catalog?.sections ?? visibilitySectionKeys(res as VisibilityUserRules[]));
        writeSettingsCache({ visibility: (res as VisibilityUserRules[]).filter(user => !deletedUserIds.current.has(user.user_id)) });
      }).catch(fail("Access Control")).finally(() => { if (current()) setSettingsLoaded(true); }),
      api.listUsers().then(res => { if (!identityCurrent()) return; const rows = (res as User[]).filter(user => !deletedUserIds.current.has(user.id)); setUsers(rows); writeSettingsCache({ users: rows }); }).catch(fail("Users")),
      api.getStores().then(res => { if (!current()) return; setStores(res as any[]); writeSettingsCache({ stores: res }); }).catch(fail("Store Connections")),
      readSyncPage(syncPageOffset.current).then(page => {
        if (!current() || syncReadId !== syncRequest.current) return;
        setSyncLog(page.rows);
        setSyncOffset(page.offset);
        syncPageOffset.current = page.offset;
        setSyncHasMore(page.hasMore);
        if (page.offset === 0) writeSettingsCache({ syncLog: page.rows });
      }).catch(cause => { if (syncReadId === syncRequest.current) fail("Sync Activity")(cause); }).finally(() => {
        if (syncReadId === syncRequest.current) { syncPending.current = false; setSyncLoading(false); }
      }),
      api.admin.departments.list().then(res => { if (!current()) return; setDepartments(res as DepartmentOut[]); setDeptsLoaded(true); writeSettingsCache({ departments: res }); }).catch(fail("Departments")),
      api.admin.users.list().then(res => { if (!identityCurrent()) return; const rows = (res as AdminUserOut[]).filter(user => !deletedUserIds.current.has(user.id)); setAdminUsers(rows); writeSettingsCache({ adminUsers: rows }); }).catch(fail("User Directory")),
    ];
    await Promise.allSettled(tasks);
    if (!current()) return;
    setLoadErrors(previous => {
      if (syncReadId !== syncRequest.current) {
        if (previous["Sync Activity"]) errors["Sync Activity"] = previous["Sync Activity"];
        else delete errors["Sync Activity"];
      }
      return errors;
    });
    setDirectoryError(errors["Departments"] || errors["User Directory"] || null);
  }, [applyVisibility, writeSettingsCache]);

  useEffect(() => {
    try { settingsSessionToken.current = localStorage.getItem("tdo_token"); }
    catch { settingsSessionToken.current = null; }
    loadAll();
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
    return () => {
      // Late reads must not refill the directory cache after logout clears it.
      settingsSessionToken.current = null;
      loadAllRequest.current += 1;
      directoryRequest.current += 1;
      catalogRequest.current += 1;
      syncRequest.current += 1;
      syncPending.current = false;
    };
  }, [loadAll]);

  // ── Automatic department synchronisation ─────────────────────
  // Departments are edited from the Departments tab, and by other admins in
  // other sessions. Without this the directory keeps serving whatever list was
  // fetched on mount, so a department deleted a moment ago still sits in the
  // filter and on user rows until someone hard-reloads the page.
  // A light refetch of just the department + user lists keeps every dropdown
  // and badge honest. It runs whenever the admin returns to the tab or the
  // window, when they switch onto a department-bearing tab, and on a slow
  // interval as a backstop — cheap enough to be invisible, frequent enough
  // that a deletion never lingers.
  const refreshDirectory = useCallback(async () => {
    const requestId = ++directoryRequest.current;
    const [departmentsResult, usersResult, accessResult] = await Promise.allSettled([
      api.admin.departments.list(), api.admin.users.list(), api.getVisibility(),
    ]);
    if (requestId !== directoryRequest.current) return;
    if (departmentsResult.status === "fulfilled") {
      setDepartments(departmentsResult.value as DepartmentOut[]);
      setDeptsLoaded(true);
      writeSettingsCache({ departments: departmentsResult.value });
    }
    if (usersResult.status === "fulfilled") {
      const accessMembers = accessResult.status === "fulfilled" ? new Set(accessResult.value.map(user => user.user_id)) : null;
      const rows = (usersResult.value as AdminUserOut[]).filter(user => !deletedUserIds.current.has(user.id) && (!accessMembers || accessMembers.has(user.id)));
      setAdminUsers(rows);
      const legacyRows = rows.map(user => ({ id: user.id, name: user.username, email: user.email, role: user.role } as User));
      setUsers(legacyRows);
      writeSettingsCache({ users: legacyRows });
      setEditingUser(user => user ? rows.find(item => item.id === user.id) || null : null);
      setDeleteTarget(user => user ? rows.find(item => item.id === user.id) || null : null);
      writeSettingsCache({ adminUsers: rows });
    }
    if (accessResult.status === "fulfilled") {
      const incoming = accessResult.value as VisibilityUserRules[];
      const sections = visibilitySectionKeys(incoming);
      applyVisibility(incoming, sections);
      setSettingsLoaded(true);
      writeSettingsCache({ visibility: incoming.filter(user => !deletedUserIds.current.has(user.user_id)) });
    }
    setDirectoryError([departmentsResult, usersResult, accessResult].some(result => result.status === "rejected")
      ? "Background refresh failed. Some accounts or permissions may be out of date." : null);
  }, [applyVisibility, removeUsersFromSettings, writeSettingsCache]);

  useEffect(() => {
    /* Each access save echoes back here through the live stream. Reloading every
       user after our own click was the lag, so that echo is skipped; changes made
       elsewhere still refresh, coalesced into one reload. */
    let timer: number | undefined;
    const onDirectoryUpdated = () => {
      if (accessSaveInFlight.current || Date.now() - ownAccessSaveAt.current < 2500) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void refreshDirectory(); }, 300);
    };
    window.addEventListener("tdo:directory-updated", onDirectoryUpdated);
    return () => { window.clearTimeout(timer); window.removeEventListener("tdo:directory-updated", onDirectoryUpdated); };
  }, [refreshDirectory]);

  const [deleteBusy, setDeleteBusy] = useState<number | null>(null);
  const deletingAccount = useRef(false);

  function requestDeleteUser(user: AdminUserOut) {
    if (!isAdmin || deletingAccount.current || saving || user.id === auth.user?.id) return;
    const current = adminUsers.find(item => item.id === user.id);
    if (!current) return;
    setDeleteError(null);
    setDeleteTarget(current);
  }

  function closeDeleteUser() {
    if (deletingAccount.current) return;
    setDeleteTarget(null);
    setDeleteError(null);
  }

  async function deleteUser(user: AdminUserOut) {
    if (!isAdmin || deletingAccount.current || saving || deleteTarget?.id !== user.id || user.id === auth.user?.id) return;
    if (!adminUsers.some(item => item.id === user.id)) { closeDeleteUser(); return; }
    deletingAccount.current = true;
    setDeleteBusy(user.id);
    setDeleteError(null);
    try {
      await api.deleteUser(user.id);
      directoryRequest.current += 1;
      removeUsersFromSettings(new Set([user.id]), true);
      window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      flash(`${user.username} deleted`);
      void refreshDirectory();
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : `Could not delete ${user.username}. Please retry.`);
    } finally {
      deletingAccount.current = false;
      setDeleteBusy(null);
    }
  }


  useEffect(() => {
    if (tab !== "users" && tab !== "access") return;

    refreshDirectory();

    const onFocus = () => refreshDirectory();
    const onVisible = () => { if (document.visibilityState === "visible") refreshDirectory(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshDirectory();
    }, 30000);

    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(poll);
    };
  }, [tab, refreshDirectory]);

  // Memoized lists to prevent re-renders
  /* One rule for "is this account switched on", used by every count and list
   * on this tab. The visibility payload now carries `is_active`; the admin
   * directory is the fallback for an older backend, and an account neither
   * knows about is treated as active — the same NULL-means-active rule the
   * login path uses, so the two screens cannot disagree. */
  const isUserActive = useCallback((u: VisibilityUserRules) => {
    if (typeof u.is_active === "boolean") return u.is_active;
    const row = adminUsers.find(au => au.id === u.user_id);
    return row ? row.is_active : true;
  }, [adminUsers]);

  const deactivatedCount = useMemo(
    () => visibility.filter(u => u.role !== "admin" && !isUserActive(u)).length,
    [visibility, isUserActive]
  );

  const filteredUsers = useMemo(() => {
    /* Deactivated accounts are dropped here rather than having their rules
     * deleted: switching someone off in User Management should not destroy the
     * permissions they had, so reactivating them restores exactly what they
     * held. `showDeactivated` reveals them for auditing. */
    const nonAdminUsers = visibility
      .filter(u => u.role !== "admin")
      .filter(u => showDeactivated || isUserActive(u))
      // A–Z by name so a person is easy to find.
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: "base" }));
    const query = userSearch.trim().toLowerCase();
    if (!query) return nonAdminUsers;
    return nonAdminUsers.filter(u =>
      u.name.toLowerCase().includes(query) || u.email.toLowerCase().includes(query)
    );
  }, [visibility, userSearch, showDeactivated, isUserActive]);

  // ── Live department source of truth ──────────────────────────
  // Every department filter, badge and assignment menu in this page reads from
  // `activeDepartments` — derived straight from api.admin.departments.list().
  // Frontend-backed departments plus the approved Settings-only operational
  // departments are available; Hubstaff is intentionally excluded. Created,
  // renamed or deleted departments propagate on the next loadAll() with no
  // orphan options left behind. De-duplicated and sorted for a stable order.
  const activeDepartments = useMemo(() => {
    const seen = new Set<number>();
    return departments
      .filter(d => {
        if (!d || d.id == null || !d.name) return false;
        const name = d.name.trim().toLowerCase();
        const matchesDashboard = dashboards.some(item => item.navigation !== false && (
          item.label.trim().toLowerCase() === name || item.section?.replaceAll("_", " ") === name
        ));
        const matchesAlias = sectionsForDept(d.name, "employee", liveSectionKeys, dashboards).some(section => section !== "tdo_sop");
        if (!matchesDashboard && !matchesAlias) return false;
        if (seen.has(d.id)) return false;
        seen.add(d.id);
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [departments, dashboards, liveSectionKeys]);

  const departmentNameById = useMemo(
    () => new Map(activeDepartments.map(d => [d.id, d.name])),
    [activeDepartments]
  );

  // Live member tally per department, so the filter says how much is behind
  // each option instead of making the admin select one to find out.
  const deptMemberCounts = useMemo(() => {
    const m = new Map<number, number>();
    for (const u of adminUsers) {
      if (u.department_id == null) continue;
      m.set(u.department_id, (m.get(u.department_id) ?? 0) + 1);
    }
    return m;
  }, [adminUsers]);

  // Users whose department_id is null OR points at a department that no longer
  // exists. Because the two tables live in separate SQLite files no foreign key
  // can catch the second case, so without this option those users are
  // unreachable from every filter.
  const unassignedCount = useMemo(
    () => adminUsers.filter(u => u.department_id == null || !departmentNameById.has(u.department_id)).length,
    [adminUsers, departmentNameById]
  );

  // Resolve a user's department against the live list rather than trusting the
  // `department_name` snapshot on the user row — that snapshot is what keeps a
  // deleted department visible in the table until the next full reload.
  const deptNameFor = useCallback(
    (u: { department_id?: number | null }) =>
      u.department_id != null ? departmentNameById.get(u.department_id) ?? null : null,
    [departmentNameById]
  );

  // A department deleted while its id was selected would otherwise leave the
  // directory filtered to a department that no longer exists, showing zero
  // users with no way to tell why. Reset to "All Departments" instead.
  useEffect(() => {
    if (!deptsLoaded) return;
    if (deptFilter && deptFilter !== "none" && !departmentNameById.has(Number(deptFilter))) setDeptFilter("");
  }, [deptsLoaded, deptFilter, departmentNameById]);

  const filteredAdminUsers = useMemo(() => {
    return adminUsers.filter(u => {
      if (!showInactive && !u.is_active) return false;
      const query = userSearch.trim().toLowerCase();
      if (query && ![u.username, u.email].some(value => value?.toLowerCase().includes(query))) return false;
      if (deptFilter === "none") {
        return u.department_id == null || !departmentNameById.has(u.department_id);
      }
      if (deptFilter && u.department_id !== Number(deptFilter)) return false;
      return true;
    }).sort((a, b) => (a.username || a.email || "").localeCompare(b.username || b.email || "", undefined, { sensitivity: "base" }));
  }, [adminUsers, showInactive, deptFilter, departmentNameById, userSearch]);

  // REDESIGNED DEPARTMENTS WORKSPACE STATES

  /* Every drawer and modal on this page is rendered at the end of the
   * component, outside the `tab === "..."` blocks, so it can sit above the
   * whole layout. That also means none of them close on their own when the
   * tab changes — a Department Details drawer opened on the Departments tab
   * stayed docked over Access Control.
   *
   * Clearing them here, on the `tab` value itself, fixes it at the source:
   * it covers every route to a tab change, not just the rail button that
   * happens to call `setTab` today. */
  useEffect(() => {
    setEditingPermissionUser(null);
    setSubPermTarget(null);
    setEditingUser(null);
    setShowAdminAddUser(false);
    if (!deletingAccount.current) {
      setDeleteTarget(null);
      setDeleteError(null);
    }
  }, [tab]);


  // Real Metrics Counters
  const accessMetrics = useMemo(() => {
    /* Counted over live accounts only, so the tiles agree with the list under
     * them. A deactivated account cannot sign in at all — including it would
     * report access that nobody can actually use. */
    const live = visibility.filter(v => {
      if (typeof v.is_active === "boolean") return v.is_active;
      const row = adminUsers.find(au => au.id === v.user_id);
      return row ? row.is_active : true;
    });
    const total = live.length;
    const full = live.filter(v =>
      availableDisplaySections.length > 0 && availableDisplaySections.every(s => s.universal || v.sections[s.section]?.can_view === true)
    ).length;
    const custom = live.filter(v => {
      const views = availableDisplaySections.map(s => s.universal || v.sections[s.section]?.can_view === true);
      const hasSome = views.some(val => val);
      const hasAll = views.every(val => val);
      return hasSome && !hasAll;
    }).length;
    const locked = live.filter(v =>
      availableDisplaySections.every(s => !s.universal && !v.sections[s.section]?.can_view)
    ).length;
    return { total, full, custom, locked };
  }, [visibility, availableDisplaySections, adminUsers]);

  const storeMetrics = useMemo(() => {
    const total = stores.length;
    const connected = stores.filter(s => s.access_token).length;
    const missing = stores.filter(s => !s.access_token).length;
    const error = stores.filter(s => s.last_error).length;
    return { total, connected, missing, error };
  }, [stores]);

  const syncMetrics = useMemo(() => {
    const total = syncLog.length;
    const completed = syncLog.filter(s => s.status === "done" || s.status === "completed").length;
    const failed = syncLog.filter(s => s.status && s.status !== "done" && s.status !== "completed" && s.status !== "running").length;
    const processed = syncLog.reduce((acc, curr) => acc + (curr.items_synced || 0), 0);
    return { total, completed, failed, processed };
  }, [syncLog]);

  function toggleAccess(userId: number, section: string, field: AccessField) {
    if (!permissionCatalog || saving || !editableSections.has(section)) return;
    setVisibility(users => users.map(user => {
      if (user.user_id !== userId || user.role === "admin") return user;
      const current = user.sections[section] || { can_view: false, can_edit: false };
      if (field.startsWith("can_feature_")) {
        const next = setFeaturePermissions(current, registeredFeatures[section] || [], [field], !current[field], hasFeatureViewAccess(section, user.sections, featureViewSections));
        return { ...user, sections: { ...user.sections, [section]: normalizeAccessDraft(section, next, user.sections) } };
      }
      const next: typeof current = { ...current, [field]: !current[field] };
      const enabled = Boolean(next[field]);
      if (field === "can_view" && enabled) {
        for (const key of permissionCatalog.view_fields[section] || []) (next as any)[key] = true;
        for (const feature of registeredFeatures[section] || []) if (feature.access === "view") next[feature.key] = true;
      }
      if (field === "can_edit" && enabled) {
        Object.assign(next, sectionAccessForLevel(section, "edit", permissionCatalog.view_fields, registeredFeatures[section]));
      }
      if (field.startsWith("can_sub_") && enabled) {
        next.can_view = true;
        if (!field.startsWith("can_sub_view_") && !isViewLevelSubPermission(section, field)) next.can_edit = true;
      }
      if (sectionHasPushTree(section)) {
        if (field === "can_sub_edit_push" && enabled) {
          PUSH_SUB_PERMS.forEach(permission => { (next as any)[permission.viewKey] = true; });
        }
        if (field.startsWith("can_sub_edit_push_") && enabled) next.can_sub_edit_push = true;
        PUSH_SUB_PERMS.forEach(permission => {
          if (field === permission.editKey && enabled) (next as any)[permission.viewKey] = true;
        });
      }
      const sections = { ...user.sections, [section]: normalizeAccessDraft(section, next, user.sections) };
      // Tabs that live inside this dashboard but run on their own section (e.g. Customer
      // Service → Missed Calls) follow its View/Edit, so granting a dashboard grants all of it.
      if (field === "can_view" || field === "can_edit") {
        const level = sections[section].can_edit ? "edit" : sections[section].can_view ? "view" : "none";
        for (const linked of LINKED_TABS[section] || []) {
          if (!editableSections.has(linked.section)) continue;
          sections[linked.section] = normalizeAccessDraft(
            linked.section,
            sectionAccessForLevel(linked.section, level, permissionCatalog.view_fields, registeredFeatures[linked.section]),
            sections,
          );
        }
      }
      return { ...user, sections };
    }));
  }

  function normalizeAccessDraft(section: string, access: VisibilityUserRules["sections"][string], sections: VisibilityUserRules["sections"]) {
    const next = { ...access };
    const viewAllowed = hasFeatureViewAccess(section, { ...sections, [section]: next }, featureViewSections);
    Object.keys(next).forEach(key => {
      if ((!next.can_view && !key.startsWith("can_feature_")) || (!viewAllowed && key.startsWith("can_feature_")) || (!next.can_edit && key.startsWith("can_sub_edit") && !isViewLevelSubPermission(section, key as AccessField))) {
        (next as any)[key] = false;
      }
    });
    if (!next.can_view) next.can_edit = false;
    if (sectionHasPushTree(section)) PUSH_SUB_PERMS.forEach(permission => {
      if (!next.can_sub_edit_push) (next as any)[permission.viewKey] = false;
      if (!next.can_sub_edit_push || !next[permission.viewKey]) (next as any)[permission.editKey] = false;
    });
    return normalizeFeaturePermissions(next, registeredFeatures[section] || [], viewAllowed);
  }

  // Bulk Select All / Deselect All for an arbitrary set of sub-permission keys
  // (a whole section, one group inside the modal, or a single Bulk Push
  // column). Written in one pass so the cascade rules in `toggleAccess` never
  // have to be replayed key by key, while still upholding the same invariants:
  // a granted child implies its parents, and a revoked view revokes its edit.
  function setSectionKeys(userId: number, section: string, keys: AccessField[], enabled: boolean) {
    if (!keys.length || !permissionCatalog || saving || !editableSections.has(section)) return;
    setVisibility(prev => prev.map(u => {
      if (u.user_id !== userId || u.role === "admin") return u;
      const cur = u.sections[section] || { can_view: false, can_edit: false };
      const next: typeof cur = { ...cur };
      const viewAllowed = hasFeatureViewAccess(section, u.sections, featureViewSections);
      keys.forEach(k => { (next as any)[k] = enabled; });

      if (enabled) {
        if (!viewAllowed || keys.some(key => !String(key).startsWith("can_feature_"))) next.can_view = true;
        const grantsEdit =
          keys.some(k => String(k).startsWith("can_sub_edit") && !isViewLevelSubPermission(section, k)) ||
          keys.includes("can_edit" as AccessField);
        if (grantsEdit) next.can_edit = true;
        // A Bulk Push column can only be granted through the Push parent.
        if (sectionHasPushTree(section) && keys.some(k => String(k).startsWith("can_sub_edit_push_"))) {
          next.can_sub_edit_push = true;
        }
        // Edit on a push column is meaningless without its view side.
        PUSH_SUB_PERMS.forEach(pp => {
          if (keys.includes(pp.editKey)) (next as any)[pp.viewKey] = true;
        });
      } else {
        // Revoking a push column's view side revokes its edit side too.
        PUSH_SUB_PERMS.forEach(pp => {
          if (keys.includes(pp.viewKey)) (next as any)[pp.editKey] = false;
        });
      }
      const features = setFeaturePermissions(next, registeredFeatures[section] || [], keys, enabled, viewAllowed || next.can_view);
      return { ...u, sections: { ...u.sections, [section]: normalizeAccessDraft(section, features, u.sections) } };
    }));
  }

  // Whole-section Select All / Deselect All.
  function setSectionSubPerms(userId: number, section: string, enabled: boolean) {
    setSectionKeys(userId, section, subPermKeysForSection(section, SECTION_TABS_CONFIG[section], registeredFeatures[section]), enabled);
  }

  const notifyBrowser = (title: string, body: string) => {
    if (!("Notification" in window)) return;
    if (Notification.permission === "granted") {
      new Notification(title, { body });
    } else if (Notification.permission !== "denied") {
      Notification.requestPermission().then(permission => {
        if (permission === "granted") {
          new Notification(title, { body });
        }
      });
    }
  };

  async function reloadSavedAccess() {
    if (saving || !permissionCatalog) return;
    if (changedAccessRules(registeredPermissionSnapshots(visibility, registeredFeatures, featureViewSections), registeredPermissionSnapshots(visibilityBaseline.current, registeredFeatures, featureViewSections), permissionCatalog.sections).length &&
        !confirm("Discard unsaved access changes and reload saved permissions?")) return;
    setSaving(true);
    const requestId = ++loadAllRequest.current;
    const identityRequest = ++directoryRequest.current;
    try {
      const incoming = await api.getVisibility();
      if (requestId !== loadAllRequest.current || identityRequest !== directoryRequest.current) return;
      const members = incoming.filter(user => !deletedUserIds.current.has(user.user_id));
      const memberIds = new Set(members.map(user => user.user_id));
      const knownIds = new Set([
        ...currentVisibility.current.map(user => user.user_id),
        ...adminUsers.map(user => user.id),
        ...users.map(user => user.id),
      ]);
      removeUsersFromSettings(new Set([...knownIds].filter(id => !memberIds.has(id))));
      visibilityBaseline.current = members;
      currentVisibility.current = members;
      setVisibility(members);
      setEditingPermissionUser(user => user ? members.find(item => item.user_id === user.user_id) || null : null);
      writeSettingsCache({ visibility: members });
      flash("Saved access reloaded");
    } catch (error: any) { flash(error.message || "Saved access could not be loaded", false); }
    finally { setSaving(false); }
  }

  // `quiet` is the auto-save path: no toast and no full reload, so switches
  // flipped while a save is in flight are kept and saved right after.
  async function saveAccess(options: { quiet?: boolean } = {}) {
    if (!permissionCatalog || saving || accessSaveInFlight.current) return;
    // Autosave only ever has one person open, so compare just their rows.
    const scope = options.quiet && editingPermissionUser ? editingPermissionUser.user_id : null;
    const inScope = (users: readonly VisibilityUserRules[]) => scope === null ? users : users.filter(user => user.user_id === scope);
    const submitted = registeredPermissionSnapshots(inScope(visibility), registeredFeatures, featureViewSections);
    const rules = changedAccessRules(submitted, registeredPermissionSnapshots(inScope(visibilityBaseline.current), registeredFeatures, featureViewSections), editableSectionKeys);
    if (!rules.length) { if (!options.quiet) flash("No access changes to save"); return; }
    /* Autosave runs in the background: switches stay clickable and the page is not
       locked. Clicks made meanwhile are saved by the next round. */
    accessSaveInFlight.current = true;
    ownAccessSaveAt.current = Date.now();
    if (options.quiet) setAutoSave("saving"); else setSaving(true);
    try {
      await api.updateVisibility(rules);
      visibilityBaseline.current = visibilityBaseline.current.map(user => {
        const savedRules = rules.filter(rule => rule.user_id === user.user_id);
        const savedUser = submitted.find(item => item.user_id === user.user_id);
        if (!savedRules.length || !savedUser || user.role === "admin") return user;
        return {
          ...user,
          sections: { ...user.sections, ...Object.fromEntries(savedRules.map(rule =>
            [rule.section, savedUser.sections[rule.section]],
          )) },
        };
      });
      // The saved person's own session updates through the live stream; only
      // reload this admin's access when their own rows changed.
      if (rules.some(rule => rule.user_id === auth.user?.id)) window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      if (options.quiet) setAutoSave("saved");
      else { await loadAll(); flash("Access changes saved successfully"); }
    } catch (e: any) {
      if (options.quiet) setAutoSave("error");
      flash(`${e.message || "Access could not be saved."} Use Reload Saved to get the latest permissions before retrying.`, false);
    } finally {
      accessSaveInFlight.current = false;
      ownAccessSaveAt.current = Date.now();
      if (!options.quiet) setSaving(false);
      setAccessSaveRound(round => round + 1); // re-check for clicks made during the save
    }
  }

  /* Page Access saves on its own: each switch is written ~0.6s after the last
     change, and the person's open session updates live. No Save button to forget. */
  const editingPermissionUserId = editingPermissionUser?.user_id ?? null;
  const accessUserIndex = filteredUsers.findIndex(user => user.user_id === editingPermissionUserId);
  const previousAccessUser = accessUserIndex > 0 ? filteredUsers[accessUserIndex - 1] : undefined;
  const nextAccessUser = accessUserIndex >= 0 ? filteredUsers[accessUserIndex + 1] : undefined;
  const pendingAccessChanges = useMemo(() => {
    if (!permissionCatalog) return false;
    // With a person open only their rows can change, so skip everyone else.
    const inScope = (users: readonly VisibilityUserRules[]) => editingPermissionUserId === null ? users : users.filter(user => user.user_id === editingPermissionUserId);
    return changedAccessRules(
      registeredPermissionSnapshots(inScope(visibility), registeredFeatures, featureViewSections),
      registeredPermissionSnapshots(inScope(visibilityBaseline.current), registeredFeatures, featureViewSections),
      editableSectionKeys,
    ).length > 0;
    // visibilityBaseline is a ref; accessSaveRound changes whenever a save moves it.
  }, [permissionCatalog, visibility, registeredFeatures, featureViewSections, editableSectionKeys, editingPermissionUserId, accessSaveRound]);
  useEffect(() => {
    if (!editingPermissionUser || !pendingAccessChanges || saving || autoSave === "error" || accessSaveInFlight.current) return;
    const timer = window.setTimeout(() => { void saveAccess({ quiet: true }); }, 400);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saveAccess reads the latest state when it runs
  }, [visibility, editingPermissionUser, pendingAccessChanges, saving, autoSave, accessSaveRound]);
  const accessSaveBusy = saving || pendingAccessChanges || autoSave === "saving";
  const accessSaveStatus = autoSave === "error" ? "error" : accessSaveBusy ? "saving" : autoSave;

  function openPageAccess(user: VisibilityUserRules) {
    setAutoSave("idle");
    setEditingPermissionUser(user);
  }

  function switchPageAccessUser(user: VisibilityUserRules | undefined) {
    if (!user || accessSaveBusy || accessSaveInFlight.current || subPermTarget) return;
    openPageAccess(user);
  }

  const closePageAccess = () => {
    if (pendingAccessChanges) void saveAccess({ quiet: true });
    setEditingPermissionUser(null);
    setAutoSave("idle");
  };

  async function changeRole(userId: number, role: string) {
    const userVis = visibility.find(v => v.user_id === userId);
    const userName = userVis ? userVis.name : "this user";

    const proceed = async () => {
      const isCurrent = beginUserRequest(userId, "role");
      try {
        await api.updateRole(userId, role);
        window.dispatchEvent(new CustomEvent("tdo:access-updated"));
        flash("Role updated");
        loadAll();
        // Update local drawer if open
        if (isCurrent()) {
          setEditingUser(prev => prev?.id === userId ? { ...prev, role } : prev);
        }
      } catch (e: any) { flash(e.message, false); }
    };

    await proceed();
  }

  async function refreshTokens(storeName?: string) {
    setRefreshing(true);
    try {
      const result = await api.refreshTokens(storeName);
      const failed = result.results.filter(store => !store.success);
      const completed = result.results.length - failed.length;
      flash(!result.results.length ? "No store connections configured" : failed.length
        ? `${completed} store(s) refreshed. ${failed.map(store => `${store.store_name}: ${store.error || "Refresh failed"}`).join("; ")}`
        : `${completed} store(s) refreshed successfully`, result.success && !failed.length);
      const updatedStores = await api.getStores() as any[];
      setStores(updatedStores);
      setSelectedStore(current => current ? updatedStores.find(store => store.store_name === current.store_name) || current : null);
    } catch (e: any) { flash(e.message || "Store credentials could not be refreshed.", false); }
    finally { setRefreshing(false); }
  }

  async function assignUserToDept(userId: number, deptId: number | null, deptName: string) {
    if (!permissionCatalog || saving) return;
    const targetUser = editingUser?.id === userId ? editingUser : adminUsers.find(user => user.id === userId);
    if (!targetUser) { flash("Reload this user before changing their department.", false); return; }
    const previous = visibilityBaseline.current.find(user => user.user_id === userId);
    if (!previous) { flash("Load this user's access before changing their department.", false); return; }
    const granted = sectionsForDept(deptName, targetUser?.role || "employee", editableSectionKeys, dashboards);
    const rules = permissionCatalog.sections.map(section => ({
      user_id: userId, section,
      ...(editableSections.has(section)
        ? sectionAccessForLevel(section, granted.includes(section) ? "edit" : "none", permissionCatalog.view_fields, registeredFeatures[section])
        : { can_view: false, can_edit: false, ...permissionSnapshot(normalizeFeaturePermissions(previous.sections[section] || { can_view: false, can_edit: false }, registeredFeatures[section] || [], hasFeatureViewAccess(section, previous.sections, featureViewSections))) }),
      expected_previous: permissionSnapshot(normalizeFeaturePermissions(previous.sections[section] || { can_view: false, can_edit: false }, registeredFeatures[section] || [], hasFeatureViewAccess(section, previous.sections, featureViewSections))),
    }));
    setSaving(true);
    try {
      const updated = await api.admin.users.update(userId, {
        department_id: deptId, expected_department_id: targetUser.department_id ?? null, visibility_rules: rules,
      });
      const sections = Object.fromEntries(rules.map(({ section, expected_previous, user_id, ...flags }) => [section, flags]));
      visibilityBaseline.current = visibilityBaseline.current.map(user => user.user_id === userId ? { ...user, sections } : user);
      setVisibility(users => users.map(user => user.user_id === userId ? { ...user, sections } : user));
      setEditingUser(user => user?.id === userId ? updated as AdminUserOut : user);
      await loadAll();
      window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      flash(`User moved to ${deptName}; access updated together`);
    } catch (e: any) { flash(e.message || "Department and access were not changed.", false); }
    finally { setSaving(false); }
  }

  async function toggleUserActive(u: AdminUserOut) {
    const isCurrent = beginUserRequest(u.id, "active");
    try {
      await api.admin.users.update(u.id, { is_active: !u.is_active });
      window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      flash(u.is_active ? `${u.username} deactivated` : `${u.username} activated`);
      loadAll();
      // Update local drawer if open
      if (isCurrent()) {
        setEditingUser(prev => prev?.id === u.id ? { ...prev, is_active: !u.is_active } : prev);
      }
    } catch (e: any) { flash(e.message, false); }
  }

  const openUserDrawer = (u: AdminUserOut) => {
    drawerSession.current += 1;
    drawerUserId.current = u.id;
    setEditingUser(u);
    setSavingPw(false);
    setSavingUsername(false);
    setDrawerUsername(u.username);
    setDrawerPw("");
    setPwErr("");
    setPwDone(false);
    setUsernameErr("");
    setUsernameDone(false);
  };

  function beginUserRequest(userId: number, operation: string) {
    const key = `${userId}:${operation}`;
    const requestId = (userRequests.current[key] || 0) + 1;
    userRequests.current[key] = requestId;
    const session = drawerSession.current;
    return () => userRequests.current[key] === requestId && drawerUserId.current === userId && drawerSession.current === session;
  }

  async function handleDrawerResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    if (drawerPw.length < 6) { setPwErr("Password must be at least 6 characters"); return; }
    const isCurrent = beginUserRequest(editingUser.id, "password");
    setSavingPw(true); setPwErr(""); setPwDone(false);
    try {
      await api.admin.users.resetPassword(editingUser.id, { new_password: drawerPw });
      window.dispatchEvent(new CustomEvent("tdo:access-updated"));
      if (isCurrent()) {
        setPwDone(true);
        setDrawerPw("");
      }
    } catch (err: any) {
      if (isCurrent()) setPwErr(err.message || "Failed to reset password");
    } finally {
      if (isCurrent()) setSavingPw(false);
    }
  }

  async function handleDrawerChangeUsername(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    if (!drawerUsername.trim()) { setUsernameErr("Username cannot be empty"); return; }
    const isCurrent = beginUserRequest(editingUser.id, "username");
    setSavingUsername(true); setUsernameErr(""); setUsernameDone(false);
    try {
      await api.admin.users.update(editingUser.id, { username: drawerUsername.trim() });
      if (isCurrent()) setUsernameDone(true);
      loadAll();
    } catch (err: any) {
      if (isCurrent()) setUsernameErr(err.message || "Failed to change username");
    } finally {
      if (isCurrent()) setSavingUsername(false);
    }
  }

  /* Grants read + write across every listed dashboard in one action. Builds
   * each section from the sub-permission catalogue rather than a hand-written
   * literal, so a dashboard added to SECTION_TABS_CONFIG or
   * SECTION_SUB_EDIT_CONFIG is covered automatically. Hubstaff keeps its
   * confirmation gate, exactly as Grant View All does. */
  function cloneVisibleAccess() {
    if (!permissionCatalog || saving) return;
    const source = visibility.find(user => user.user_id === Number(cloneSourceId) && user.role !== "admin");
    const targets = new Set(filteredUsers.filter(user => user.user_id !== source?.user_id).map(user => user.user_id));
    if (!source || !targets.size) return;
    if (!confirm(`Copy ${source.name}'s dashboard access to ${targets.size} other listed users? Save Changes applies this draft.`)) return;
    setVisibility(users => users.map(user => !targets.has(user.user_id) || user.role === "admin" ? user : {
      ...user, sections: { ...user.sections, ...Object.fromEntries(editableSectionKeys.map(section =>
        [section, { can_view: false, can_edit: false, ...permissionSnapshot(normalizeFeaturePermissions(source.sections[section] || { can_view: false, can_edit: false }, registeredFeatures[section] || [], hasFeatureViewAccess(section, source.sections, featureViewSections))) }])) },
    }));
    flash(`Access copied to ${targets.size} listed users (unsaved)`);
  }

  function bulkVisibleAccess(level: "view" | "none") {
    if (!permissionCatalog || saving || !filteredUsers.length) return;
    const targets = new Set(filteredUsers.map(user => user.user_id));
    if (!confirm(`${level === "view" ? "Grant view access to" : "Revoke access from"} ${targets.size} listed users? Save Changes applies this draft.`)) return;
    setVisibility(users => users.map(user => !targets.has(user.user_id) || user.role === "admin" ? user : {
      ...user, sections: { ...user.sections, ...Object.fromEntries(editableSectionKeys.map(section =>
        [section, sectionAccessForLevel(section, level, permissionCatalog.view_fields, registeredFeatures[section])])) },
    }));
    flash(`Access updated for ${targets.size} listed users (unsaved)`);
  }

  async function loadSyncPage(offset: number) {
    if (syncPending.current || offset < 0) return;
    const requestId = ++syncRequest.current;
    syncPending.current = true;
    setSyncLoading(true);
    try {
      const page = await readSyncPage(offset);
      if (requestId !== syncRequest.current) return;
      setSyncLog(page.rows);
      setSyncOffset(page.offset);
      syncPageOffset.current = page.offset;
      setSyncHasMore(page.hasMore);
      if (page.offset === 0) writeSettingsCache({ syncLog: page.rows });
      setLoadErrors(errors => { const next = { ...errors }; delete next["Sync Activity"]; return next; });
    } catch (error: any) {
      if (requestId === syncRequest.current) setLoadErrors(errors => ({ ...errors, "Sync Activity": error.message || "Could not load sync history" }));
    } finally {
      if (requestId === syncRequest.current) { syncPending.current = false; setSyncLoading(false); }
    }
  }

  const handleQuickEditAll = (u: VisibilityUserRules) => {
    if (saving || !permissionCatalog || u.role === "admin") return;
    setVisibility(previous => previous.map(user => user.user_id !== u.user_id ? user : {
      ...user, sections: { ...user.sections, ...Object.fromEntries(editableSectionKeys.map(section => [
        section, sectionAccessForLevel(section, "edit", permissionCatalog.view_fields, registeredFeatures[section]),
      ])) },
    }));
  };

  const handleQuickViewAll = (u: VisibilityUserRules) => {
    if (saving || !permissionCatalog || u.role === "admin") return;
    setVisibility(previous => previous.map(user => user.user_id !== u.user_id ? user : {
      ...user, sections: { ...user.sections, ...Object.fromEntries(editableSectionKeys.map(section => [
        section, sectionAccessForLevel(section, "view", permissionCatalog.view_fields, registeredFeatures[section]),
      ])) },
    }));
  };

  return (
    <PageLoadingBoundary scope="page" skeletonKey="settings" tab={tab} name="Settings" loading={!settingsLoaded && visibility.length === 0} error={Object.keys(loadErrors).length > 0}>
    <div
      style={{ paddingRight: "var(--tdo-settings-panel-w, 0px)" }}
      // Any click inside Settings (tabs, sheets, dialogs) folds the left sidebar away.
      onPointerDownCapture={() => window.dispatchEvent(new Event("collapseSidebar"))}
      className={`settings-surface settings-page w-full max-w-full overflow-x-hidden transition-[padding] duration-300 ease-out ${tab === "recycle" ? "xl:flex xl:h-full xl:min-h-0 xl:flex-col xl:overflow-hidden" : ""}`}
    >
    <div className={`w-full max-w-full px-3 pb-4 pt-3 sm:px-4 ${tab === "recycle" ? "flex min-h-0 flex-1 flex-col gap-3" : "space-y-3"}`}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <OrdersPageTitle><PanelTitle className="settings-title">Settings</PanelTitle></OrdersPageTitle>
        {isAdmin && <OrdersToolbar>
          <button type="button" onClick={() => void loadHotyonSettings()} className="btn-secondary inline-flex items-center gap-1.5">
            <Wrench size={13} className="shrink-0" />
            Hotyon Sync Settings
          </button>
        </OrdersToolbar>}
      </div>

      {msg && (
        <div className={`p-3 rounded-md text-xs flex items-center gap-2 ${msg.ok ? "settings-tone-neutral border" : "bg-red-500/10 settings-danger-text border border-red-500/25"}`}>
          {msg.ok ? <Check size={13} /> : <X size={13} />} {msg.text}
        </div>
      )}

      {Object.keys(loadErrors).length > 0 && (
        <div role="alert" className="rounded-md border border-red-500/25 bg-red-500/10 p-3 text-xs settings-danger-text">
          <p>Could not load: {Object.keys(loadErrors).join(", ")}. Displayed data may be out of date.</p>
          <button type="button" className="mt-2 underline" onClick={() => void loadAll()}>Retry loading</button>
        </div>
      )}

      {showHotyonSettings && createPortal(
        <>
          <div className="fixed inset-0 z-[9998] theme-overlay" onClick={() => setShowHotyonSettings(false)} />
          <div className="settings-surface fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 pointer-events-none">
            <div role="dialog" aria-modal="true" aria-label="Hotyon Sync Settings" className="pointer-events-auto flex max-h-[94vh] w-full max-w-[1120px] flex-col overflow-hidden rounded-md border border-dark-border/80 bg-dark-bg2 shadow-2xl">
              <div className="flex shrink-0 items-center justify-between border-b border-dark-border px-4 py-2.5">
                <div className="flex items-center gap-4">
                  <span className="settings-chip" data-tone="accent"><RefreshCw size={17} /></span>
                  <div>
                    <h2 className="settings-heading" data-tone="accent">Hotyon Sync Settings</h2>
                  </div>
                </div>
                <button type="button" aria-label="Close sync settings" onClick={() => setShowHotyonSettings(false)} className="settings-secondary h-8 w-8 shrink-0 !p-1.5"><X size={18} /></button>
              </div>

              <form className="flex-1 overflow-hidden" onSubmit={e => { e.preventDefault(); void saveHotyonSettings(); }}>
                <div className="flex max-h-[calc(94vh-154px)] flex-col overflow-hidden px-4 py-3">
                  {hotyonError && <div className="mb-4 rounded-md border border-red-500/20 bg-red-500/10 p-3 text-xs settings-danger-text">{hotyonError}</div>}

                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-dark-text3">
                      {hotyonLoading ? "Loading settings..." : `${hotyonRows.length} setting${hotyonRows.length === 1 ? "" : "s"}`}
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-md border border-dark-border">
                    <div className="grid min-w-[580px] grid-cols-[minmax(220px,0.45fr)_minmax(360px,1fr)] border-b border-dark-border bg-dark-bg3/60 text-xs font-bold uppercase tracking-wider text-dark-text3">
                      <div className="px-4 py-3"><HeaderPill label="Setting" /></div>
                      <div className="px-4 py-3"><HeaderPill label="Value" /></div>
                    </div>
                    <div className="max-h-[56vh] min-w-[580px] overflow-y-auto scrollbar-thin">
                      {<PageLoadingBoundary loading={Boolean(hotyonLoading)} compact skeleton={<PageSkeleton name="Hotyon sync settings" variant="detail" className="!min-h-0 !h-auto"><div>{Array.from({ length: 5 }, (_, index) => <div key={index} className="grid grid-cols-[minmax(220px,0.45fr)_minmax(360px,1fr)] border-b border-dark-border p-4"><SkBlock width="75%" height={16} /><SkBlock width="95%" height={36} /></div>)}</div></PageSkeleton>}>{(hotyonLoading) ? null : (hotyonRows.length === 0 ? (
                        <div className="px-4 py-12 text-center text-xs text-dark-text3">No sync settings found.</div>
                      ) : hotyonRows.map(row => {
                        const normalizedKey = row.key.trim().toUpperCase();
                        const isJson = hotyonMeta.json_keys.includes(normalizedKey);
                        const isRequired = hotyonMeta.required_keys.includes(normalizedKey);
                        const isSecret = row.is_secret || hotyonMeta.secret_keys.includes(normalizedKey);
                        const showSecret = Boolean(hotyonShowSecrets[row.id]);
                        return (
                          <div key={row.id} className="grid grid-cols-[minmax(220px,0.45fr)_minmax(360px,1fr)] border-b border-dark-border last:border-b-0">
                            <div className="border-r border-dark-border bg-dark-bg/40 px-4 py-3">
                              <div className="flex min-h-10 items-center gap-2">
                                <div className="min-w-0 flex-1 truncate font-mono text-xs font-bold text-dark-text">{normalizedKey}</div>
                                {isRequired && <span className="settings-chip shrink-0" data-tone="warm">Required</span>}
                              </div>
                              {isSecret && <div className="mt-1 text-xs font-semibold uppercase tracking-wider text-dark-text3">Secret value</div>}
                            </div>
                            <div className="px-4 py-3">
                              <div className="flex gap-2">
                                <div className="relative min-w-0 flex-1">
                                  {normalizedKey === "SYNC_MODE" ? (
                                    <select aria-label={normalizedKey} className="settings-field px-2.5 py-1.5 w-full text-xs" value={row.value || "dryrun"} onChange={e => updateHotyonRow(row.id, { value: e.target.value })} disabled={hotyonSaving}>
                                      <option value="dryrun">dryrun</option>
                                      <option value="update">update</option>
                                    </select>
                                  ) : isJson ? (
                                    <textarea aria-label={normalizedKey} rows={4} className="settings-field px-2.5 py-1.5 w-full resize-y font-mono text-xs" value={row.value} onChange={e => updateHotyonRow(row.id, { value: e.target.value })} placeholder="{}" disabled={hotyonSaving} />
                                  ) : (
                                    <input aria-label={normalizedKey} className="settings-field px-2.5 py-1.5 w-full pr-10 font-mono text-xs" type={isSecret && !showSecret ? "password" : "text"} value={row.value} onChange={e => updateHotyonRow(row.id, { value: e.target.value })} placeholder="Value" disabled={hotyonSaving} />
                                  )}
                                  {isSecret && normalizedKey !== "SYNC_MODE" && !isJson && (
                                    <button type="button" onClick={() => setHotyonShowSecrets(map => ({ ...map, [row.id]: !map[row.id] }))} aria-label={`${showSecret ? "Hide" : "Show"} ${normalizedKey}`} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" tabIndex={-1}>
                                      {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                                    </button>
                                  )}
                                </div>
                              </div>
                              {(row.updated_at || row.updated_by) && (
                                <div className="mt-2 flex items-center gap-2 truncate text-xs text-dark-text3">
                                  <Key size={11} /> Last saved{row.updated_by ? ` by ${row.updated_by}` : ""}{row.updated_at ? ` at ${row.updated_at}` : ""}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      }))}</PageLoadingBoundary>}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center justify-end gap-3 border-t border-dark-border bg-dark-bg3/30 px-4 py-2.5">
                  <button type="button" onClick={() => setShowHotyonSettings(false)} disabled={hotyonSaving} className="settings-secondary px-3"><X size={14} /> Cancel</button>
                  <button type="submit" disabled={hotyonLoading || hotyonSaving} className="settings-primary inline-flex items-center justify-center gap-2 px-3 text-xs"><Check size={15} /> {hotyonSaving ? "Saving..." : "Save Settings"}</button>
                </div>
              </form>
            </div>
          </div>
        </>, document.body
      )}
      <div className="shrink-0">
        {!inPanel && <div role="tablist" aria-label="Settings sections" className="flex gap-2 overflow-x-auto pb-1">
          {railsForUser(isPrimaryAdmin).map(t => (
            <button
              key={t.key}
              id={`settings-tab-${t.key}`}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              aria-current={tab === t.key ? "page" : undefined}
              aria-controls="settings-tab-panel"
              tabIndex={tab === t.key ? 0 : -1}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const tabs = railsForUser(isPrimaryAdmin);
                const index = tabs.findIndex(item => item.key === t.key);
                const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                  : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                const next = tabs[nextIndex].key;
                setTab(next);
                document.getElementById(`settings-tab-${next}`)?.focus();
              }}
              onClick={() => setTab(t.key)}
              className="settings-tab inline-flex shrink-0 items-center gap-2"
              data-tone={t.tone}
            >
              <span className="settings-tab-icon" data-tone={t.tone} aria-hidden="true"><t.icon size={15} /></span>
              <span className="settings-tab-text">
                <span className="settings-tab-label">{t.label}</span>
                <span className="settings-tab-sub">{t.hint}</span>
              </span>
            </button>
          ))}
        </div>}
      </div>

      <div id="settings-tab-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className={`w-full ${tab === "recycle" ? "flex min-h-0 flex-1 flex-col" : "space-y-3"}`}>
        <div className={`w-full ${tab === "recycle" ? "flex min-h-0 flex-1 flex-col" : "space-y-3"}`}>

          {tab === "menu" && <LazyPane label="dashboard menu tab"><DashboardMenuTab /></LazyPane>}

          {/* ── ACCESS CONTROL TAB ── */}
          {tab === "access" && (
            <div className="space-y-3">
              {menuError && <p role="alert" className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 text-xs text-dark-text2">Dashboard availability could not be loaded. Access changes are locked until Menu is refreshed.</p>}
              {/* Metrics cards */}
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <KpiCard tone="blue" icon={Users}       label="Total Users"    value={accessMetrics.total}  caption="Accounts in the directory" />
                <KpiCard tone="emerald" icon={Shield}   label="Full Access"    value={accessMetrics.full}   caption="Can view every dashboard" />
                <KpiCard tone="violet" icon={UserCheck} label="Custom Access"  value={accessMetrics.custom} caption="Partially scoped permissions" />
                <KpiCard tone="neutral" icon={Lock}     label="No Access"      value={accessMetrics.locked} caption="Locked out of all dashboards" />
              </div>

              {/* Toolbar */}
              <div className="settings-toolbar flex flex-wrap items-center justify-between gap-2">
                <div className="relative min-w-0 flex-1 basis-full sm:basis-48 sm:max-w-xs">
                  <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
                  <input
                    aria-label="Search access users" type="search" placeholder="Search users by name or email…"
                    value={userSearch} onChange={e => setUserSearch(e.target.value)}
                    className="input-field h-9 text-xs w-full pl-9 pr-8"
                  />
                  {userSearch && (
                    <button
                      onClick={() => setUserSearch("")}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {deactivatedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowDeactivated(v => !v)}
                      title={showDeactivated
                        ? "Hide accounts that are switched off in User Management"
                        : "Show accounts that are switched off in User Management"}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                        showDeactivated
                          ? "settings-tone-neutral"
                          : "border-dark-border2 bg-dark-bg3/60 text-dark-text2 hover:border-dark-border2 hover:text-dark-text"
                      }`}
                    >
                      {showDeactivated ? <Eye size={11} /> : <EyeOff size={11} />}
                      {deactivatedCount} deactivated
                    </button>
                  )}
                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() => bulkVisibleAccess("view")}
                        disabled={!permissionCatalog || saving || !filteredUsers.length}
                        className="settings-secondary settings-tone-accent"
                      >
                        <Check size={11} /> Grant All
                      </button>
                      <button
                        type="button"
                        onClick={() => bulkVisibleAccess("none")}
                        disabled={!permissionCatalog || saving || !filteredUsers.length}
                        className="settings-secondary settings-tone-danger"
                      >
                        <X size={11} /> Revoke All
                      </button>
                    </>
                  )}
                  <select aria-label="Copy access from user" value={cloneSourceId} onChange={event => setCloneSourceId(event.target.value)} className="input-field h-9 text-xs max-w-full sm:max-w-48">
                    <option value="">Copy access from…</option>
                    {visibility.filter(user => user.role !== "admin").map(user => <option key={user.user_id} value={user.user_id}>{user.name}</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={cloneVisibleAccess}
                    disabled={!cloneSourceId || !permissionCatalog || saving || !filteredUsers.some(user => user.user_id !== Number(cloneSourceId))}
                    className="settings-secondary py-1 px-2.5 text-xs flex items-center gap-1"
                  >
                    <Copy size={11} /> Clone
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const csvContent = "data:text/csv;charset=utf-8,"
                        + ["Name,Email,Role,Access"].join(",") + "\n"
                        + visibility.map(u => {
                          const active = availableDisplaySections.filter(s => s.universal || u.sections[s.section]?.can_view).map(s => s.key).join(";");
                          return `"${u.name}","${u.email}","${u.role}","${active}"`;
                        }).join("\n");
                      const encodedUri = encodeURI(csvContent);
                      const link = document.createElement("a");
                      link.setAttribute("href", encodedUri);
                      link.setAttribute("download", "tdo_user_access_permissions.csv");
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      flash("Permissions exported successfully");
                    }}
                    className="settings-secondary"
                  >
                    <FileText size={11} /> Export
                  </button>

                  <button type="button" onClick={() => void reloadSavedAccess()} disabled={saving || !permissionCatalog} className="settings-secondary py-1 px-3 text-xs">Reload Saved</button>
                  {isAdmin && (
                    <button aria-busy={Boolean(saving)} onClick={() => void saveAccess()} disabled={saving || !permissionCatalog} className="settings-primary py-1 px-3 text-xs">
                      <Shield size={11} />
                      {saving ? "Saving Changes..." : "Save Changes"}
                    </button>
                  )}
                </div>
              </div>

              {/* User Row Cards renderer */}
              {filteredUsers.length === 0 ? (
                <PageLoadingBoundary loading={!settingsLoaded && visibility.length === 0} compact skeleton={<PageSkeleton name="Users" variant="detail" className="!min-h-0 !h-auto"><SkCardGrid count={4} columns={1} cardHeight={96} /></PageSkeleton>}>{!(!settingsLoaded && visibility.length === 0) && (<div className="settings-card py-14 text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-md border border-dark-border2 bg-dark-bg3/50 text-dark-text3">
                    {!settingsLoaded && visibility.length === 0 ? <Users size={20} /> : <Users size={20} />}
                  </div>
                  {/* Before the first load lands, say so — "No users match"
                      on an empty, still-loading page read as a broken page. */}
                  {!settingsLoaded && visibility.length === 0 ? (
                    <>
                      <p className="text-xs font-semibold text-dark-text2">Loading users…</p>
                    </>
                  ) : (
                    <>
                      <p className="text-xs font-semibold text-dark-text2">No users match your search</p>
                      <p className="mt-1 text-xs text-dark-text3">Try a different name or email.</p>
                    </>
                  )}
                </div>)}</PageLoadingBoundary>
              ) : (
                <div className="space-y-2">
                  {filteredUsers.map((u, rowIndex) => {
                    const tone = rotationTone(rowIndex);
                    const adminInfo = adminUsers.find(au => au.id === u.user_id);
                    const isActive = adminInfo ? adminInfo.is_active : true;
                    // Resolved against the live department list for the same reason
                    // as the directory table: a deleted department must not survive
                    // here as a cached name on the user row.
                    const deptName = adminInfo ? deptNameFor(adminInfo) : null;

                    const activePerms = availableDisplaySections.map(page => {
                      const access = u.sections[page.section];
                      if (!page.universal && !access?.can_view && !access?.can_edit) return null;
                      return {
                        key: page.key, label: page.label, canEdit: !page.universal && Boolean(access?.can_edit),
                      };
                    }).filter(Boolean) as { key: string; label: string; canEdit: boolean }[];

                    const shownPerms = activePerms.slice(0, 6);
                    const hiddenPerms = activePerms.slice(6);
                    const remainingCount = hiddenPerms.length;
                    const editCount = activePerms.filter(p => p.canEdit).length;
                    const coverage = availableDisplaySections.length
                      ? Math.round((activePerms.length / availableDisplaySections.length) * 100)
                      : 0;

                    return (
                      <div
                        key={u.user_id}
                        role="button"
                        tabIndex={0}
                        aria-label={`Manage access for ${u.name}`}
                        onClick={() => openPageAccess(u)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPageAccess(u); }
                        }}
                        data-edge={tone}
                        className="settings-card settings-user-card group relative cursor-pointer p-3"
                      >

                        {/* ── Identity row ── */}
                        <div className="flex items-start gap-3 pl-1.5">
                          {/* The avatar is the only per-user colour, so rows stay calm to scan. */}
                          <div data-tone={tone} className="settings-avatar h-11 w-11 text-xs">
                            {u.name[0]?.toUpperCase()}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold leading-tight text-dark-text">{u.name}</div>
                            <div className="mt-0.5 truncate text-xs leading-snug text-dark-text2">{u.email}</div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <RoleBadge role={u.role} />
                              <StatusBadge active={isActive} />
                              {deptName && <DeptBadge name={deptName} />}
                            </div>
                          </div>

                          {/* ── Coverage summary ── */}
                          <div className="flex shrink-0 items-center gap-2.5">
                            <div className="hidden text-right sm:block">
                              <div className="flex items-center justify-end gap-3 text-xs tabular-nums text-dark-text2">
                                <span className="inline-flex items-center gap-1"><Eye size={10} className="text-dark-text3" /> {activePerms.length}</span>
                                <span className="inline-flex items-center gap-1"><Edit3 size={10} className="text-dark-text3" /> {editCount}</span>
                              </div>
                              <div className="mt-1.5 h-1 w-24 overflow-hidden rounded-full bg-dark-bg3">
                                <div
                                  style={{ width: `${coverage}%` }}
                                  className="h-full rounded-full settings-progress-fill transition-all duration-300"
                                />
                              </div>
                              <div className="mt-1 text-xs tabular-nums text-dark-text3">{coverage}% coverage</div>
                            </div>
                            <span className="settings-user-manage inline-flex items-center gap-1 text-xs font-medium">
                              <span className="hidden md:inline">Manage</span>
                              <ChevronRight size={14} className="shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
                            </span>
                          </div>
                        </div>

                        {/* ── Granted dashboards ── */}
                        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-dark-border/50 pl-1.5 pt-3">
                          <HeaderPill
                            label="Dashboards"
                            icon={LayoutDashboard}
                            tone="neutral"
                            trailing={`${activePerms.length}/${availableDisplaySections.length}`}
                          />
                          {activePerms.length === 0 ? (
                            <span className={`${PILL_BASE} border-dark-border bg-dark-bg3/50 text-dark-text3`}>
                              <Lock size={9} /> No dashboard access
                            </span>
                          ) : (
                            <>
                              {/* Neutral view grants and tinted edit grants keep write access distinct. */}
                              {shownPerms.map((perm, permIndex) => (
                                <span
                                  key={perm.key}
                                  data-tone={rotationTone(permIndex)}
                                  className={`${PILL_BASE} settings-chip-filled`}
                                >
                                  <span className="truncate">{perm.label}</span>
                                  {perm.canEdit && <Edit3 size={9} className="opacity-80" />}
                                </span>
                              ))}
                              {remainingCount > 0 && (
                                /* Hovering (or focusing) the counter reveals
                                   exactly which dashboards it stands for, so an
                                   admin never has to open the drawer just to
                                   read the rest of the list.
                                   No `title` here on purpose: the browser would
                                   draw its own unstyled tooltip on top of this
                                   one. `aria-label` gives assistive tech the
                                   same list without rendering anything. */
                                <span
                                  className="group/more relative inline-flex"
                                  tabIndex={0}
                                  aria-label={`${remainingCount} more: ${hiddenPerms.map(hp => `${hp.label}${hp.canEdit ? " (edit)" : ""}`).join(", ")}`}
                                >
                                  <span className={`${PILL_BASE} border-dark-border2 bg-dark-bg3/60 text-dark-text2 transition-colors hover:border-dark-accent/40 settings-accent-hover`}>
                                    +{remainingCount} more
                                  </span>
                                  <span
                                    role="tooltip"
                                    className="pointer-events-none absolute bottom-full right-0 z-30 mb-2 hidden w-max max-w-[300px] rounded-md border border-dark-border2 bg-dark-bg2 p-2 shadow-xl group-hover/more:block group-focus-within/more:block"
                                  >
                                    <span className="mb-2 block">
                                      <HeaderPill
                                        label={remainingCount === 1 ? "Also granted" : "Also granted"}
                                        icon={LayoutDashboard}
                                        tone="neutral"
                                        trailing={remainingCount}
                                      />
                                    </span>
                                    <span className="flex flex-wrap gap-1">
                                      {hiddenPerms.map((hp, hiddenIndex) => (
                                        <span
                                          key={hp.key}
                                          data-tone={rotationTone(shownPerms.length + hiddenIndex)}
                                          className={`${PILL_BASE} settings-chip-filled`}
                                        >
                                          {hp.label}
                                          {hp.canEdit && <Edit3 size={9} className="opacity-80" />}
                                        </span>
                                      ))}
                                    </span>
                                  </span>
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ── USER MANAGEMENT TAB ── */}
          {tab === "users" && (
            <div className="space-y-3">
              <div className="settings-toolbar flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <HeaderPill label="User Directory" icon={Users} tone="blue" trailing={filteredAdminUsers.length} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {/* Segmented view switch lives inline with the other controls.
                      It used to occupy a full-width bar of its own directly above
                      the table, which cost a whole row of vertical space for two
                      buttons. */}
                  {/* Search collapses to an icon until needed; it stays open while it holds text. */}
                  {userSearchOpen || userSearch ? (
                    <div className="settings-search-inline">
                      <Search size={14} aria-hidden="true" />
                      <input
                        autoFocus
                        aria-label="Search users"
                        type="search"
                        placeholder="Name or email…"
                        value={userSearch}
                        onChange={e => setUserSearch(e.target.value)}
                        onBlur={() => { if (!userSearch) setUserSearchOpen(false); }}
                        onKeyDown={e => { if (e.key === "Escape") { setUserSearch(""); setUserSearchOpen(false); } }}
                      />
                      {userSearch && (
                        <button type="button" aria-label="Clear search" onClick={() => { setUserSearch(""); setUserSearchOpen(false); }}><X size={13} /></button>
                      )}
                    </div>
                  ) : (
                    <button type="button" onClick={() => setUserSearchOpen(true)} aria-label="Search users" title="Search users" className="settings-icon-tool"><Search size={15} /></button>
                  )}
                  <div className="settings-segment" role="group" aria-label="Layout">
                    {([["list", ListIcon, "List view"], ["card", LayoutGrid, "Card view"]] as const).map(([v, Icon, label]) => (
                      <button key={v} type="button" onClick={() => setUsersView(v)} aria-pressed={usersView === v} aria-label={label} title={label}>
                        <Icon size={15} />
                      </button>
                    ))}
                  </div>
                  <select aria-label="Filter by department" value={deptFilter} onChange={e => setDeptFilter(e.target.value)} className="settings-field settings-select max-w-full">
                    <option value="">All Departments ({adminUsers.length})</option>
                    {unassignedCount > 0 && <option value="none">Unassigned ({unassignedCount})</option>}
                    {activeDepartments.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({deptMemberCounts.get(d.id) ?? 0})
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => setShowInactive(v => !v)} aria-pressed={showInactive} title={showInactive ? "Hide inactive users" : "Show inactive users"} className="settings-filter-pill">
                    <EyeOff size={13} /> Inactive
                  </button>
                  {isAdmin && (
                    <button onClick={() => setShowAdminAddUser(true)} className="settings-primary py-1 px-3">
                      <Plus size={11} /> Add User
                    </button>
                  )}
                </div>
              </div>

              {directoryError && (
                <div className="flex items-start gap-2.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs settings-warm-text">
                  <AlertTriangle size={14} className="mt-px shrink-0" />
                  <div>
                    <div className="font-semibold">{directoryError}</div>
                    <div className="mt-1 text-xs">The list may be incomplete. Retry to load the latest users.</div>
                  </div>
                  <button onClick={() => loadAll()} className="settings-secondary ml-auto shrink-0">
                    Retry
                  </button>
                </div>
              )}

              {filteredAdminUsers.length === 0 ? (
                <div className="settings-card text-center py-16">
                  <Users size={30} className="mx-auto mb-2 text-dark-text3 opacity-40" />
                  {/* Distinguish "your filters excluded everything" from "nothing
                      loaded at all" — the two need completely different actions. */}
                  {adminUsers.length === 0 ? (
                    <>
                      <p className="text-xs font-semibold text-dark-text3">
                        {directoryError ? "Users could not be loaded" : "No users exist yet"}
                      </p>
                      <p className="mt-1 text-xs text-dark-text3">
                        {directoryError
                          ? "Retry loading the directory."
                          : "Add a user to get started."}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-xs font-semibold text-dark-text3">
                        No users match the current filters
                      </p>
                      <p className="mt-1 text-xs text-dark-text3">
                        {adminUsers.length} user{adminUsers.length === 1 ? "" : "s"} hidden by the department
                        {!showInactive ? " and active-only" : ""} filter.
                      </p>
                      <button
                        onClick={() => { setDeptFilter(""); setShowInactive(true); }}
                        className="mt-3 inline-flex items-center rounded-md border border-dark-border bg-dark-bg3/50 px-3 py-1 text-xs font-semibold text-dark-text2 hover:border-dark-accent/40 settings-accent-hover"
                      >
                        Clear filters
                      </button>
                    </>
                  )}
                </div>
              ) : usersView === "list" ? (
                <div className="settings-card overflow-hidden border border-dark-border rounded-md shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
                  {/* The table keeps a min width and scrolls inside its own box, so
                      narrow viewports never push the whole dashboard sideways. */}
                  <div className="w-full overflow-x-auto">
                  <ColorableTable id="SettingsPage-1"><table className="w-full min-w-[1000px] table-fixed text-xs">
                    {/* Explicit widths keep the gaps between columns uniform.
                        Auto layout sized each column to its content, which is
                        what produced the wide, uneven spacing. */}
                    <colgroup>
                      <col className="w-[26%]" />
                      <col className="w-[12%]" />
                      <col className="w-[18%]" />
                      <col className="w-[12%]" />
                      <col className="w-[14%]" />
                      {isAdmin && <col className="w-[18%]" />}
                    </colgroup>
                    <thead>
                      <tr className="settings-user-head">
                        <ColumnHeader label="User" align="center" tone="violet" />
                        <ColumnHeader label="Role" align="center" tone="blue" />
                        <ColumnHeader label="Department" align="center" tone="amber" />
                        <ColumnHeader label="Status" align="center" tone="rose" />
                        <ColumnHeader label="Created" align="center" tone="emerald" />
                        {isAdmin && <ColumnHeader label="Actions" align="center" tone="orange" />}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-dark-border/40">
                      {filteredAdminUsers.map((u, rowIndex) => (
                        <tr key={u.id} className={`settings-user-row ${!u.is_active ? "opacity-60" : ""}`}>
                          <td className="py-2 px-3 align-middle">
                            <div className="mx-auto flex w-full max-w-[280px] items-center gap-3">
                              <div className="settings-avatar h-8 w-8 text-xs" data-tone={rotationTone(rowIndex)}>
                                {u.username[0]?.toUpperCase()}
                              </div>
                              <div className="min-w-0 text-left">
                                <div className="truncate text-xs font-semibold text-dark-text">{u.username}</div>
                                <div className="truncate text-xs text-dark-text3">{u.email}</div>
                              </div>
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center align-middle"><RoleBadge role={u.role} /></td>
                          <td className="py-2 px-3 text-center align-middle"><DeptBadge name={deptNameFor(u)} /></td>
                          <td className="py-2 px-3 text-center align-middle"><StatusBadge active={u.is_active} /></td>
                          <td className="py-2 px-3 text-center align-middle tabular-nums text-dark-text2">{formatCreatedAt(u.created_at)}</td>
                          {isAdmin && (
                            <td className="py-2 px-3 text-center align-middle">
                              {/* Edit stays centred under the header; delete sits apart at the far right. */}
                              <div className="grid grid-cols-[32px_minmax(0,1fr)_32px] items-center gap-2">
                                <span aria-hidden="true" />
                                <button onClick={() => openUserDrawer(u)} className="settings-secondary mx-auto whitespace-nowrap">
                                  Edit Settings
                                </button>
                                <button aria-busy={Boolean(deleteBusy === u.id)}
                                  onClick={() => requestDeleteUser(u)}
                                  disabled={(deleteBusy !== null || saving || u.id === auth.user?.id) || Boolean(deleteBusy === u.id)}
                                  title={u.id === auth.user?.id ? "You cannot delete your own account" : `Delete ${u.username} permanently`}
                                  aria-label={`Delete ${u.username}`}
                                  className={`settings-quiet-danger settings-icon-button ${Boolean(deleteBusy === u.id) ? "!w-auto gap-1.5 px-2" : ""}`}
                                >
                                  <Trash2 size={15} />
                                {Boolean(deleteBusy === u.id) && <span className="text-[10px]">Saving…</span>}</button>
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table></ColorableTable>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                  {filteredAdminUsers.map((u, cardIndex) => (
                    <div key={u.id} className={`settings-card settings-user-card min-w-0 flex flex-col justify-between p-3 gap-3 ${!u.is_active ? "opacity-60" : ""}`}>
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <div className="settings-avatar h-8 w-8 text-xs" data-tone={rotationTone(cardIndex)}>
                            {u.username[0]?.toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-xs text-dark-text">{u.username}</div>
                            <div className="truncate text-xs text-dark-text3">{u.email}</div>
                          </div>
                        </div>
                        <RoleBadge role={u.role} />
                      </div>

                      <div className="border-t border-dark-border/40 pt-2.5 space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2"><span className="text-dark-text3">Department:</span> <DeptBadge name={deptNameFor(u)} /></div>
                        <div className="flex items-center justify-between gap-2"><span className="text-dark-text3">Status:</span> <StatusBadge active={u.is_active} /></div>
                        <div className="flex items-center justify-between gap-2"><span className="text-dark-text3">Created:</span> <span className="tabular-nums text-dark-text3">{formatCreatedAt(u.created_at)}</span></div>
                      </div>

                      {isAdmin && (
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => openUserDrawer(u)} className="settings-secondary flex-1 justify-center py-1 text-xs">Edit Settings</button>
                          <button aria-busy={Boolean(deleteBusy === u.id)} type="button" onClick={() => requestDeleteUser(u)} disabled={(deleteBusy !== null || saving || u.id === auth.user?.id) || Boolean(deleteBusy === u.id)} aria-label={`Delete ${u.username}`} title={`Delete ${u.username} permanently`} className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg3/50 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-40 ${Boolean(deleteBusy === u.id) ? "!w-auto gap-1.5 px-2" : ""}`}>
                            <Trash2 size={14} />
                          {Boolean(deleteBusy === u.id) && <span className="text-[10px]">Saving…</span>}</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── STORE CONNECTIONS TAB ── */}
          {tab === "stores" && (
            <div className="space-y-3">
              <div className="settings-toolbar flex flex-wrap items-center justify-between gap-2">
                <HeaderPill label="Integrations" icon={Store} tone="orange" trailing={stores.length} />
                {isAdmin && (
                  <button aria-busy={Boolean(refreshing)} onClick={() => void refreshTokens()} disabled={refreshing} className="settings-primary py-1 px-3">
                    <RefreshCw size={11} />
                    {refreshing ? "Refreshing Tokens..." : "Refresh All Tokens"}
                  </button>
                )}
              </div>

              {/* Real Metrics Cards */}
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <KpiCard tone="blue" icon={Store}           label="Total Integrations" value={storeMetrics.total}     caption="Shopify stores configured" />
                <KpiCard tone="emerald" icon={Check}        label="Connected"          value={storeMetrics.connected} caption="Access token present" />
                <KpiCard tone="amber" icon={Key}            label="Missing Tokens"     value={storeMetrics.missing}   caption="Need re-authentication" />
                <KpiCard tone="rose" icon={AlertTriangle}   label="With Errors"        value={storeMetrics.error}     caption="Last sync reported a fault" />
              </div>

              {stores.length === 0 ? (
                <div className="settings-card py-14 text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-md border border-dark-border2 bg-dark-bg3/50 text-dark-text3">
                    <Store size={20} />
                  </div>
                  <p className="text-xs font-semibold text-dark-text2">No stores configured</p>
                  <p className="mt-1 text-xs text-dark-text3">Add a Shopify integration to get started.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {stores.map(s => (
                    <div key={s.id} className={`settings-card flex flex-col justify-between hover:border-dark-border2 transition-all p-3 gap-3 ${s.last_error ? "border-red-500/20 shadow-[0_0_15px_rgba(239,68,68,0.02)]" : ""}`}>
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <div className="w-8 h-8 rounded-md bg-dark-bg3 border border-dark-border flex items-center justify-center shrink-0">
                            <Store size={15} className="settings-accent-text" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="settings-heading"><span className="truncate">{s.store_name}</span></h3>
                            <p className="mt-1 truncate text-xs text-dark-text3">{s.shop_domain}</p>
                          </div>
                        </div>
                        {s.access_token ? (
                          <span className="settings-chip" data-tone="accent">Connected</span>
                        ) : (
                          <span className="settings-chip" data-tone="warm">Missing Token</span>
                        )}
                      </div>

                      <div className="border-t border-dark-border/40 pt-2.5 space-y-1 text-xs">
                        <div className="flex justify-between"><span className="text-dark-text3">API Version:</span> <span className="font-semibold text-dark-text">{s.api_version || "—"}</span></div>
                        {s.last_checked_at && <div className="flex justify-between"><span className="text-dark-text3">Last Checked:</span> <span className="text-dark-text2">{s.last_checked_at}</span></div>}
                      </div>

                      {s.last_error && (
                        <div className="p-2.5 rounded-md bg-red-500/5 border border-red-500/10 settings-danger-text text-xs truncate" title={s.last_error}>
                          Error: {s.last_error}
                        </div>
                      )}

                      <button onClick={() => setSelectedStore(s)} className="settings-secondary w-full justify-center py-1.5 text-xs">
                        Manage Connection
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── RECYCLE BIN TAB ── */}
          {/* Rendered only when the gate says so — belt and braces alongside
              the rail being hidden, so a stale `tab` value can never mount it. */}
          {tab === "recycle" && RECYCLE_BIN_ENABLED && isPrimaryAdmin && (
            <div className="min-h-0 flex-1">
              <LazyPane label="recycle bin tab"><RecycleBinTab /></LazyPane>
            </div>
          )}

          {/* ── SYNC ACTIVITY TAB ── */}
          {tab === "sync" && (
            <div className="space-y-3">
              <div className="settings-toolbar flex flex-wrap items-center justify-between gap-2">
                <HeaderPill label="Sync Activity" icon={Clock} tone="blue" trailing={syncLog.length} />
                <button onClick={() => void loadSyncPage(syncOffset)} disabled={syncLoading} className="settings-secondary py-1 px-3">
                  <RefreshCw size={11} /> Refresh Log
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
                <span role="status">{syncLoading ? "Loading sync history…" : `${syncLog.length ? syncOffset + 1 : 0}–${syncOffset + syncLog.length} · Page ${Math.floor(syncOffset / SYNC_PAGE_SIZE) + 1}`}</span>
                <button className="settings-secondary" disabled={syncLoading || syncOffset === 0 || !!loadErrors["Sync Activity"]} onClick={() => void loadSyncPage(syncOffset - SYNC_PAGE_SIZE)}>Previous</button>
                <button className="settings-secondary" disabled={syncLoading || !syncHasMore || !!loadErrors["Sync Activity"]} onClick={() => void loadSyncPage(syncOffset + SYNC_PAGE_SIZE)}>Next</button>
              </div>

              {/* Real Metrics Cards */}
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <KpiCard tone="blue" icon={Clock}           label="Runs on This Page" value={syncMetrics.total}     caption="Up to 50 runs per page" />
                <KpiCard tone="emerald" icon={Check}        label="Completed"        value={syncMetrics.completed} caption="Completed on this page" />
                <KpiCard tone="rose" icon={AlertTriangle}   label="Failed Runs"      value={syncMetrics.failed}    caption="Failed on this page" />
                <KpiCard tone="amber" icon={Database}       label="Products Synced"  value={syncMetrics.processed} caption="Items processed on this page" />
              </div>

              {<PageLoadingBoundary loading={Boolean(syncLog.length === 0 && syncLoading)} compact skeleton={<PageSkeleton name="Sync history" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={6} rowHeight={40} columns={[{"key":"0","label":"Time","kind":"text","width":"25%"},{"key":"1","label":"Source","kind":"text","width":"25%"},{"key":"2","label":"Status","kind":"text","width":"25%"},{"key":"3","label":"Details","kind":"text","width":"25%"}]} /></PageSkeleton>}>{(syncLog.length === 0 && syncLoading) ? null : (syncLog.length === 0 ? (
                <div className="settings-card py-14 text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-md border border-dark-border2 bg-dark-bg3/50 text-dark-text3">
                    <Database size={20} />
                  </div>
                  <p className="text-xs font-semibold text-dark-text2">No sync logs found</p>
                  <p className="mt-1 text-xs text-dark-text3">Runs will appear here once a sync has executed.</p>
                </div>
              ) : (
                <div className="settings-card border border-dark-border rounded-md bg-dark-bg2/10 p-3">
                  {/* Timeline Event Feed */}
                  <div className="relative border-l border-dark-border ml-2 pl-4 space-y-2">
                    {syncLog.map((log, index) => {
                      const isSuccess = log.status === "done" || log.status === "completed";
                      const isRunning = log.status === "running";
                      const dotColor = isSuccess ? "settings-accent-fill border-dark-border2" : isRunning ? "bg-amber-500 border-amber-500/30" : "bg-red-500 border-red-500/30";

                      return (
                        <div key={index} className="relative group cursor-pointer" onClick={() => setSelectedSyncLog(log)}>
                          {/* Timeline Dot Indicator */}
                          <div className={`absolute -left-[22px] top-1 w-2.5 h-2.5 rounded-full border-4 ${dotColor} transition-transform group-hover:scale-125`} />

                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 p-3 border border-dark-border bg-dark-bg2/40 hover:border-dark-border2 rounded-md transition-all">
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-xs text-dark-text">{log.sync_type || "System Sync"}</span>
                                <span className="settings-chip" data-tone={isSuccess ? "accent" : isRunning ? "warm" : "danger"}>
                                  {log.status}
                                </span>
                              </div>
                              <div className="text-xs text-dark-text3">{log.started_at || "—"}</div>
                            </div>
                            <div className="flex items-center gap-4 text-xs text-dark-text3 sm:text-right shrink-0">
                              <div>Items: <span className="font-bold text-dark-text font-mono">{log.items_synced ?? 0}</span></div>
                              <button className="settings-secondary">
                                View Logs
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}</PageLoadingBoundary>}
            </div>
          )}

        </div>
      </div>

      {/* ── Modals & Drawers ─────────────────────────────────── */}
      {deleteTarget && (
        <SettingsConfirmDialog
          title={`Do you really want to delete ${deleteTarget.username}?`}
          description="The account and its access permissions will be permanently removed. This cannot be undone."
          confirmLabel="Delete user"
          cancelLabel="Keep user"
          busy={deleteBusy !== null}
          error={deleteError}
          onConfirm={() => void deleteUser(deleteTarget)}
          onClose={closeDeleteUser}
        >
          <div className="rounded-md border border-dark-border bg-dark-bg3/40 px-3 py-2 text-xs">
            <div className="break-words font-medium text-dark-text">{deleteTarget.username}</div>
            <div className="break-all text-dark-text2">{deleteTarget.email}</div>
          </div>
        </SettingsConfirmDialog>
      )}
      {showAdminAddUser && permissionCatalog && <AdminCreateUserModal catalog={{ ...permissionCatalog, sections: editableSectionKeys }} departments={activeDepartments} onClose={() => setShowAdminAddUser(false)} onCreated={loadAll} />}
      {/* Sub-Permissions Configuration Popup (launched from a drawer row) */}
      {(() => {
        if (!subPermTarget) return null;
        const targetUser = visibility.find(v => v.user_id === subPermTarget.userId);
        const targetPage = displaySections.find(p => p.key === subPermTarget.sectionKey);
        if (!targetUser || !targetPage || !targetPage.enabled || targetPage.adminOnly || !permissionCatalog) return null;
        const targetAccess = targetUser.sections[targetPage.section] || { can_view: false, can_edit: false };
        return (
          <SubPermissionsModal
            appearance="settings"
            defaultSize={subPermTarget.defaultSize}
            isOpen
            onClose={() => setSubPermTarget(null)}
            sectionKey={targetPage.section}
            sectionLabel={targetPage.label}
            sectionIcon={targetPage.icon}
            userName={targetUser.name}
            access={targetAccess}
            tabs={SECTION_TABS_CONFIG[targetPage.section]}
            features={registeredFeatures[targetPage.section] || []}
            featureViewAllowed={hasFeatureViewAccess(targetPage.section, targetUser.sections, featureViewSections)}
            disabled={saving || !permissionCatalog}
            onToggle={(field: AccessField) => toggleAccess(targetUser.user_id, targetPage.section, field as any)}
            onBulkSet={(enabled: boolean) => setSectionSubPerms(targetUser.user_id, targetPage.section, enabled)}
            onBulkSetKeys={(keys: AccessField[], enabled: boolean) => setSectionKeys(targetUser.user_id, targetPage.section, keys, enabled)}
            linkedAccess={Object.fromEntries((LINKED_TABS[targetPage.section] || []).map(tab => [tab.section, targetUser.sections[tab.section]]))}
            onToggleLinked={(section, field) => toggleAccess(targetUser.user_id, section, field as any)}
          />
        );
      })()}

      {/* One permission list keeps every dashboard's controls aligned. */}
      <ResizablePopup
        isOpen={!!editingPermissionUser}
        dismissOnEscape={!subPermTarget}
        dimBackdrop={!subPermTarget}
        onClose={closePageAccess}
        title={`Page Access — ${editingPermissionUser?.name || ""}`}
        icon={Shield}
        headerActions={
          <div role="group" aria-label="Switch user" className="flex items-center gap-1.5">
            <button type="button" aria-label="Previous user" title={previousAccessUser?.name ?? "Previous user"}
              disabled={!previousAccessUser || accessSaveBusy || Boolean(subPermTarget)}
              onClick={() => switchPageAccessUser(previousAccessUser)} className="settings-icon-tool disabled:cursor-not-allowed disabled:opacity-40">
              <ChevronLeft size={16} aria-hidden />
            </button>
            <button type="button" aria-label="Next user" title={nextAccessUser?.name ?? "Next user"}
              disabled={!nextAccessUser || accessSaveBusy || Boolean(subPermTarget)}
              onClick={() => switchPageAccessUser(nextAccessUser)} className="settings-icon-tool disabled:cursor-not-allowed disabled:opacity-40">
              <ChevronRight size={16} aria-hidden />
            </button>
          </div>
        }
        footer={
          <div className="flex items-center justify-between gap-3">
            <span role="status" className="settings-autosave" data-state={accessSaveStatus}>
              {accessSaveStatus === "saving" ? <><RefreshCw size={12} /> Saving…</>
                : accessSaveStatus === "error" ? <>Not saved. <button type="button" className="underline" onClick={() => { setAutoSave("idle"); void saveAccess({ quiet: true }); }}>Try again</button></>
                : accessSaveStatus === "saved" ? <><Check size={12} /> Saved · live for this user</>
                : <>Changes save automatically</>}
            </span>
            <button onClick={closePageAccess} className="settings-primary justify-center px-4 text-xs"><Check size={13} /> Done</button>
          </div>
        }
      >
        {editingPermissionUser && (() => {
          const u = visibility.find(val => val.user_id === editingPermissionUser.user_id);
          if (!u) return null;

          type AccessPage = typeof displaySections[0] & { folder?: string; linked?: boolean };
          type AccessBlock = { label?: string; pages: AccessPage[] };
          const query = accessSearch.trim().toLowerCase();
          const matches = (s: AccessPage) =>
            !query || s.label.toLowerCase().includes(query) || s.description.toLowerCase().includes(query);

          // Same categories, workspaces and names as the sidebar (built from the same menu tree).
          const pageByKey = new Map(displaySections.map(page => [page.key, page]));
          const pathById = new Map(dashboards.map(item => [item.id, item.path]));
          const placed = new Set<string>();
          const byGroup = new Map<string, { standalone: AccessPage[]; workspaces: AccessBlock[] }>();
          const bucket = (group: string) => {
            if (!byGroup.has(group)) byGroup.set(group, { standalone: [], workspaces: [] });
            return byGroup.get(group)!;
          };
          const linkedSections = new Set(Object.values(LINKED_TABS).flat().map(tab => tab.section));
          const take = (leaf: SettingsMenuItem, group: string, folder?: string): AccessPage[] => {
            const page = leaf.dashboardId ? pageByKey.get(leaf.dashboardId) : undefined;
            // Chargeback Risk is a tab of Customers and Support with its own permission; Orders lists it as a page.
            if (page && leaf.tabKey && linkedSections.has(leaf.tabKey)) {
              return [{ ...page, key: `linked:${leaf.tabKey}`, section: leaf.tabKey, label: leaf.label, group, folder,
                icon: dashboardIcon("Shield"), sharedWith: [], linked: true }];
            }
            if (!page || placed.has(page.key)) return [];
            placed.add(page.key);
            return [{ ...page, label: leaf.label, group, folder }];
          };
          for (const item of accessMenu) {
            const generic = GENERIC_TEMPLATE_PATHS.has(pathById.get(item.dashboardId || "") || "");
            const group = AI_TEMPLATE_PATHS.includes(pathById.get(item.dashboardId || "") || "") ? "New dashboard" : generic ? "Generic Template" : (item.group || "Other");
            const pages: AccessPage[] = [];
            // Sub-folders (Tool Tab, Reference data) keep their name, like the sidebar.
            const collect = (list: SettingsMenuItem[], folder?: string) => list.forEach(child =>
              child.children ? collect(child.children, child.label) : pages.push(...take(child, group, folder)));
            collect(item.children || [item]);
            if (!pages.length) continue;
            if (item.children) bucket(group).workspaces.push({ label: item.label, pages });
            else bucket(group).standalone.push(...pages);
          }
          // The sidebar lists Audit under Generic Template as "Audit Template" (it is "Google health" in Listing).
          const auditPage = pageByKey.get("audit");
          if (auditPage) bucket("Generic Template").standalone.push({ ...auditPage, label: "Audit Template", group: "Generic Template" });
          // A permission with no page of its own (Analytics & SEO Audit) sits with the pages that own it.
          for (const page of displaySections) {
            if (placed.has(page.key)) continue;
            const owners = capabilities.find(item => `permission:${item.section}` === page.key)?.owner_sections || [];
            // The best host holds the most owners (Marketing has Content and SEO; Admin's Connections shares only "content").
            let host: { group: string; pages: AccessPage[] } | undefined;
            let best = 0;
            for (const [group, { standalone, workspaces }] of byGroup) {
              for (const pages of [...workspaces.map(block => block.pages), standalone]) {
                const score = owners.filter(owner => pages.some(item => item.section === owner)).length;
                if (score > best) { best = score; host = { group, pages }; }
              }
            }
            placed.add(page.key);
            if (host) host.pages.push({ ...page, group: host.group });
            else bucket(page.group || "Other").standalone.push(page);
          }
          for (const item of ADMIN_ONLY_SIDEBAR_PAGES) {
            bucket(item.group).standalone.push({
              key: `admin-only:${item.group}`, section: `admin_only_${item.group}`, label: item.label, description: item.description,
              group: item.group, icon: dashboardIcon(item.icon), enabled: true, adminOnly: true, universal: false, sharedWith: [],
            });
          }
          const az = (a: AccessPage, b: AccessPage) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
          const groupedSections = [...byGroup]
            .sort(([a], [b]) => {
              const ia = ACCESS_GROUP_ORDER.indexOf(a), ib = ACCESS_GROUP_ORDER.indexOf(b);
              return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
            })
            .map(([group, { standalone, workspaces }]) => {
              // Dashboards switched off in Menu are not offered here; they reappear live when enabled.
              const keep = (page: AccessPage) => page.enabled && matches(page);
              const blocks: AccessBlock[] = [
                { pages: standalone.filter(keep).sort(az) },
                ...workspaces.map(block => ({ label: block.label, pages: block.pages.filter(keep) })),
              ].filter(block => block.pages.length > 0);
              return { group, blocks, sections: blocks.flatMap(block => block.pages) };
            })
            .filter(item => item.sections.length > 0);

          const granted = availableDisplaySections.filter(s => s.universal || u.sections[s.section]?.can_view).length;
          const editable = availableDisplaySections.filter(s => !s.universal && u.sections[s.section]?.can_edit).length;
          const totalPages = availableDisplaySections.length;
          const renderRow = (page: typeof displaySections[0] & { linked?: boolean }, tree?: "mid" | "last", nested = false, rail = false) => {
            const access = page.universal ? { can_view: true, can_edit: false } : u.sections[page.section] || { can_view: false, can_edit: false };
            const sectionTabs = SECTION_TABS_CONFIG[page.section];
            const features = registeredFeatures[page.section] || [];
            const hasSubOptions = sectionHasSubOptions(page.section, sectionTabs, features);
            const subCounts = countEnabledSubPerms(access, page.section, sectionTabs, features);
            const rowDisabled = !page.enabled || page.adminOnly || page.universal || saving || !permissionCatalog || !editableSections.has(page.section);
            const unavailableClass = !page.enabled ? "select-none opacity-50 blur-[1px]" : "";
            return (
              <fieldset
                key={page.key}
                disabled={rowDisabled}
                aria-disabled={!page.enabled || page.adminOnly || page.universal}
                className="settings-access-row min-w-0"
                data-nested={nested || undefined}
              >
                <legend className="sr-only">{page.label} access</legend>
                {tree && <span aria-hidden="true" className="settings-access-tree" data-tree={tree} data-rail={rail || undefined} />}
                <div className="settings-access-name min-w-0" data-tree={tree}>
                  <div className={`flex min-w-0 items-center gap-2 ${unavailableClass}`}>
                    <page.icon size={15} className="shrink-0 text-dark-text3" />
                    <span title={page.sharedWith.length ? `${page.description}\nShared with ${page.sharedWith.join(", ")}` : page.description} className="truncate text-xs font-medium text-dark-text">{page.label}</span>
                  </div>
                  {(!page.enabled || page.adminOnly) && (
                    <span className="settings-access-status mt-0.5 inline-flex items-center gap-1 text-xs text-dark-text2"
                      title={!page.enabled ? "Turned off in Menu. Saved permissions are kept." : undefined}>
                      {!page.enabled ? <EyeOff size={12} /> : <Lock size={12} />}
                      {!page.enabled ? "Disabled in Menu" : "Administrators only"}
                    </span>
                  )}
                </div>
                <div className={`flex items-center justify-center ${unavailableClass}`}>
                  <ToggleSwitch
                    tone="emerald"
                    label={`View ${page.label}`}
                    checked={Boolean(access.can_view)}
                    disabled={rowDisabled}
                    onChange={() => toggleAccess(u.user_id, page.section, "can_view")}
                  />
                </div>
                <div className={`flex items-center justify-center ${unavailableClass}`}>
                  <ToggleSwitch
                    label={`Edit ${page.label}`}
                    checked={Boolean(access.can_edit)}
                    disabled={rowDisabled || !access.can_view}
                    onChange={() => toggleAccess(u.user_id, page.section, "can_edit")}
                  />
                </div>
                <div className={`flex min-w-0 items-center justify-center ${unavailableClass}`}>
                  {/* Every assignable dashboard can be configured, even with only a main page. */}
                  {!page.linked && (hasSubOptions || (!page.universal && !page.adminOnly)) ? (
                    <button
                      type="button"
                      onClick={event => {
                        const popup = event.currentTarget.closest<HTMLElement>('[role="dialog"]');
                        setSubPermTarget({
                          userId: u.user_id,
                          sectionKey: page.key,
                          defaultSize: popup ? { w: popup.offsetWidth, h: popup.offsetHeight } : undefined,
                        });
                      }}
                      disabled={rowDisabled || !hasFeatureViewAccess(page.section, u.sections, featureViewSections)}
                      aria-label={`Configure sub-permissions for ${page.label}; ${subCounts.enabled} of ${subCounts.total} enabled`}
                      title={`Configure ${page.label} sub-permissions (${subCounts.enabled}/${subCounts.total})`}
                      className="settings-secondary settings-access-configure"
                    >
                      <Sliders size={16} className="shrink-0" />
                      <span className="settings-access-configure-label">Configure</span>
                      {subCounts.total > 0 && <span className="settings-access-configure-label tabular-nums text-dark-text3">{subCounts.enabled}/{subCounts.total}</span>}
                    </button>
                  ) : (
                    <span className="px-2 text-dark-text3" aria-label="No sub-permissions">—</span>
                  )}
                </div>
              </fieldset>
            );
          };

          return (
            <div className="settings-access-panel space-y-3 text-xs">
              <div className="settings-access-summary flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="settings-avatar h-8 w-8 text-xs" data-tone={rotationTone(Math.max(0, filteredUsers.findIndex(item => item.user_id === editingPermissionUser.user_id)))} aria-hidden="true">
                    {editingPermissionUser.name[0]?.toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-dark-text">{editingPermissionUser.name}</div>
                    <div className="truncate text-xs text-dark-text3">{editingPermissionUser.email}</div>
                  </div>
                  <RoleBadge role={editingPermissionUser.role} />
                </div>
                <div className="flex flex-wrap items-center gap-2 tabular-nums text-dark-text2">
                  <span className="inline-flex items-center gap-1.5"><Eye size={13} /> {granted}/{totalPages} view</span>
                  <span className="inline-flex items-center gap-1.5"><Edit3 size={13} /> {editable} edit</span>
                </div>
              </div>

              <div className="settings-access-actions flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleQuickViewAll(editingPermissionUser!)}
                  disabled={saving || !permissionCatalog}
                  className="settings-secondary" data-tone="emerald"
                >
                  <Eye size={12} /> Grant View All
                </button>
                <button
                  onClick={() => handleQuickEditAll(editingPermissionUser!)}
                  disabled={saving || !permissionCatalog}
                  className="settings-secondary" data-tone="violet"
                >
                  <Edit3 size={12} /> Grant Edit All
                </button>
                <button
                  onClick={() => {
                    if (saving || !permissionCatalog) return;
                    setVisibility(prev => prev.map(pu => {
                      if (pu.user_id !== editingPermissionUser!.user_id) return pu;
                      const sections = { ...pu.sections };
                      editableSectionKeys.forEach(section => { sections[section] = sectionAccessForLevel(section, "none", permissionCatalog.view_fields, registeredFeatures[section]); });
                      return { ...pu, sections };
                    }));
                  }}
                  disabled={saving || !permissionCatalog}
                  className="settings-secondary" data-tone="rose"
                >
                  <X size={12} /> Revoke All
                </button>
                <div className="relative min-w-0 flex-1 basis-52">
                  <Search size={12} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
                  <input
                    value={accessSearch}
                    onChange={e => setAccessSearch(e.target.value)}
                    aria-label="Filter dashboards"
                    placeholder="Filter dashboards…"
                    className="settings-field px-2.5 py-1.5 w-full pl-9 pr-10 text-xs"
                  />
                  {accessSearch && (
                    <button
                      onClick={() => setAccessSearch("")}
                      aria-label="Clear filter"
                      className="settings-secondary settings-access-clear absolute right-1 top-1/2 -translate-y-1/2 w-8 !p-1"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {groupedSections.length === 0 && (
                <p className="py-8 text-center text-xs text-dark-text3">
                  No dashboard matches &ldquo;{accessSearch}&rdquo;.
                </p>
              )}

              {groupedSections.length > 0 && (() => {
                type Line =
                  | { kind: "group"; group: string; entry: typeof groupedSections[0]; groupIndex: number }
                  | { kind: "workspace"; group: string; label: string; pages: AccessPage[] }
                  | { kind: "folder"; group: string; workspace?: string; label: string; pages: AccessPage[]; tree?: "mid" | "last" }
                  | { kind: "row"; group: string; workspace?: string; folder?: string; page: AccessPage; tree?: "mid" | "last"; nested: boolean; rail: boolean };

                // Flatten the sidebar tree into one list of rows, in order.
                const lines: Line[] = [];
                groupedSections.forEach((entry, groupIndex) => {
                  lines.push({ kind: "group", group: entry.group, entry, groupIndex });
                  entry.blocks.forEach(block => {
                    type Entry = { page: AccessPage } | { folder: string; pages: AccessPage[] };
                    const entries: Entry[] = [];
                    for (const page of block.pages) {
                      const prev = entries[entries.length - 1];
                      if (!page.folder) entries.push({ page });
                      else if (prev && "folder" in prev && prev.folder === page.folder) prev.pages.push(page);
                      else entries.push({ folder: page.folder, pages: [page] });
                    }
                    if (block.label) lines.push({ kind: "workspace", group: entry.group, label: block.label, pages: block.pages });
                    entries.forEach((item, index) => {
                      const tree = block.label ? (index === entries.length - 1 ? "last" : "mid") : undefined;
                      if ("page" in item) {
                        lines.push({ kind: "row", group: entry.group, workspace: block.label, page: item.page, tree, nested: false, rail: false });
                        return;
                      }
                      lines.push({ kind: "folder", group: entry.group, workspace: block.label, label: item.folder, pages: item.pages, tree });
                      item.pages.forEach((page, pageIndex) => lines.push({
                        kind: "row", group: entry.group, workspace: block.label, folder: item.folder, page,
                        tree: pageIndex === item.pages.length - 1 ? "last" : "mid", nested: true, rail: tree === "mid",
                      }));
                    });
                  });
                });

                // Split into three columns of equal height (estimated row heights), breaking between rows.
                const heightOf = (line: Line) => line.kind === "group" ? 48 : line.kind === "workspace" ? 34 : line.kind === "folder" ? 30
                  : line.page.adminOnly || !line.page.enabled ? 58 : 49;
                const total = lines.reduce((sum, line) => sum + heightOf(line), 0);
                const columns: Line[][] = [[], [], []];
                let used = 0;
                for (const line of lines) {
                  const h = heightOf(line);
                  columns[Math.min(2, Math.floor((used + h / 2) / (total / 3)))].push(line);
                  used += h;
                }
                // A heading never ends a column; it moves down with the rows it introduces.
                for (let c = 0; c < 2; c++) {
                  while (columns[c].length && columns[c][columns[c].length - 1].kind !== "row") columns[c + 1].unshift(columns[c].pop()!);
                }
                const shownColumns = columns.filter(column => column.length);

                const renderGroupHeader = (entry: typeof groupedSections[0], groupIndex: number) => {
                  const { group, sections } = entry;
                  const t = GROUP_TONES[group] || GROUP_TONES.Other;
                  const editableGroup = sections.filter(section => section.enabled && !section.adminOnly && !section.universal);
                  const groupGranted = editableGroup.filter(s => u.sections[s.section]?.can_view).length;
                  const groupEditable = editableGroup.filter(s => u.sections[s.section]?.can_edit).length;
                  const allViewOn = editableGroup.length > 0 && groupGranted === editableGroup.length;
                  const allEditOn = editableGroup.length > 0 && groupEditable === editableGroup.length;

                  /* Flip a whole category in one click. Each button is its own
                     switch: pressed means "everything in this category is on",
                     clicking again clears it. `toggleAccess` still runs per row,
                     so the cascade rules (edit implies view, view implies tabs)
                     apply exactly as they would on a manual toggle. */
                  const setGroup = (field: "can_view" | "can_edit", turnOn: boolean) =>
                    [...new Set(editableGroup.map(section => section.section))].forEach(section => {
                      const on = Boolean(u.sections[section]?.[field]);
                      if (on !== turnOn) toggleAccess(u.user_id, section, field);
                    });
                  return (
                    <div className="settings-access-section" key={`group-${group}`}>
                      <h4 id={`settings-access-group-${groupIndex}`} className="min-w-0">
                        <HeaderPill label={group} icon={t.icon} tone={t.headerTone} trailing={`${groupGranted}/${editableGroup.length}`} className="min-w-0 max-w-full" />
                      </h4>
                      <div className="flex justify-center">
                        <button type="button" disabled={!editableGroup.length || saving || !permissionCatalog} aria-pressed={allViewOn}
                          aria-label={allViewOn ? `Remove view access to all ${group} dashboards` : `Give view access to all ${group} dashboards`}
                          title={allViewOn ? `Remove view access to all ${group} dashboards` : `Give view access to all ${group} dashboards`}
                          onClick={() => setGroup("can_view", !allViewOn)} className="settings-access-group-toggle" data-tone={allViewOn ? "emerald" : "neutral"}>
                          <Eye size={13} />
                        </button>
                      </div>
                      <div className="flex justify-center">
                        <button type="button" disabled={!editableGroup.length || saving || !permissionCatalog} aria-pressed={allEditOn}
                          aria-label={allEditOn ? `Remove edit access to all ${group} dashboards` : `Give edit access to all ${group} dashboards`}
                          title={allEditOn ? `Remove edit access to all ${group} dashboards` : `Give edit access to all ${group} dashboards`}
                          onClick={() => setGroup("can_edit", !allEditOn)} className="settings-access-group-toggle" data-tone={allEditOn ? "violet" : "neutral"}>
                          <Edit3 size={13} />
                        </button>
                      </div>
                      <span />
                    </div>
                  );
                };
                const folderHeader = (label: string, count: number | undefined, tree: "mid" | "last" | undefined, key: string) => (
                  <div key={key} className="settings-access-folder text-xs font-semibold text-dark-text">
                    {tree && <span aria-hidden="true" className="settings-access-tree" data-tree={tree} />}
                    <FolderOpen size={13} className="shrink-0 text-dark-text3" />
                    <span className="truncate">{label}</span>
                    {count !== undefined && <span className="tabular-nums font-normal text-dark-text3">{count}</span>}
                  </div>
                );
                const workspaceHeader = (label: string, pages: AccessPage[] | undefined, key: string) => (
                  <div key={key} className="settings-access-workspace text-xs font-semibold text-dark-text">
                    <FolderOpen size={14} className="shrink-0 text-dark-text3" />
                    <span className="truncate">{label}</span>
                    {pages && <span className="ml-auto tabular-nums font-normal text-dark-text3">
                      {pages.filter(page => page.universal || u.sections[page.section]?.can_view).length}/{pages.length} view
                    </span>}
                  </div>
                );
                // Where a column starts mid-category, name the category and workspace it belongs to.
                const continuation = (first: Line, column: number) => {
                  if (first.kind === "group") return null;
                  const t = GROUP_TONES[first.group] || GROUP_TONES.Other;
                  const workspace = first.kind === "workspace" ? undefined : first.workspace;
                  const folder = first.kind === "row" ? first.folder : undefined;
                  return (
                    <>
                      <div className="settings-access-section" key={`cont-group-${column}`}>
                        <HeaderPill label={first.group} icon={t.icon} tone={t.headerTone} className="min-w-0 max-w-full" />
                        <span /><span /><span />
                      </div>
                      {workspace && workspaceHeader(workspace, undefined, `cont-ws-${column}`)}
                      {first.kind === "row" && folder && folderHeader(folder, undefined, first.rail ? "mid" : "last", `cont-folder-${column}`)}
                    </>
                  );
                };

                return (
                  <div className="settings-access-flow">
                    <div className="settings-access-flow-head" aria-hidden="true">
                      {shownColumns.map((_, index) => <div key={index} className="settings-access-columns" data-col={index}>
                        <div />
                        <div className="flex justify-center"><HeaderPill label="View" tone="emerald" /></div>
                        <div className="flex justify-center"><HeaderPill label="Edit" tone="violet" /></div>
                        <div className="flex justify-center"><span className="settings-access-configure-label"><HeaderPill label="Configure" tone="orange" /></span><Sliders size={15} className="settings-access-configure-icon" /></div>
                      </div>)}
                    </div>
                    <div className="settings-access-multicol">
                      {shownColumns.map((column, columnIndex) => (
                        <div className="settings-access-ledger" key={columnIndex}>
                          {columnIndex > 0 && continuation(column[0], columnIndex)}
                          {column.map((line, lineIndex) => {
                            const key = `${columnIndex}-${lineIndex}`;
                            if (line.kind === "group") return renderGroupHeader(line.entry, line.groupIndex);
                            if (line.kind === "workspace") return workspaceHeader(line.label, line.pages, key);
                            if (line.kind === "folder") return folderHeader(line.label, line.pages.length, line.tree, key);
                            return <React.Fragment key={key}>{renderRow(line.page, line.tree, line.nested, line.rail)}</React.Fragment>;
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })()}
      </ResizablePopup>

      {/* User Editing Drawer */}
      <ResizablePopup
        isOpen={!!editingUser}
        onClose={() => setEditingUser(null)}
        title={`User Administration — ${editingUser?.username || ""}`}
        icon={Users}
      >
        {editingUser && (
          <div className="space-y-3 text-xs">
            <div className="flex items-start gap-3 rounded-md border border-dark-border bg-dark-bg3/30 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border settings-tone-accent text-xs font-bold">
                {editingUser.username[0]?.toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-dark-text">{editingUser.username}</div>
                <div className="truncate text-xs text-dark-text3">{editingUser.email}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <RoleBadge role={editingUser.role} />
                  <StatusBadge active={editingUser.is_active} />
                </div>
              </div>
              <div className="shrink-0 text-right text-xs leading-relaxed text-dark-text3">
                <div className="uppercase tracking-wide opacity-70">Created</div>
                <div className="tabular-nums">{formatCreatedAt(editingUser.created_at)}</div>
              </div>
            </div>

            <DrawerSection title="Access" subtitle="Role & department">
              <DrawerField label="Role">
                <div className="relative">
                  <select
                    value={editingUser.role}
                    onChange={e => changeRole(editingUser.id, e.target.value)}
                    className="settings-field px-2.5 py-1.5 w-full pr-8 appearance-none cursor-pointer text-xs"
                  >
                    <option value="admin">Admin</option>
                    <option value="manager">Manager</option>
                    <option value="employee">Employee</option>
                    {/* `user` is a valid role in authz.VALID_ROLES and 7 accounts
                        currently hold it. Without this option the select had no
                        match for them and the browser fell back to displaying
                        "Admin" — misreporting the role, and risking an
                        accidental escalation on the next save. */}
                    <option value="user">User</option>
                  </select>
                  <ChevronDown size={12} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-dark-text3 pointer-events-none" />
                </div>
              </DrawerField>

              <DrawerField label="Department">
                <div className="relative">
                  <select
                    /* Coerced through the live map: a department deleted while this
                       drawer was open falls back to "None" instead of rendering a
                       value with no matching option. */
                    aria-label="User department"
                    value={editingUser.department_id != null && departmentNameById.has(editingUser.department_id)
                      ? String(editingUser.department_id)
                      : ""}
                    onChange={e => {
                      const val = e.target.value;
                      const d = activeDepartments.find(x => String(x.id) === val);
                      assignUserToDept(editingUser.id, val ? Number(val) : null, d ? d.name : "None");
                    }}
                    className="settings-field px-2.5 py-1.5 w-full pr-8 appearance-none cursor-pointer text-xs"
                  >
                    <option value="">None</option>
                    {activeDepartments.map(d => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={12} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-dark-text3 pointer-events-none" />
                </div>
              </DrawerField>
            </DrawerSection>

            <DrawerSection title="Account status">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-dark-text">
                    {editingUser.is_active ? "Account is active" : "Account is deactivated"}
                  </div>
                  <div className="mt-0.5 text-xs text-dark-text3">Deactivated accounts cannot sign in.</div>
                </div>
                <button
                  onClick={() => toggleUserActive(editingUser)}
                  disabled={editingUser.id === auth.user?.id}
                  className="settings-secondary shrink-0"
                  data-tone={editingUser.is_active ? "danger" : "accent"}
                >
                  {editingUser.is_active ? "Deactivate Account" : "Activate Account"}
                </button>
              </div>
            </DrawerSection>

            <div className="border-t border-dark-border/40 pt-4 space-y-4">
              <h3 className="settings-heading">Security</h3>

              {/* Username change */}
              <div className="border border-dark-border bg-dark-bg3/30 rounded-md p-3 space-y-3">
                <div className="flex items-center gap-2 mb-1">
                  <Edit3 size={14} className="settings-accent-text" />
                  <span className="text-xs font-semibold text-dark-text">Change Username</span>
                </div>
                {usernameErr && <div className="p-2 bg-red-500/10 border border-red-500/20 rounded text-xs settings-danger-text">{usernameErr}</div>}
                {usernameDone && <div className="p-2 settings-tone-neutral border rounded text-xs settings-accent-text">Username updated.</div>}
                <form onSubmit={handleDrawerChangeUsername} className="space-y-3">
                  <input
                    className="settings-field px-2.5 py-1.5 w-full text-xs"
                    type="text"
                    aria-label="New username"
                    placeholder="New Username"
                    value={drawerUsername}
                    onChange={e => setDrawerUsername(e.target.value)}
                  />
                  <button type="submit" disabled={savingUsername} className="settings-secondary w-full justify-center py-1.5">
                    {savingUsername ? "Saving..." : "Change Username"}
                  </button>
                </form>
              </div>

              {/* Password reset */}
              <div className="border border-dark-border bg-dark-bg3/30 rounded-md p-3 space-y-3">
                <div className="flex items-center gap-2 mb-1">
                  <Lock size={14} className="settings-warm-text" />
                  <span className="text-xs font-semibold text-dark-text">Reset Password</span>
                </div>
                {pwErr && <div className="p-2 bg-red-500/10 border border-red-500/20 rounded text-xs settings-danger-text">{pwErr}</div>}
                {pwDone && <div className="p-2 settings-tone-neutral border rounded text-xs settings-accent-text">Password updated successfully.</div>}
                <form onSubmit={handleDrawerResetPassword} className="space-y-3">
                  <div className="relative">
                    <input
                      className="settings-field px-2.5 py-1.5 w-full pr-8 text-xs"
                      type={showDrawerPw ? "text" : "password"}
                      aria-label="New password"
                      placeholder="New password (min 6 chars)"
                      value={drawerPw}
                      onChange={e => setDrawerPw(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowDrawerPw(!showDrawerPw)}
                      aria-label={showDrawerPw ? "Hide password" : "Show password"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-dark-text3"
                    >
                      {showDrawerPw ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                  <button type="submit" disabled={savingPw} className="settings-secondary w-full justify-center py-1.5">
                    {savingPw ? "Resetting..." : "Reset Password"}
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </ResizablePopup>

      {/* Integration Store Details Drawer */}
      <SlideOverDrawer
        isOpen={!!selectedStore}
        onClose={() => setSelectedStore(null)}
        title={`Store Connection — ${selectedStore?.store_name || ""}`}
      >
        {selectedStore && (
          <div className="space-y-3 text-xs">
            <div className="border border-dark-border bg-dark-bg3/30 rounded-md p-3 space-y-2">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-md bg-dark-bg3 border border-dark-border flex items-center justify-center">
                  <Store size={20} className="settings-accent-text" />
                </div>
                <div>
                  <div className="text-xs font-semibold text-dark-text">{selectedStore.store_name}</div>
                  <div className="text-xs text-dark-text3">{selectedStore.shop_domain}</div>
                </div>
              </div>
              <div className="pt-2 border-t border-dark-border/40 flex items-center justify-between">
                <span className="text-dark-text3">Status</span>
                {selectedStore.access_token ? (
                  <span className="settings-chip" data-tone="accent">
                    <Check size={10} /> Connected
                  </span>
                ) : (
                  <span className="settings-chip" data-tone="danger">
                    <X size={10} /> Missing Token
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-3.5">
              <h3 className="settings-heading">Connection Details</h3>
              <div className="space-y-2.5">
                <div className="flex justify-between items-center py-1 border-b border-dark-border/40">
                  <span className="text-dark-text3">API Version</span>
                  <span className="font-semibold text-dark-text">{selectedStore.api_version || "Not Available"}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-dark-border/40">
                  <span className="text-dark-text3">Shop Name</span>
                  <span className="font-semibold text-dark-text">{selectedStore.shop_name || "Not Available"}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-dark-border/40">
                  <span className="text-dark-text3">Last Checked</span>
                  <span className="font-semibold text-dark-text">{selectedStore.last_checked_at || "Not Available"}</span>
                </div>
              </div>
            </div>

            {selectedStore.last_error && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold settings-danger-text">Connection Error Details</div>
                <div className="bg-red-500/5 border border-red-500/10 rounded-md p-3 font-mono text-xs settings-danger-text leading-relaxed">
                  {selectedStore.last_error}
                </div>
              </div>
            )}

            {isAdmin && (
              <div className="border-t border-dark-border pt-4">
                <button
                  onClick={() => void refreshTokens(selectedStore.store_name)}
                  disabled={refreshing}
                  className="settings-primary w-full justify-center py-2 text-xs"
                >
                  {refreshing ? "Refreshing Tokens..." : "Refresh Store Credentials"}
                </button>
              </div>
            )}
          </div>
        )}
      </SlideOverDrawer>

      {/* Sync Log Details Centered Modal */}
      {selectedSyncLog && (
        <CenteredModal
          isOpen={!!selectedSyncLog}
          onClose={() => setSelectedSyncLog(null)}
          title={`Sync Run Details #${selectedSyncLog.id || ""}`}
        >
          <div className="space-y-3 text-xs">
            <div className="settings-card grid grid-cols-1 gap-3 p-3 sm:grid-cols-2">
              <div>
                <div className="text-dark-text3 mb-0.5">Status</div>
                <span className="settings-chip" data-tone={selectedSyncLog.status === "done" || selectedSyncLog.status === "completed" ? "accent" : selectedSyncLog.status === "running" ? "warm" : "danger"}>
                  {selectedSyncLog.status}
                </span>
              </div>
              <div>
                <div className="text-dark-text3 mb-0.5">Sync Type</div>
                <span className="text-dark-text font-semibold">{selectedSyncLog.sync_type || "—"}</span>
              </div>
              <div>
                <div className="text-dark-text3 mb-0.5">Started At</div>
                <span className="text-dark-text">{selectedSyncLog.started_at || "—"}</span>
              </div>
              <div>
                <div className="text-dark-text3 mb-0.5">Completed At</div>
                <span className="text-dark-text">{selectedSyncLog.completed_at || "—"}</span>
              </div>
              <div className="sm:col-span-2">
                <div className="text-dark-text3 mb-0.5">Items Processed</div>
                <span className="text-dark-text font-mono font-bold text-xs">{selectedSyncLog.items_synced ?? 0}</span>
              </div>
            </div>

            {selectedSyncLog.error && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold settings-danger-text">Error Details</div>
                <div className="bg-red-500/5 border border-red-500/10 rounded-md p-3 font-mono text-xs settings-danger-text leading-relaxed whitespace-pre-wrap">
                  {selectedSyncLog.error}
                </div>
              </div>
            )}
          </div>
        </CenteredModal>
      )}
    </div>
    </div>
    </PageLoadingBoundary>
  );
}
