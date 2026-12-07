import { railTone, NAV_ROW_ACTIVE, NAV_ROW_IDLE, NAV_RAIL_ACTIVE } from "../lib/railTones";
import TdoLogo from "./TdoLogo";
import { useNavBoxSlide } from "../lib/navBoxSlide";
import AdminWorkspace, { adminWorkspaceTabs, isAdminWorkspacePath, ADMIN_WORKSPACE_PATH } from "./AdminWorkspace";
import TeamAutomationWorkspace, { teamAutomationTabs, isTeamAutomationPath, TEAM_AUTOMATION_PATH } from "./TeamAutomationWorkspace";
import MarketingWorkspace, { marketingTabs, isMarketingPath, MARKETING_PATH } from "./MarketingWorkspace";
import CustomersSupportWorkspace, { customersSupportTabs, isCustomersSupportPath, CUSTOMERS_SUPPORT_PATH } from "./CustomersSupportWorkspace";
import WholesaleWorkspace, { wholesaleTabs, isWholesalePath, WHOLESALE_PATH } from "./WholesaleWorkspace";
import { customPagePath, customPageSection, customPageSectionTabs, displayPageTitle, isMasterCustomPage, retiredCustomPageReplacement, type CustomPageNavigationItem } from "../lib/customPageSections";
import { CustomPageNavigationContext } from "./custom-pages/CustomPageNavigation";
import ListingWorkspace, { isListingDashboard, isListingPath, listingTabs, LISTING_WORKSPACE_PATH } from "./ListingWorkspace";
import InventoryPage, { isInventoryPath, inventoryTabs } from "./InventoryPage";
import OrdersPage, { StandaloneDashboard, isOrdersPath, orderTabs, type WorkspaceTab } from "./OrdersPage";
import { canOpenDashboard, canUseDashboardFeature } from "../lib/dashboardMenu";
import { SkBlock } from "./ui/SkeletonPrimitives";
import PageSkeleton from "./ui/PageSkeleton";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import { Fragment, lazy, Suspense, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { NavLink, useNavigate, useLocation } from "react-router-dom";
import {
  FileText, LogOut, Bell, CheckCircle2,
  Search, Warehouse, Sun, Moon, Lightbulb, Share2,
  ShieldAlert, TableProperties, ChevronRight, ChevronsLeft, ChevronsRight, GripVertical,
  Plus, Trash2, X, RefreshCw, Lock, Globe, Pin
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Sparkles, LayoutDashboard, ClipboardList, Building2, ListTodo, TrendingUp, Shirt, Store, Factory, ShoppingBag, BookOpen, PackageCheck, Package, Headphones, Search as SearchIcon, Mail, ShieldCheck, Megaphone, Code } from "lucide-react";

/* One icon per new dashboard, so the rows can be told apart at a glance. */
const V2_ICONS: Record<string, typeof Sparkles> = {
  company: Building2, board: ClipboardList, tasks: ListTodo, sales: TrendingUp, products: Shirt, wholesale: Store,
  "factory-orders": Factory, buying: ShoppingBag, bookkeeping: BookOpen, "pick-desk": PackageCheck,
  orders: Package, "customer-service": Headphones, seo: SearchIcon, "email-marketing": Mail, ads: Megaphone, dev: Code, access: ShieldCheck,
};
import { useV2Access } from "../v2/access/useV2Access";
import { AI_TEMPLATE_PATHS } from "../v2/pages/menu";
import { api } from "../lib/api";
import type { NotificationOut } from "../types/workOrders";
import { useTheme } from "../context/ThemeContext";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { dashboardIcon } from "../lib/dashboardMenuIcons";
import { prefetchDashboardPage } from "../lib/dashboardPages";
import NavSearchModal, { type NavSearchItem } from "./NavSearchModal";
import { WorkspaceCatalogContext, catalogSubtabs } from "../lib/workspaceSubtabs";
import GlobalNotifications from "./GlobalNotifications";
import ViktorBackgroundPoller from "./viktor/ViktorBackgroundPoller";
import EcommerceConfirmDialog from "./ecommerce/EcommerceConfirmDialog";

const EcommerceDashboardDialog = lazy(() => import("./EcommerceDashboardDialog"));
const CustomPageBuilderModal = lazy(() => import("./custom-pages/CustomPageBuilderModal").then(module => ({ default: module.CustomPageBuilderModal })));
import { ConfirmDialog } from "./customer-master/ConfirmDialog";
import {
  ECOMMERCE_CHANGED_EVENT, ECOMMERCE_SECTION, ECOMMERCE_SECTION_GROUP, ecommerceApi, ecommerceDashboardPath,
  type EcommerceDashboardSummary,
} from "../lib/ecommerce";

function timeAgo(dateString: string) {
  const date = new Date(dateString);
  const now = new Date();
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);

  if (seconds < 60) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}

// Unread work orders badge component
function WorkOrderBadge() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    const userStr = localStorage.getItem("tdo_user");
    let isEmployee = false;
    try {
      const u = userStr ? JSON.parse(userStr) : null;
      isEmployee = u && u.role === "employee";
    } catch { }

    if (!isEmployee) {
      setCount(0);
      return;
    }

    const fetchCount = () => {
      api.workOrders.list()
        .then(res => {
          let seen: number[] = [];
          try {
            seen = JSON.parse(localStorage.getItem("seen_work_orders") || "[]") as number[];
          } catch { }

          const activeUnseen = (res || []).filter(wo =>
            (wo.status === "open" || wo.status === "in_progress") &&
            !seen.includes(wo.id)
          );
          setCount(activeUnseen.length);
        })
        .catch(() => setCount(0));
    };

    fetchCount();
    window.addEventListener("seen_work_orders_updated", fetchCount);
    const interval = setInterval(fetchCount, 30000); // Poll every 30 seconds

    return () => {
      window.removeEventListener("seen_work_orders_updated", fetchCount);
      clearInterval(interval);
    };
  }, []);

  if (count === 0) return null;

  return (
    <span className="ml-auto px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shrink-0 animate-pulse min-w-[18px] h-4.5">
      {count}
    </span>
  );
}

interface Props {
  auth: {
    user: { name: string; role: string; email: string } | null;
    logout: () => void;
    canView: (s: string) => boolean;
    canSubViewProductErrorsOos?: (s: string) => boolean;
    canSubViewWListWholesaleOos?: (s: string) => boolean;
    canEdit?: (s: string) => boolean;
  };
  children: React.ReactNode;
}

interface Person {
  id?: string;
  email: string;
  role: "viewer" | "editor";
}

function extractSpreadsheetId(urlStr: string): string | null {
  if (!urlStr) return null;
  const str = urlStr.trim();
  const dMatch = str.match(/\/d\/([a-zA-Z0-9-_]{15,})/);
  if (dMatch && dMatch[1]) return dMatch[1];
  const keyMatch = str.match(/[?&](?:id|key)=([a-zA-Z0-9-_]{15,})/);
  if (keyMatch && keyMatch[1]) return keyMatch[1];
  if (/^[a-zA-Z0-9-_]{25,}$/.test(str)) return str;
  return null;
}

function getAvatarColor(email: string) {
  const colors = [
    "bg-red-500/20 text-red-300 border-red-500/30",
    "bg-amber-500/20 text-amber-300 border-amber-500/30",
    "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    "bg-blue-500/20 text-blue-300 border-blue-500/30",
    "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
    "bg-violet-500/20 text-violet-300 border-violet-500/30",
    "bg-pink-500/20 text-pink-300 border-pink-500/30",
  ];
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = email.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
}

// Active pages - shown to everyone based on canView
/* ── Collapsed rail tones ─────────────────────────────────────────────────
 * Matched to the Tools rail on the right so both edges of the screen read the
 * same way: a FLAT soft tint, `rounded-md`, and the icon carrying the colour.
 * No gradient, no lift, no shadow — the tools rail has none of those, and the
 * earlier raised-glass version is exactly what made this side look like it
 * came from a different product.
 *
 * The tone is derived from the route, so a colour belongs to a destination for
 * good: pinning or reordering cannot shuffle it, and it stays a landmark.
 */
/** Flat, like the Tools rail. Hover only deepens the tint. */
const RAIL_PILL_BASE = "transition-colors duration-150 hover:brightness-95 dark:hover:brightness-125";

export const normaliseNavName = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  sec?: string | string[];
  enabled: boolean;
  admin_only: boolean;
};
type NavGroup = { section: string; items: NavItem[] };

// Placeholder items only visible to admins (coming soon / disabled)
const adminPlaceholders: { section: string; label: string; icon: React.ElementType }[] = [];

// ---------------------------------------------------------------------------
// Sidebar drag & drop layout (admin only)
// ---------------------------------------------------------------------------

const SIDEBAR_LAYOUT_KEY = "tdo_sidebar_layout_v4";
const SIDEBAR_SECTIONS_KEY = "tdo_sidebar_open_sections_v2";
const SIDEBAR_PINNED_KEY = "tdo_sidebar_pinned_items_v1";

function loadOpenSections(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SIDEBAR_SECTIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, boolean>;
  } catch {
    return {};
  }
}

function saveOpenSections(state: Record<string, boolean>) {
  try { localStorage.setItem(SIDEBAR_SECTIONS_KEY, JSON.stringify(state)); } catch { }
}

function loadPinnedSidebarItems(): string[] {
  try {
    const raw = localStorage.getItem(SIDEBAR_PINNED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function savePinnedSidebarItems(ids: string[]) {
  try { localStorage.setItem(SIDEBAR_PINNED_KEY, JSON.stringify(ids)); } catch { }
  api.setPreference(SIDEBAR_PINNED_KEY, ids).catch(() => { });
}

type SidebarLayout = Record<string, string[]>;

const defaultLayout = (navItems: NavGroup[]): SidebarLayout =>
  Object.fromEntries(navItems.map(g => [g.section, g.items.map(i => i.to)]));

function loadStoredLayout(): SidebarLayout | null {
  try {
    localStorage.removeItem("tdo_sidebar_layout_v1");
    localStorage.removeItem("tdo_sidebar_layout_v2");
    localStorage.removeItem("tdo_sidebar_layout_v3");
    const raw = localStorage.getItem(SIDEBAR_LAYOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as SidebarLayout;
  } catch {
    return null;
  }
}

/** Merge a stored layout with the current navItems definition. */
function resolveLayout(stored: SidebarLayout | null, navItems: NavGroup[]): SidebarLayout {
  const base = defaultLayout(navItems);
  if (!stored) return base;

  const placed = new Set<string>();
  const resolved: SidebarLayout = {};

  // Keep stored order per section; drop ids that no longer exist or repeat or were moved to another section.
  for (const group of navItems) {
    const validSectionItems = new Set(group.items.map(i => i.to));
    const ids = (Array.isArray(stored[group.section]) ? stored[group.section] : base[group.section])
      .filter(id => typeof id === "string" && validSectionItems.has(id) && !placed.has(id));
    ids.forEach(id => placed.add(id));
    resolved[group.section] = ids;
  }

  // Items added to the code after the layout was saved: append to their default section.
  for (const group of navItems) {
    for (const item of group.items) {
      if (!placed.has(item.to)) {
        if (item.to === "/task-management") {
          const trackerIdx = resolved[group.section].indexOf("/task-tracker");
          if (trackerIdx !== -1) {
            resolved[group.section].splice(trackerIdx + 1, 0, item.to);
          } else {
            resolved[group.section].push(item.to);
          }
        } else {
          resolved[group.section].push(item.to);
        }
        placed.add(item.to);
      }
    }
  }

  // Ensure /task-management is positioned directly below /task-tracker
  for (const group of navItems) {
    const sectionIds = resolved[group.section];
    if (sectionIds && sectionIds.includes("/task-management") && sectionIds.includes("/task-tracker")) {
      const trackerIdx = sectionIds.indexOf("/task-tracker");
      const mgmtIdx = sectionIds.indexOf("/task-management");
      if (mgmtIdx !== trackerIdx + 1) {
        sectionIds.splice(mgmtIdx, 1);
        const newTrackerIdx = sectionIds.indexOf("/task-tracker");
        sectionIds.splice(newTrackerIdx + 1, 0, "/task-management");
      }
    }
  }

  return resolved;
}

const GENERIC_TEMPLATE_PATHS = new Set(["/audit-template", "/master-template-1", "/task-template"]);

export default function Layout({ auth, children }: Props) {
  const v2Access = useV2Access();
  const { dashboards, verified: menuVerified } = useDashboardMenu();
  const isAdmin = auth.user?.role === "admin";
  const canSeeCustomPages = isAdmin || auth.canView("custom_pages");
  const canEditCustomPages = isAdmin || Boolean(auth.canEdit?.("custom_pages"));
  const [customPagesList, setCustomPagesList] = useState<CustomPageNavigationItem[]>([]);
  const [customPagesLoaded, setCustomPagesLoaded] = useState(false);
  const [customPageToDelete, setCustomPageToDelete] = useState<{ id: string; title: string } | null>(null);
  const [customPageDeleteBusy, setCustomPageDeleteBusy] = useState(false);
  const [customPageDeleteError, setCustomPageDeleteError] = useState("");
  const customPagesLoad = useRef<{ identity: string; promise: Promise<void> } | null>(null);
  const customPagesLoadVersion = useRef(0);
  const navigationCustomPages = useMemo(() => canSeeCustomPages ? customPagesList.filter(page => !retiredCustomPageReplacement(page.id)) : [], [canSeeCustomPages, customPagesList]);
  const templateNavigation = useMemo(() => ({ pages: navigationCustomPages, loading: canSeeCustomPages && !customPagesLoaded }), [navigationCustomPages, canSeeCustomPages, customPagesLoaded]);
  const requestDeleteTemplate = useCallback((page: CustomPageNavigationItem) => {
    setCustomPageDeleteError("");
    setCustomPageToDelete(page);
  }, []);
  const templateSectionTabs = useMemo(() => ({
    orders: customPageSectionTabs(navigationCustomPages, "orders", canEditCustomPages ? requestDeleteTemplate : undefined),
    inventory: customPageSectionTabs(navigationCustomPages, "inventory", canEditCustomPages ? requestDeleteTemplate : undefined),
    listing: customPageSectionTabs(navigationCustomPages, "listing", canEditCustomPages ? requestDeleteTemplate : undefined),
    teamAutomation: customPageSectionTabs(navigationCustomPages, "team-automation", canEditCustomPages ? requestDeleteTemplate : undefined),
  }), [navigationCustomPages, canEditCustomPages, requestDeleteTemplate]);
  const ordersTabs = useMemo(() => orderTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView)), auth.canView("chargeback_risk")), [dashboards, auth.user?.role, auth.canView]);
  const productsAccess = (auth as { sections?: Record<string, Record<string, boolean | undefined>> | null }).sections?.products;
  const inventorySectionTabs = useMemo(() => {
    const allowed = dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView));
    const canViewInventoryHealth = canUseDashboardFeature(allowed.find(item => item.id === "inventory_health"), "can_feature_inventory_health", auth.user?.role, productsAccess, dashboards);
    return inventoryTabs(allowed, auth.canSubViewProductErrorsOos?.("product_errors") ?? false, menuVerified && (auth.canSubViewWListWholesaleOos?.("w_list") ?? false), canViewInventoryHealth);
  }, [dashboards, auth.user?.role, auth.canView, auth.canSubViewProductErrorsOos, auth.canSubViewWListWholesaleOos, menuVerified, productsAccess]);
  const listingSectionTabs = useMemo(() => listingTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView))), [dashboards, auth.user?.role, auth.canView]);
  const adminSectionTabs = useMemo(() => adminWorkspaceTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView))), [dashboards, auth.user?.role, auth.canView]);
  const teamAutomationSectionTabs = useMemo(() => teamAutomationTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView))), [dashboards, auth.user?.role, auth.canView]);
  const marketingSectionTabs = useMemo(() => marketingTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView))), [dashboards, auth.user?.role, auth.canView]);
  const customersSupportSectionTabs = useMemo(() => customersSupportTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView))), [dashboards, auth]);
  const wholesaleSectionTabs = useMemo(() => wholesaleTabs(dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView))), [dashboards, auth.user?.role, auth.canView]);
  const navItems = useMemo<NavGroup[]>(() => {
    const groups = new Map<string, NavItem[]>();
    for (const item of dashboards) {
      if (!item.navigation) continue;
      if (isListingDashboard(item)) {
        // Preserve the existing group for any custom ecommerce pages it holds.
        if (!groups.has(item.group)) groups.set(item.group, []);
        continue;
      }
      if (isOrdersPath(item.path) || isInventoryPath(item.path) || isCustomersSupportPath(item.path) || isWholesalePath(item.path) || isMarketingPath(item.path) || isTeamAutomationPath(item.path) || isAdminWorkspacePath(item.path)) continue;
      const group = groups.get(item.group) || [];
      const label = item.path === "/stylehub" || item.id === "stylehub" ? "Pic Bank" : item.label;
      group.push({
        to: item.path, label, icon: dashboardIcon(item.icon),
        sec: item.access_sections.length ? item.access_sections : undefined,
        enabled: item.enabled, admin_only: item.admin_only
      });
      groups.set(item.group, group);
    }
    if (ordersTabs.length || templateSectionTabs.orders.length) {
      const section = ordersTabs[0]?.dashboard.group || "Operations";
      const group = groups.get(section) || [];
      group.push({ to: "/orders", label: "Orders", icon: dashboardIcon("Package"), enabled: true, admin_only: false });
      groups.set(section, group);
    }
    if (inventorySectionTabs.length || templateSectionTabs.inventory.length) {
      const section = inventorySectionTabs[0]?.dashboard.group || "Merchandising";
      const group = groups.get(section) || [];
      group.push({ to: "/inventory", label: "Inventory", icon: Warehouse, enabled: true, admin_only: false });
      groups.set(section, group);
    }
    if (listingSectionTabs.length || templateSectionTabs.listing.length) {
      const section = listingSectionTabs[0]?.dashboard.group || "Merchandising";
      const group = groups.get(section) || [];
      group.push({ to: LISTING_WORKSPACE_PATH, label: "Listing", icon: dashboardIcon("ListChecks"), enabled: true, admin_only: false });
      groups.set(section, group);
    }
    if (adminSectionTabs.length) {
      const group = groups.get("Admin control panel") || [];
      group.push({ to: ADMIN_WORKSPACE_PATH, label: "Admin", icon: dashboardIcon("Shield"), enabled: true, admin_only: adminSectionTabs.every(tab => tab.dashboard.admin_only) });
      groups.set("Admin control panel", group);
    }
    if (teamAutomationSectionTabs.length || templateSectionTabs.teamAutomation.length) {
      const group = groups.get("Operations") || [];
      group.push({ to: TEAM_AUTOMATION_PATH, label: "Team and Automation", icon: dashboardIcon("Bot"), enabled: true, admin_only: false });
      groups.set("Operations", group);
    }
    if (marketingSectionTabs.length) {
      const section = marketingSectionTabs[0].dashboard.group;
      const group = groups.get(section) || [];
      group.push({ to: MARKETING_PATH, label: "Marketing", icon: dashboardIcon("Megaphone"), enabled: true, admin_only: false });
      groups.set(section, group);
    }
    if (wholesaleSectionTabs.length) {
      const group = groups.get("Operations") || [];
      group.push({ to: WHOLESALE_PATH, label: "Wholesale", icon: dashboardIcon("Users"), enabled: true, admin_only: false });
      groups.set("Operations", group);
    }
    if (customersSupportSectionTabs.length) {
      const section = customersSupportSectionTabs[0].dashboard.group;
      const group = groups.get(section) || [];
      group.push({ to: CUSTOMERS_SUPPORT_PATH, label: "Customers and Support", icon: dashboardIcon("Headphones"), enabled: true, admin_only: false });
      groups.set(section, group);
    }
    const result = Array.from(groups, ([section, items]) => ({ section, items }));
    const audit = dashboards.find(item => item.id === "audit");
    if (audit && canOpenDashboard(audit, auth.user?.role, auth.canView)) {
      let merchandising = result.find(group => group.section === "Merchandising");
      if (!merchandising) {
        merchandising = { section: "Merchandising", items: [] };
        result.push(merchandising);
      }
      merchandising.items.unshift({ to: "/audit-template", label: "Audit Template", icon: dashboardIcon(audit.icon), sec: audit.access_sections, enabled: true, admin_only: audit.admin_only });
    }
    const templates = result.flatMap(group => group.items.filter(item => GENERIC_TEMPLATE_PATHS.has(item.to)));
    if (templates.length) {
      for (const group of result) group.items = group.items.filter(item => !GENERIC_TEMPLATE_PATHS.has(item.to));
      result.push({ section: "Generic Template", items: templates });
    }
    result.push({ section: "Bot Management", items: [{ to: "/bot-management", label: "Bot Management", icon: dashboardIcon("Bot"), enabled: true, admin_only: true }] });
    result.push({ section: "AI Usages", items: [{ to: "/ai-usages", label: "AI Usages", icon: dashboardIcon("BarChart3"), enabled: true, admin_only: true }] });
    // Sections are alphabetical (owner, 25 Nov 2026).
    return result.sort((a, b) => a.section.localeCompare(b.section, undefined, { sensitivity: "base" }));
  }, [dashboards, ordersTabs, inventorySectionTabs, listingSectionTabs, templateSectionTabs, customersSupportSectionTabs, wholesaleSectionTabs, marketingSectionTabs, teamAutomationSectionTabs, adminSectionTabs, auth.user?.role, auth.canView]);
  const navItemById = useMemo(() => new Map(navItems.flatMap(group => group.items.map(item => [item.to, item] as const))), [navItems]);
  const prefetchNav = useCallback((to: string) => {
    if (to === ADMIN_WORKSPACE_PATH) { prefetchDashboardPage(adminSectionTabs[0]?.dashboard.component); return; }
    if (to === TEAM_AUTOMATION_PATH) { prefetchDashboardPage(teamAutomationSectionTabs[0]?.dashboard.component); return; }
    if (to === MARKETING_PATH) { prefetchDashboardPage(marketingSectionTabs[0]?.dashboard.component); return; }
    if (to === CUSTOMERS_SUPPORT_PATH) { prefetchDashboardPage(customersSupportSectionTabs[0]?.dashboard.component); return; }
    if (to === WHOLESALE_PATH) { prefetchDashboardPage(wholesaleSectionTabs[0]?.dashboard.component); return; }
    if (to === LISTING_WORKSPACE_PATH) { prefetchDashboardPage(listingSectionTabs[0]?.dashboard.component); return; }
    if (to === "/inventory") { prefetchDashboardPage(inventorySectionTabs[0]?.dashboard.component); return; }
    if (to === "/orders") { prefetchDashboardPage(ordersTabs[0]?.dashboard.component); return; }
    if (to.startsWith("/custom-page/")) {
      prefetchDashboardPage("CustomPageRenderer");
      return;
    }
    const path = to.split("?")[0];
    prefetchDashboardPage(dashboards.find(item => item.path.split("?")[0] === path)?.component);
  }, [dashboards, ordersTabs, inventorySectionTabs, listingSectionTabs, customersSupportSectionTabs, wholesaleSectionTabs, marketingSectionTabs, teamAutomationSectionTabs, adminSectionTabs]);
  const authSections = (auth as { sections?: Record<string, unknown> | null }).sections;
  const subtabsFor = useCallback((path: string) => catalogSubtabs(path, dashboards.find(item => item.path === path), dashboards, auth.user?.role, authSections), [dashboards, auth.user?.role, authSections]);
  const nav = useNavigate();
  const loc = useLocation();
  const activeTemplateSection = customPageSection(navigationCustomPages.find(page => customPagePath(page) === loc.pathname));
  const onOrdersPage = loc.pathname === "/orders" || isOrdersPath(loc.pathname) || activeTemplateSection === "orders";
  const onInventoryPage = loc.pathname === "/inventory" || isInventoryPath(loc.pathname) || activeTemplateSection === "inventory";
  const onListingPage = isListingPath(loc.pathname, dashboards) || activeTemplateSection === "listing";
  const onAdminWorkspacePage = isAdminWorkspacePath(loc.pathname);
  const onTeamAutomationPage = isTeamAutomationPath(loc.pathname) || activeTemplateSection === "team-automation";
  const onMarketingPage = isMarketingPath(loc.pathname);
  const onCustomersSupportPage = isCustomersSupportPath(loc.pathname);
  const onWholesalePage = isWholesalePath(loc.pathname);

  const { theme, toggleTheme } = useTheme();

  // --- Global Search System ---
  const [searchQuery, setSearchQuery] = useState("");
  const [navSearchOpen, setNavSearchOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchActive, setSearchActive] = useState(false);
  /* The search bar stays out of the way until it is asked for — icon click or
     Ctrl+K opens it, clicking away with an empty box puts it back. */
  const [searchOpen, setSearchOpen] = useState(false);
  const [visitedSearchDestinations, setVisitedSearchDestinations] = useState<Record<string, number>>({});
  const searchRef = useRef<HTMLDivElement>(null);
  const searchRequestIdRef = useRef(0);
  const normalizedSearchQuery = searchQuery.trim().toLowerCase();
  const normalizedTagSearchQuery = normalizedSearchQuery.startsWith("tag:")
    ? normalizedSearchQuery.slice(4).trim()
    : normalizedSearchQuery.replace(/^#/, "");
  const getVisibleInternalTags = (tags: string[] = []) => {
    if (!normalizedTagSearchQuery) return tags;
    const exactMatches = tags.filter(tag => tag.toLowerCase() === normalizedTagSearchQuery);
    return exactMatches.length > 0 ? exactMatches : [];
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen(true);
        /* The input only exists once the bar is open, so focus on the next
           frame rather than against the closed markup. */
        requestAnimationFrame(() => {
          const input = searchRef.current?.querySelector("input");
          if (input) {
            input.focus();
            setSearchActive(true);
          }
        });
      }
      if (e.key === "Escape") {
        setSearchActive(false);
        setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  /* Pages with their own right-hand rail put a search button on it rather than
     make the user cross the screen to this header. They ask for the bar through
     an event, the same way the panel already asks the sidebar to collapse. */
  useEffect(() => {
    const openSearch = () => {
      setSearchOpen(true);
      requestAnimationFrame(() => {
        const input = searchRef.current?.querySelector("input");
        if (input) {
          input.focus();
          setSearchActive(true);
        }
      });
    };
    window.addEventListener("toggleGlobalSearch", openSearch);
    return () => window.removeEventListener("toggleGlobalSearch", openSearch);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchActive(false);
        /* Only collapse when there is nothing to lose — a typed query stays. */
        if (!searchQuery) setSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [searchQuery]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      searchRequestIdRef.current += 1;
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    const requestId = searchRequestIdRef.current + 1;
    searchRequestIdRef.current = requestId;
    const delayDebounce = setTimeout(() => {
      api.globalSearch(q)
        .then(res => {
          if (searchRequestIdRef.current !== requestId) return;
          setSearchResults(res || []);
        })
        .catch(err => {
          if (searchRequestIdRef.current !== requestId) return;
          console.error("Global search failed:", err);
          setSearchResults([]);
        })
        .finally(() => {
          if (searchRequestIdRef.current !== requestId) return;
          setSearchLoading(false);
        });
    }, 700);

    return () => clearTimeout(delayDebounce);
  }, [searchQuery]);

  const getSectionPath = (section: string) => {
    if (section.startsWith("custom_sheet:")) {
      return `/custom-sheet/${section.substring("custom_sheet:".length)}`;
    }
    const pathMap: Record<string, string> = {
      products: "/products",
      returns: "/returns?range=90d",
      errors: "/product-errors?tab=performance",
      customer_master: "/customer-master"
    };
    return pathMap[section] || "/products";
  };

  const handleResultClick = (prod: any) => {
    const firstSection = prod.active_sections?.[0] || "products";
    const basePath = getSectionPath(firstSection);
    handleSectionDestinationClick(prod, firstSection, basePath);
  };

  const handleSectionBadgeClick = (styleNumber: string, basePath: string) => {
    setSearchActive(false);
    setSearchQuery("");
    const separator = basePath.includes("?") ? "&" : "?";
    nav(`${basePath}${separator}search=${encodeURIComponent(styleNumber)}`);
  };

  const destinationKey = (styleNumber: string, section: string) => `${searchQuery.trim().toLowerCase()}::${styleNumber}::${section}`;

  const getSectionDestinations = (prod: any, section: string, path: string) => {
    const fallbackParam = section === "products" ? "style" : "search";
    return prod.section_destinations?.[section] || [{ label: section, path, param: fallbackParam }];
  };

  const handleSectionDestinationClick = (prod: any, section: string, path: string) => {
    const destinations = getSectionDestinations(prod, section, path);
    if (destinations.length === 0) return;
    const key = destinationKey(prod.style_number, section);
    const visited = visitedSearchDestinations[key] || 0;
    const nextIndex = Math.min(visited, destinations.length - 1);
    const destination = destinations[nextIndex];
    setVisitedSearchDestinations(prev => ({ ...prev, [key]: Math.min(visited + 1, destinations.length) }));
    setSearchActive(false);
    setSearchQuery("");
    const separator = destination.path.includes("?") ? "&" : "?";
    const param = destination.param || (section === "products" ? "style" : "search");
    nav(`${destination.path}${separator}${param}=${encodeURIComponent(prod.style_number)}`);
  };

  // --- Dynamic Custom Sheets ---
  // Sidebar starts collapsed on phone-sized screens so the sheet gets the full width.
  const [sidebarFolded, setSidebarCollapsed] = useState(() => window.innerWidth < 768);
  /* Hovering the folded rail opens the full sidebar over the page, like Task Management's panel. */
  const [sidebarPeek, setSidebarPeek] = useState(false);
  const [sidebarWide, setSidebarWide] = useState(false);
  const sidebarCollapsed = sidebarFolded && !sidebarPeek;
  const sidebarPeekTimer = useRef<number | undefined>(undefined);
  const sidebarNavRef = useNavBoxSlide();
  const peekSidebar = (event: { clientY: number }) => {
    window.clearTimeout(sidebarPeekTimer.current);
    if (!sidebarFolded || !window.matchMedia("(hover: hover)").matches) return;
    // A modal's backdrop starts at the rail's edge and would cover half the opened sidebar.
    if (document.elementsFromPoint(68, event.clientY).some(el => getComputedStyle(el).position === "fixed")) return;
    sidebarPeekTimer.current = window.setTimeout(() => { setSidebarPeek(true); setSidebarWide(true); }, 80);
  };
  const unpeekSidebar = () => {
    window.clearTimeout(sidebarPeekTimer.current);
    sidebarPeekTimer.current = window.setTimeout(() => {
      setSidebarWide(false);
      sidebarPeekTimer.current = window.setTimeout(() => setSidebarPeek(false), 220);
    }, 180);
  };
  useEffect(() => () => window.clearTimeout(sidebarPeekTimer.current), []);
  useEffect(() => { if (!sidebarFolded) { setSidebarPeek(false); setSidebarWide(false); } }, [sidebarFolded]);

  /* The sidebar opens and closes only by the user's own arrow click. Pages and
     modals still send "collapseSidebar" / "tdo:sidebar-collapse" /
     "tdo:dialog-open" events; they are deliberately not acted on here. */

  /* Published as a CSS variable so full-screen dialogs can hold themselves off
     the sidebar the same way the board does. A fixed overlay cannot inherit the
     flex offset that keeps everything else clear of it, and prop-drilling this
     to every page that owns a dialog would be the same fact copied many times. */
  useEffect(() => {
    document.documentElement.style.setProperty("--tdo-sidebar-w", sidebarFolded ? "60px" : "210px");
  }, [sidebarFolded]);

  /* Task Management retains its existing board-space behavior. Products and
     Bot Management preserve the main sidebar state chosen by the user. */
  const sidebarPanelPage = ["/task-management"].find(
    path => loc.pathname === path || loc.pathname.startsWith(`${path}/`),
  );
  const sidebarBeforePanelPage = useRef<boolean | null>(null);
  useEffect(() => {
    if (sidebarPanelPage) {
      setSidebarCollapsed((current) => {
        if (sidebarBeforePanelPage.current === null) sidebarBeforePanelPage.current = current;
        return true;
      });
    } else if (sidebarBeforePanelPage.current !== null) {
      setSidebarCollapsed(sidebarBeforePanelPage.current);
      sidebarBeforePanelPage.current = null;
    }
  }, [sidebarPanelPage]);

  /* Open full-screen dialogs are counted so the page scrollbar is hidden until the last one closes. */
  const dialogDepth = useRef(0);

  /* Ref to the main content scroll container so dialogs can suppress its
     scrollbar while they are open — preventing the double-scrollbar issue
     where the modal's own scroller and Layout's scroller sit side-by-side. */
  const contentScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const open = () => {
      dialogDepth.current += 1;
      document.body.classList.add("tdo-dialog-open");
      /* Hide the main content scrollbar while any dialog is open */
      if (contentScrollRef.current) {
        contentScrollRef.current.style.overflow = "hidden";
      }
    };
    const close = () => {
      dialogDepth.current = Math.max(0, dialogDepth.current - 1);
      if (dialogDepth.current === 0) {
        document.body.classList.remove("tdo-dialog-open");
        /* Restore the main content scrollbar when the last dialog closes */
        if (contentScrollRef.current) {
          contentScrollRef.current.style.overflow = "";
        }
      }
    };
    window.addEventListener("tdo:dialog-open", open);
    window.addEventListener("tdo:dialog-close", close);
    return () => {
      window.removeEventListener("tdo:dialog-open", open);
      window.removeEventListener("tdo:dialog-close", close);
      document.body.classList.remove("tdo-dialog-open");
    };
  }, []);

  const [customSheets, setCustomSheets] = useState<any[]>([]);

  const [isPageBuilderOpen, setIsPageBuilderOpen] = useState(false);

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isEcommerceDialogOpen, setIsEcommerceDialogOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingSheet, setEditingSheet] = useState<any>(null);
  const [selectedSectionGroup, setSelectedSectionGroup] = useState("");
  const [sheetUrl, setSheetUrl] = useState("");
  const [sheetLabel, setSheetLabel] = useState("");
  const [sheetTab, setSheetTab] = useState("Sheet1");
  const [customFields, setCustomFields] = useState<string[]>([""]);
  const [initialRows, setInitialRows] = useState(0);

  // Interactive Permissions Lists
  const [people, setPeople] = useState<Person[]>([]);
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"viewer" | "editor">("viewer");
  const [generalAccess, setGeneralAccess] = useState<"restricted" | "viewer" | "editor">("restricted");

  const [isSaving, setIsSaving] = useState(false);
  const [modalError, setModalError] = useState("");

  const [availableTabs, setAvailableTabs] = useState<string[]>([]);
  const [fetchingTabs, setFetchingTabs] = useState(false);
  const [sheetToDelete, setSheetToDelete] = useState<any | null>(null);
  const [ecommerceDashboards, setEcommerceDashboards] = useState<EcommerceDashboardSummary[]>([]);
  const [ecommerceToDelete, setEcommerceToDelete] = useState<EcommerceDashboardSummary | null>(null);

  // Service Account Edit Access Check State
  const [saHasEditAccess, setSaHasEditAccess] = useState<boolean | null>(null);
  const [saStatus, setSaStatus] = useState<"not_added" | "viewer_only" | "editor" | null>(null);
  const [saEmail, setSaEmail] = useState<string>("tdo-ops@email-agent-491107.iam.gserviceaccount.com");
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [isSyncingPermission, setIsSyncingPermission] = useState(false);

  // Parse and fetch tabs when sheetUrl changes
  useEffect(() => {
    const spreadsheetId = extractSpreadsheetId(sheetUrl);
    if (spreadsheetId) {
      setFetchingTabs(true);
      api.customSheets.getTabs(spreadsheetId)
        .then(res => {
          if (res.tabs && res.tabs.length > 0) {
            setAvailableTabs(res.tabs);
            // Only set default tab if creating
            if (!isEditModalOpen) {
              setSheetTab(res.tabs[0]);
            }
          } else {
            setAvailableTabs([]);
          }
        })
        .catch(() => {
          setAvailableTabs([]);
        })
        .finally(() => {
          setFetchingTabs(false);
        });

      api.customSheets.getPermissions(spreadsheetId)
        .then(res => {
          if (res.service_account_email) {
            setSaEmail(res.service_account_email);
          }
          if (res.sa_status) {
            setSaStatus(res.sa_status);
          }
          if (res.has_edit_access !== undefined) {
            setSaHasEditAccess(res.has_edit_access);
          } else {
            setSaHasEditAccess(true);
          }
          if (res.permissions) {
            const userEmail = auth.user?.email?.trim().toLowerCase();
            const list: Person[] = [];
            res.permissions.forEach((p: any) => {
              const email = p.email?.trim().toLowerCase();
              if (email && email !== userEmail) {
                const role = p.role === "owner" || p.role === "editor" ? "editor" : "viewer";
                if (!list.some(item => item.email === email)) {
                  list.push({ id: p.id, email, role });
                }
              }
            });
            setPeople(list);
          }
        })
        .catch(() => {
          setSaHasEditAccess(false);
          setSaStatus("not_added");
        });
    } else {
      setAvailableTabs([]);
      setPeople([]);
      setSaHasEditAccess(null);
      setSaStatus(null);
    }
  }, [sheetUrl, auth.user?.email, isEditModalOpen]);

  const fetchCustomSheets = useCallback(() => {
    if (auth.user) {
      api.customSheets.list()
        .then(res => setCustomSheets(res || []))
        .catch(() => { });
    }
  }, [auth.user]);

  const fetchCustomPagesList = useCallback((force = false): Promise<void> => {
    if (!auth.user || !canSeeCustomPages) {
      customPagesLoadVersion.current += 1;
      customPagesLoad.current = null;
      setCustomPagesList([]);
      setCustomPagesLoaded(true);
      return Promise.resolve();
    }
    const identity = `${auth.user.email}:${auth.user.role}:${canSeeCustomPages}`;
    if (!force && customPagesLoad.current?.identity === identity) return customPagesLoad.current.promise;
    const version = ++customPagesLoadVersion.current;
    const promise: Promise<void> = api.customPages.list()
      .then(res => { if (version === customPagesLoadVersion.current) setCustomPagesList(res || []); })
      .catch(() => { if (version === customPagesLoadVersion.current) setCustomPagesList([]); })
      .finally(() => {
        if (version === customPagesLoadVersion.current) setCustomPagesLoaded(true);
        if (customPagesLoad.current?.promise === promise) customPagesLoad.current = null;
      });
    customPagesLoad.current = { identity, promise };
    return promise;
  }, [auth.user, canSeeCustomPages]);

  const deleteCustomPageFromSidebar = async () => {
    if (!customPageToDelete || customPageDeleteBusy) return;
    setCustomPageDeleteBusy(true);
    setCustomPageDeleteError("");
    try {
      await api.customPages.delete(customPageToDelete.id);
      const remainingPages = customPagesList.filter(item => item.id !== customPageToDelete.id);
      setCustomPagesList(remainingPages);
      try { sessionStorage.removeItem(`custom-page:${customPageToDelete.id}:shell`); } catch { /* Browser storage is optional. */ }
      if (loc.pathname === `/custom-page/${customPageToDelete.id}`) {
        const section = customPageSection(customPagesList.find(page => page.id === customPageToDelete.id));
        const destination = section === "orders" ? "/orders" : section === "inventory" ? "/inventory" : section === "listing" ? LISTING_WORKSPACE_PATH : section === "team-automation" ? TEAM_AUTOMATION_PATH
          : remainingPages[0] ? customPagePath(remainingPages[0]) : "/";
        nav(destination, { replace: true });
      }
      window.dispatchEvent(new Event("tdo:custom-pages-changed"));
      setCustomPageToDelete(null);
    } catch (requestError: any) {
      setCustomPageDeleteError(requestError?.message || "Failed to delete custom page.");
    } finally { setCustomPageDeleteBusy(false); }
  };

  useEffect(() => {
    fetchCustomSheets();
    fetchCustomPagesList();
  }, [fetchCustomSheets, fetchCustomPagesList]);

  useEffect(() => {
    let last = Date.now();
    const refreshSidebarLists = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 60_000) return;
      last = Date.now();
      fetchCustomSheets();
      fetchCustomPagesList();
    };
    window.addEventListener("focus", refreshSidebarLists);
    document.addEventListener("visibilitychange", refreshSidebarLists);
    return () => {
      window.removeEventListener("focus", refreshSidebarLists);
      document.removeEventListener("visibilitychange", refreshSidebarLists);
    };
  }, [fetchCustomSheets, fetchCustomPagesList]);

  useEffect(() => {
    const refreshCustomPages = () => fetchCustomPagesList(true);
    window.addEventListener("tdo:custom-pages-changed", refreshCustomPages);
    window.addEventListener("custom-page:configuration-changed", refreshCustomPages);
    return () => {
      window.removeEventListener("tdo:custom-pages-changed", refreshCustomPages);
      window.removeEventListener("custom-page:configuration-changed", refreshCustomPages);
    };
  }, [fetchCustomPagesList]);

  // Ecommerce Management dashboards live in the database; their names (which
  // anyone with edit access can change) drive the sidebar labels.
  const canSeeEcommerce = isAdmin || auth.canView(ECOMMERCE_SECTION);
  const fetchEcommerceDashboards = useCallback(() => {
    if (!auth.user || !canSeeEcommerce) return;
    ecommerceApi.list().then(setEcommerceDashboards).catch(() => { });
  }, [auth.user, canSeeEcommerce]);

  useEffect(() => {
    fetchEcommerceDashboards();
    window.addEventListener(ECOMMERCE_CHANGED_EVENT, fetchEcommerceDashboards);
    return () => window.removeEventListener(ECOMMERCE_CHANGED_EVENT, fetchEcommerceDashboards);
  }, [fetchEcommerceDashboards]);

  const handleAddPerson = async () => {
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setModalError("Please enter a valid email address.");
      return;
    }
    if (people.some(p => p.email === email)) {
      setModalError("This user already has custom permissions assigned.");
      return;
    }

    const spreadsheetId = extractSpreadsheetId(sheetUrl);
    if (spreadsheetId) {
      setIsSyncingPermission(true);
      setModalError("");
      try {
        const res = await api.customSheets.addPermission(spreadsheetId, email, newRole);
        const newId = res.permission?.id;
        setPeople(prev => [...prev, { id: newId, email, role: newRole }]);
        setNewEmail("");
      } catch (err: any) {
        setModalError(err.message || "Failed to add permission on Google Drive.");
      } finally {
        setIsSyncingPermission(false);
      }
    } else {
      setPeople(prev => [...prev, { email, role: newRole }]);
      setNewEmail("");
      setModalError("");
    }
  };

  const handleRemovePerson = async (email: string) => {
    const person = people.find(p => p.email === email);
    setPeople(prev => prev.filter(p => p.email !== email));

    const spreadsheetId = extractSpreadsheetId(sheetUrl);
    if (spreadsheetId && person?.id) {
      setIsSyncingPermission(true);
      setModalError("");
      try {
        await api.customSheets.removePermission(spreadsheetId, person.id);
      } catch (err: any) {
        setModalError(err.message || "Failed to remove permission from Google Drive.");
      } finally {
        setIsSyncingPermission(false);
      }
    }
  };

  const handleRoleChange = async (email: string, role: "viewer" | "editor") => {
    const person = people.find(p => p.email === email);
    setPeople(prev => prev.map(p => p.email === email ? { ...p, role } : p));

    const spreadsheetId = extractSpreadsheetId(sheetUrl);
    if (spreadsheetId && person?.id) {
      setIsSyncingPermission(true);
      setModalError("");
      try {
        await api.customSheets.updatePermission(spreadsheetId, person.id, role);
      } catch (err: any) {
        setModalError(err.message || "Failed to update permission on Google Drive.");
      } finally {
        setIsSyncingPermission(false);
      }
    }
  };

  const openCreateSheetModal = (sectionGroup: string) => {
    setSelectedSectionGroup(sectionGroup);
    setSheetUrl("");
    setSheetLabel("");
    setSheetTab("Sheet1");
    setCustomFields([""]);
    setInitialRows(0);
    setPeople([]);
    setNewEmail("");
    setNewRole("viewer");
    setGeneralAccess("restricted");
    setAvailableTabs([]);
    setFetchingTabs(false);
    setSaHasEditAccess(null);
    setSaStatus(null);
    setCopiedEmail(false);
    setModalError("");
    setIsCreateModalOpen(true);
  };

  const handleCreateSheetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sheetUrl.trim() || !sheetLabel.trim() || !sheetTab.trim()) {
      setModalError("Please fill out all required fields.");
      return;
    }

    if (saHasEditAccess === false) {
      setModalError(`Please grant Editor access to ${saEmail} in Google Sheets before saving.`);
      return;
    }

    setIsSaving(true);
    setModalError("");

    let viewer_emails = "";
    let editor_emails = "";

    if (generalAccess === "viewer") {
      viewer_emails = "*";
      editor_emails = people.filter(p => p.role === "editor").map(p => p.email).join(",");
    } else if (generalAccess === "editor") {
      viewer_emails = people.filter(p => p.role === "viewer").map(p => p.email).join(",");
      editor_emails = "*";
    } else {
      viewer_emails = people.filter(p => p.role === "viewer").map(p => p.email).join(",");
      editor_emails = people.filter(p => p.role === "editor").map(p => p.email).join(",");
    }

    try {
      const newSheet = await api.customSheets.create({
        section_group: selectedSectionGroup,
        label: sheetLabel.trim(),
        sheet_url: sheetUrl.trim(),
        tab_name: sheetTab.trim(),
        viewer_emails,
        editor_emails,
        fields: customFields.map(field => field.trim()).filter(Boolean),
        initial_rows: initialRows,
      });

      fetchCustomSheets();
      setIsCreateModalOpen(false);
      nav(`/custom-sheet/${newSheet.sheet_key}`);
    } catch (err: any) {
      setModalError(err.message || "Failed to create dynamic subsection.");
    } finally {
      setIsSaving(false);
    }
  };

  const openEditSheetModal = (sheet: any) => {
    setEditingSheet(sheet);
    setSheetUrl(sheet.sheet_url);
    setSheetLabel(sheet.label);
    setSheetTab(sheet.tab_name);
    setPeople([]);
    setGeneralAccess("restricted");
    setAvailableTabs([]);
    setFetchingTabs(false);
    setSaHasEditAccess(null);
    setSaStatus(null);
    setCopiedEmail(false);
    setModalError("");
    setIsEditModalOpen(true);
  };

  const handleEditSheetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sheetUrl.trim() || !sheetLabel.trim() || !sheetTab.trim()) {
      setModalError("Please fill out all required fields.");
      return;
    }

    if (saHasEditAccess === false) {
      setModalError(`Please grant Editor access to ${saEmail} in Google Sheets before saving.`);
      return;
    }

    setIsSaving(true);
    setModalError("");

    let viewer_emails = "";
    let editor_emails = "";

    if (generalAccess === "viewer") {
      viewer_emails = "*";
      editor_emails = people.filter(p => p.role === "editor").map(p => p.email).join(",");
    } else if (generalAccess === "editor") {
      viewer_emails = people.filter(p => p.role === "viewer").map(p => p.email).join(",");
      editor_emails = "*";
    } else {
      viewer_emails = people.filter(p => p.role === "viewer").map(p => p.email).join(",");
      editor_emails = people.filter(p => p.role === "editor").map(p => p.email).join(",");
    }

    try {
      await api.customSheets.update(editingSheet.sheet_key, {
        label: sheetLabel.trim(),
        sheet_url: sheetUrl.trim(),
        tab_name: sheetTab.trim(),
        viewer_emails,
        editor_emails,
      });

      fetchCustomSheets();
      setIsEditModalOpen(false);
      if (loc.pathname === `/custom-sheet/${editingSheet.sheet_key}`) {
        window.location.reload();
      }
    } catch (err: any) {
      setModalError(err.message || "Failed to update dynamic subsection.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteCustomSheet = async (sheetKey: string) => {
    try {
      await api.customSheets.delete(sheetKey);
      fetchCustomSheets();
      setSheetToDelete(null);
      if (loc.pathname === `/custom-sheet/${sheetKey}`) {
        nav("/");
      }
    } catch (err: any) {
      alert(err.message || "Failed to delete dynamic subsection");
    }
  };

  // Collapsible sidebar sections (admin view). Expand/collapse state is saved
  // to localStorage so it survives page refreshes.
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(loadOpenSections);

  useEffect(() => {
    saveOpenSections(openSections);
  }, [openSections]);

  const toggleSection = (section: string) => {
    setOpenSections(prev => ({ ...prev, [section]: prev[section] === false }));
  };

  // --- Drag & drop nav layout (admin only) ---
  const [layout, setLayout] = useState<SidebarLayout>(() => resolveLayout(loadStoredLayout(), navItems));
  useEffect(() => {
    setLayout(current => {
      const next = resolveLayout(current, navItems);
      return JSON.stringify(current) === JSON.stringify(next) ? current : next;
    });
  }, [navItems]);
  const [pinnedSidebarItems, setPinnedSidebarItems] = useState<string[]>(loadPinnedSidebarItems);

  useEffect(() => {
    if (!auth.user) return;
    let active = true;
    api.getPreference<string[]>(SIDEBAR_PINNED_KEY)
      .then(res => {
        if (!active) return;
        if (Array.isArray(res.value)) {
          const ids = res.value.filter((id): id is string => typeof id === "string");
          setPinnedSidebarItems(ids);
          try { localStorage.setItem(SIDEBAR_PINNED_KEY, JSON.stringify(ids)); } catch { }
        }
      })
      .catch(() => { });
    return () => { active = false; };
  }, [auth.user]);

  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ section: string; index: number } | null>(null);

  const canSeeSection = (sec: NavItem["sec"] | undefined) =>
    !sec || (Array.isArray(sec) ? sec.some(s => auth.canView(s)) : auth.canView(sec));

  const visibleIdsOf = useCallback((section: string) =>
    (layout[section] ?? []).filter(id => {
      const item = navItemById.get(id);
      return !!item && item.enabled && (!item.admin_only || isAdmin) && canSeeSection(item.sec);
    }), [layout, auth, navItemById]);

  const persistLayout = (next: SidebarLayout) => {
    setLayout(next);
    try { localStorage.setItem(SIDEBAR_LAYOUT_KEY, JSON.stringify(next)); } catch { }
  };

  const togglePinnedSidebarItem = (id: string) => {
    setPinnedSidebarItems(prev => {
      const next = prev.includes(id) ? prev.filter(itemId => itemId !== id) : [...prev, id];
      savePinnedSidebarItems(next);
      return next;
    });
  };

  const endDrag = () => {
    setDragId(null);
    setDropTarget(null);
  };

  const handleItemDragStart = (e: React.DragEvent, id: string) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
    setDragId(id);
  };

  const handleItemDragOver = (e: React.DragEvent, section: string, visIndex: number) => {
    if (!dragId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const index = visIndex + (e.clientY > rect.top + rect.height / 2 ? 1 : 0);
    setDropTarget(prev =>
      prev && prev.section === section && prev.index === index ? prev : { section, index }
    );
  };

  const handleSectionDragOver = (e: React.DragEvent, section: string) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const index = visibleIdsOf(section).length;
    setDropTarget(prev =>
      prev && prev.section === section && prev.index === index ? prev : { section, index }
    );
  };

  const handleHeaderDragOver = (e: React.DragEvent, section: string) => {
    if (!dragId) return;
    e.stopPropagation();
    handleSectionDragOver(e, section);
    setOpenSections(prev => (prev[section] ? prev : { ...prev, [section]: true }));
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (!dragId || !dropTarget) { endDrag(); return; }

    const { section } = dropTarget;
    if (dragId.startsWith("/custom-page/")) {
      const pageId = dragId.slice("/custom-page/".length);
      if (isMasterCustomPage(customPagesList.find(page => page.id === pageId)) && section !== "Templates" && section !== "Master Template") {
        endDrag();
        return;
      }
      const previous = customPagesList;
      setCustomPagesList(current => current.map(page => page.id === pageId ? { ...page, sidebar_section: section === "Master Template" ? null : section } : page));
      endDrag();
      void api.customPages.updateSidebarPlacement(pageId, section === "Master Template" ? null : section).catch(() => setCustomPagesList(previous));
      return;
    }
    let visIndex = dropTarget.index;
    const visWithDragged = visibleIdsOf(section);
    const dragVisIndex = visWithDragged.indexOf(dragId);
    if (dragVisIndex !== -1 && dragVisIndex < visIndex) visIndex -= 1;

    const visWithout = visWithDragged.filter(id => id !== dragId);
    const fullWithout = (layout[section] ?? []).filter(id => id !== dragId);
    const insertAt = visIndex >= visWithout.length
      ? fullWithout.length
      : Math.max(0, fullWithout.indexOf(visWithout[visIndex]));

    const next: SidebarLayout = {};
    for (const group of navItems) {
      next[group.section] = (layout[group.section] ?? []).filter(id => id !== dragId);
    }
    next[section] = [...(next[section] ?? [])];
    next[section].splice(insertAt, 0, dragId);

    persistLayout(next);
    endDrag();
  };

  const dropIndicator = (
    <div className="h-0.5 bg-indigo-500 rounded-full mx-2 my-0.5 pointer-events-none" />
  );

  const customSheetByPath = new Map<string, (typeof customSheets)[number]>(
    customSheets.map(sheet => [String(`/custom-sheet/${sheet.sheet_key}`), sheet])
  );

  type PinnedSidebarDisplayItem = {
    label: string;
    to: string;
    icon: LucideIcon;
    sec: NavItem["sec"] | undefined;
    enabled: boolean;
    admin_only: boolean;
  };

  const pinnedSidebarDisplayItems: PinnedSidebarDisplayItem[] = pinnedSidebarItems
    .map(id => {
      const standardItem = navItemById.get(id);
      if (standardItem) {
        return {
          label: standardItem.label,
          to: standardItem.to,
          icon: standardItem.icon,
          sec: standardItem.sec,
          enabled: standardItem.enabled,
          admin_only: standardItem.admin_only,
        };
      }

      const ecommerceDashboard = ecommerceDashboards.find(dash => ecommerceDashboardPath(dash.key) === id);
      if (ecommerceDashboard) {
        return {
          label: ecommerceDashboard.label,
          to: id,
          icon: FileText,
          sec: ECOMMERCE_SECTION as NavItem["sec"],
          enabled: true,
          admin_only: false,
        };
      }

      const customSheet = customSheetByPath.get(id);
      if (customSheet) {
        return {
          label: customSheet.label,
          to: id,
          icon: FileText,
          sec: undefined,
          enabled: true,
          admin_only: false,
        };
      }

      return null;
    })
    .filter((item): item is PinnedSidebarDisplayItem => !!item && item.enabled && (!item.admin_only || isAdmin) && canSeeSection(item.sec));

  const standaloneDashboard = dashboards.find(item => item.path === loc.pathname);
  const standaloneTemplate = navigationCustomPages.find(page => customPagePath(page) === loc.pathname);

  /* Everything this person may open, as section > panel > tab > sub-tab. */
  const newDashboardPanels = [
    ...AI_TEMPLATE_PATHS.flatMap(path => dashboards.filter(item => item.path === path && canOpenDashboard(item, auth.user?.role, auth.canView))).map(item => ({ slug: item.id, title: item.label, to: item.path })),
    ...v2Access.menu.map(p => ({ ...p, to: `/v2/${p.slug}` })),
  ];
  const navSearchItems = (): NavSearchItem[] => {
    const workspaceTabs: Record<string, WorkspaceTab[]> = {
      "/orders": [...ordersTabs, ...templateSectionTabs.orders],
      "/inventory": [...inventorySectionTabs, ...templateSectionTabs.inventory],
      [LISTING_WORKSPACE_PATH]: [...listingSectionTabs, ...templateSectionTabs.listing],
      [ADMIN_WORKSPACE_PATH]: adminSectionTabs,
      [TEAM_AUTOMATION_PATH]: teamAutomationSectionTabs,
      [MARKETING_PATH]: marketingSectionTabs,
      [CUSTOMERS_SUPPORT_PATH]: customersSupportSectionTabs,
      [WHOLESALE_PATH]: wholesaleSectionTabs,
    };
    const results: NavSearchItem[] = newDashboardPanels.map(panel => ({
      id: panel.to, label: panel.title, crumbs: ["New dashboard"], to: panel.to,
      icon: V2_ICONS[panel.slug] ?? Sparkles,
    }));
    for (const group of navItems) for (const item of group.items) {
      if (!item.enabled || (item.admin_only && !isAdmin) || !canSeeSection(item.sec)) continue;
      if (!results.some(result => result.id === item.to)) results.push({ id: item.to, label: item.label, crumbs: [group.section], to: item.to, icon: item.icon });
      if (!workspaceTabs[item.to]) for (const sub of subtabsFor(item.to)) results.push({ id: `${item.to}?${sub.key}`, label: sub.label, crumbs: [group.section, item.label], to: `${item.to}?tab=${encodeURIComponent(sub.key)}`, icon: item.icon });
      for (const tab of workspaceTabs[item.to] ?? []) {
        results.push({ id: `${item.to}>${tab.path}`, label: tab.label, crumbs: [group.section, item.label], to: tab.path, icon: item.icon });
        for (const sub of subtabsFor(tab.path)) results.push({ id: `${tab.path}?${sub.key}`, label: sub.label, crumbs: [group.section, item.label, tab.label], to: `${tab.path}?tab=${encodeURIComponent(sub.key)}`, icon: item.icon });
      }
    }
    if (canSeeEcommerce) for (const dash of ecommerceDashboards) if (!dash.built_in) results.push({ id: `ecom:${dash.key}`, label: dash.label, crumbs: [ECOMMERCE_SECTION_GROUP], to: ecommerceDashboardPath(dash.key) });
    for (const page of navigationCustomPages) if (!customPageSection(page)) results.push({ id: page.id, label: displayPageTitle(page.title), crumbs: [isMasterCustomPage(page) ? "Templates" : page.sidebar_section || "Templates"], to: customPagePath(page), icon: TableProperties });
    for (const sheet of customSheets) results.push({ id: `sheet:${sheet.sheet_key}`, label: sheet.label, crumbs: [sheet.section_group], to: `/custom-sheet/${sheet.sheet_key}`, icon: TableProperties });
    return results;
  };

  return (
    <div className="relative flex h-screen">
      {/* Sidebar */}
      <div className={`relative h-full shrink-0 transition-all duration-200 ${sidebarFolded ? "w-[60px]" : "w-[210px]"}`}>
        <nav ref={sidebarNavRef} data-tdo-sidebar onMouseEnter={peekSidebar} onMouseLeave={unpeekSidebar} onClick={event => { if (sidebarFolded && !(event.target as HTMLElement).closest("a, button, input")) setSidebarCollapsed(false); }} className={`${sidebarFolded && !sidebarWide ? "w-[60px]" : "w-[210px]"} ${sidebarFolded ? "absolute inset-y-0 left-0 z-[60]" : "h-full"} ${sidebarWide ? "shadow-2xl" : ""} flex shrink-0 flex-col overflow-y-auto overflow-x-hidden border-r border-dark-border bg-dark-bg2 transition-all duration-200 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}>
          {/* Logo and search stay at the top while the list scrolls (a long list on smaller screens used to push them out of view). */}
          <div className="sticky top-0 z-10 shrink-0 bg-dark-bg2">
            <div className={`p-3 flex items-center ${sidebarCollapsed ? "justify-center" : "gap-0.5"} pb-2`}>
              <div className="mr-auto flex min-w-0 items-center gap-2">
                <button type="button" onClick={() => setSidebarCollapsed(false)} aria-label="Open sidebar" className="cursor-pointer rounded-md transition-opacity duration-150 hover:opacity-85" title="TDO OS">
                  <TdoLogo />
                </button>
                {!sidebarCollapsed && (
                  <div>
                    <div className="truncate text-[13px] font-semibold text-dark-text">TDO OS</div>
                    <div className="truncate text-[10px] text-dark-text3">AI Operating System</div>
                  </div>
                )}
              </div>

              {!sidebarCollapsed && (
                <button type="button" onClick={() => setSidebarCollapsed(!sidebarFolded)} aria-label={sidebarFolded ? "Keep sidebar open" : "Collapse sidebar"} title={sidebarFolded ? "Keep sidebar open" : "Collapse sidebar"}
                  className="cursor-pointer rounded-md p-1.5 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text">
                  {sidebarFolded ? <ChevronsRight size={15} /> : <ChevronsLeft size={15} />}
                </button>
              )}
            </div>

            {/* Sidebar search bar — shown only when expanded */}
            <div className={sidebarCollapsed ? "flex justify-center pb-2" : "px-2 pb-2"}>
              <button type="button" onClick={() => { window.clearTimeout(sidebarPeekTimer.current); setSidebarWide(false); setSidebarPeek(false); setNavSearchOpen(true); }} aria-label="Search panels, tabs and sub-tabs" title="Search panels, tabs and sub-tabs"
                className={sidebarCollapsed
                  ? "grid h-9 w-9 cursor-pointer place-items-center rounded-md text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                  : "flex w-full cursor-pointer items-center gap-2 rounded-md border border-dark-border bg-dark-bg3/40 px-2.5 py-1.5 text-xs text-dark-text3 transition-colors duration-150 hover:border-dark-border2 hover:text-dark-text2"}>
                <Search size={sidebarCollapsed ? 16 : 12} aria-hidden />{!sidebarCollapsed && "Search..."}
              </button>
            </div>
          </div>

          {/* Nav sections */}
          <div className={`flex-1 ${sidebarCollapsed ? "px-1.5" : "px-2"}`}>
            {/* Rebuilt pages (docs/rebuild/PLAN.md) — shown until they replace the old ones. */}
            {newDashboardPanels.length > 0 && (
              <div className="rounded-lg">
                {!sidebarCollapsed && (
                  <div className="mt-4 mb-1 flex items-center gap-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-dark-text2">
                    <LayoutDashboard size={11} />
                    <span>New dashboard</span>
                  </div>
                )}
                {newDashboardPanels.map(p => {
                  const Icon = V2_ICONS[p.slug] ?? Sparkles;
                  const tone = railTone(p.to);
                  return (
                    <NavLink
                      key={p.slug}
                      to={p.to}
                      title={p.title}
                      className={({ isActive }) => sidebarCollapsed
                        ? `group relative my-1 flex items-center justify-center rounded-md p-2.5 text-xs ${isActive ? NAV_RAIL_ACTIVE : NAV_ROW_IDLE}`
                        : `group relative flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 py-1 text-xs leading-5 transition-colors duration-150 ${isActive ? NAV_ROW_ACTIVE : NAV_ROW_IDLE}`}
                    >
                      <span className={sidebarCollapsed ? "contents" : `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>
                        <Icon size={sidebarCollapsed ? 18 : 15} className={`shrink-0 ${tone.icon}`} />
                      </span>
                      {!sidebarCollapsed && <span className="truncate">{p.title}</span>}
                    </NavLink>
                  );
                })}
              </div>
            )}
            {!isAdmin && pinnedSidebarDisplayItems.length === 0 && <div className="mt-3" />}
            {pinnedSidebarDisplayItems.length > 0 && (
              <div className="rounded-lg">
                {!sidebarCollapsed && (
                  <div className="w-full flex items-center justify-between px-2 mt-4 mb-1">
                    <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-dark-text2">
                      <Pin size={11} className="fill-current" />
                      <span>Pinned</span>
                    </div>
                  </div>
                )}
                {pinnedSidebarDisplayItems.map(item => {
                  const itemIsActive = item.to.includes("?")
                    ? `${loc.pathname}${loc.search}` === item.to
                    : item.to === "/orders" ? onOrdersPage : item.to === "/inventory" ? onInventoryPage : item.to === LISTING_WORKSPACE_PATH ? onListingPage : item.to === WHOLESALE_PATH ? onWholesalePage : item.to === CUSTOMERS_SUPPORT_PATH ? onCustomersSupportPage : item.to === MARKETING_PATH ? onMarketingPage : item.to === TEAM_AUTOMATION_PATH ? onTeamAutomationPage : item.to === ADMIN_WORKSPACE_PATH ? onAdminWorkspacePage : loc.pathname === item.to;
                  const tone = railTone(item.to);
                  const rowClass = sidebarCollapsed
                    ? `group flex items-center justify-center p-2.5 my-1 rounded-md text-xs relative ${RAIL_PILL_BASE} ${tone.pill}`
                    : "group relative flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 py-1 text-xs font-normal leading-5 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent [@media(pointer:coarse)]:min-h-11";
                  const isExternal = item.to.startsWith("http://") || item.to.startsWith("https://");

                  return (
                    <div key={item.to} className="group relative" title={item.label}>
                      {isExternal ? (
                        <a
                          href={item.to}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`${rowClass} text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text`}
                        >
                          <span className={sidebarCollapsed ? "contents" : `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>
                            <item.icon size={sidebarCollapsed ? 18 : 15} className={`shrink-0 ${tone.icon}`} />
                          </span>
                          {!sidebarCollapsed && <span className="truncate pr-5 font-normal">{item.label}</span>}
                        </a>
                      ) : (
                        <NavLink
                          to={item.to}
                          onMouseEnter={() => prefetchNav(item.to)}
                          onFocus={() => prefetchNav(item.to)}
                          className={() =>
                            `${rowClass} ${itemIsActive
                              ? sidebarCollapsed ? NAV_RAIL_ACTIVE : NAV_ROW_ACTIVE
                              : NAV_ROW_IDLE
                            }`
                          }
                        >
                          <span className={sidebarCollapsed ? "contents" : `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>
                            <item.icon size={sidebarCollapsed ? 18 : 15} className={`shrink-0 ${tone.icon}`} />
                          </span>
                          {!sidebarCollapsed && <span className={`truncate pr-5 ${itemIsActive ? "font-medium" : "font-normal"}`}>{item.label}</span>}
                          {!sidebarCollapsed && item.sec === "work_orders" && <WorkOrderBadge />}
                        </NavLink>
                      )}

                      {!sidebarCollapsed && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            togglePinnedSidebarItem(item.to);
                          }}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-md bg-dark-bg3 text-dark-text2 opacity-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                          title="Unpin from top"
                          aria-label={`Unpin ${item.label}`}
                        >
                          <Pin size={11} className="fill-current" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {!isAdmin && !sidebarCollapsed && (
              <div className="w-full flex items-center justify-between px-2 mt-4 mb-1">
                <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-dark-text2">
                  <Pin size={11} />
                  <span>Unpinned</span>
                </div>
              </div>
            )}
            {(() => {
              // Custom-page "Templates" sits right under Generic Template (owner, 25 Nov 2026).
              const templatesSection = canSeeCustomPages && (() => {
                const section = "Templates";
                const sectionOpen = openSections[section] ?? true;
                const knownSections = new Set(navItems.map(group => group.section.toLowerCase()));
                const visibleCustomPages = navigationCustomPages
                  .filter(page => !customPageSection(page))
                  .filter(page => isMasterCustomPage(page) || !page.sidebar_section || !knownSections.has(page.sidebar_section.toLowerCase()))

                return (
                  <div
                    className={`rounded-lg transition-colors ${dropTarget?.section === section && dragId?.startsWith("/custom-page/") ? "bg-indigo-500/5" : ""}`}
                    onDragOver={canEditCustomPages && dragId?.startsWith("/custom-page/") ? event => handleSectionDragOver(event, section) : undefined}
                    onDrop={canEditCustomPages && dragId?.startsWith("/custom-page/") ? handleDrop : undefined}
                  >
                    {!sidebarCollapsed && (
                      <div className="group mt-4 mb-1 flex w-full items-center justify-between gap-1 px-2">
                        <button
                          type="button"
                          onClick={() => setOpenSections(previous => ({ ...previous, [section]: !sectionOpen }))}
                          aria-expanded={sectionOpen}
                          className="flex min-w-0 flex-1 items-center rounded-md text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent [@media(pointer:coarse)]:min-h-11"
                        >
                          <span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-dark-text2">
                            <ChevronRight size={12} className={`shrink-0 transition-transform duration-200 ${sectionOpen ? "rotate-90" : ""}`} />
                            <span className="truncate font-medium">{section}</span>
                          </span>
                        </button>
                        {canEditCustomPages && <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setIsPageBuilderOpen(true);
                          }}
                          className="rounded-md p-1 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                          title="Create Page"
                          aria-label="Create custom page"
                        >
                          <Plus size={12} />
                        </button>}
                      </div>
                    )}

                    {(sectionOpen || sidebarCollapsed) && visibleCustomPages.map(page => {
                      const path = `/custom-page/${page.id}`;
                      const isActive = loc.pathname === path;
                      const tone = railTone(path);
                      const rowClass = sidebarCollapsed
                        ? `group relative my-1 flex items-center justify-center rounded-md p-2.5 text-xs ${RAIL_PILL_BASE} ${tone.pill}`
                        : "group relative flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 py-1 text-xs font-normal leading-5 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent [@media(pointer:coarse)]:min-h-11";

                      return (
                        <div
                          key={page.id}
                          draggable={canEditCustomPages && !sidebarCollapsed}
                          onDragStart={canEditCustomPages && !sidebarCollapsed ? event => handleItemDragStart(event, path) : undefined}
                          onDragEnd={canEditCustomPages && !sidebarCollapsed ? endDrag : undefined}
                          className="group relative"
                          title={displayPageTitle(page.title)}
                        >
                          <NavLink
                            to={path}
                            onMouseEnter={() => prefetchNav(path)}
                            onFocus={() => prefetchNav(path)}
                            className={`${rowClass} ${isActive
                              ? sidebarCollapsed ? NAV_RAIL_ACTIVE : NAV_ROW_ACTIVE
                              : NAV_ROW_IDLE
                              }`}
                          >
                            {canEditCustomPages && !sidebarCollapsed && <GripVertical size={11} className="absolute left-[-1px] top-1/2 -translate-y-1/2 cursor-grab text-dark-text3 opacity-0 group-hover:opacity-60" />}
                            <span className={sidebarCollapsed ? "contents" : `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>
                              <TableProperties size={sidebarCollapsed ? 18 : 15} className={`shrink-0 ${tone.icon}`} />
                            </span>
                            {!sidebarCollapsed && <span className={`truncate pr-5 ${isActive ? "font-medium" : "font-normal"}`}>{displayPageTitle(page.title)}</span>}
                          </NavLink>
                          {!sidebarCollapsed && <button type="button" title={`Delete ${page.title}`} aria-label={`Delete ${page.title}`} onClick={event => { event.preventDefault(); event.stopPropagation(); setCustomPageDeleteError(""); setCustomPageToDelete(page); }} className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-dark-text3 opacity-0 transition-all hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100 focus:opacity-100"><Trash2 size={12} /></button>}
                        </div>
                      );
                    })}
                  </div>
                );
              })();
              const sections = navItems.map(group => {
                const visibleItems = visibleIdsOf(group.section)
                  .map(id => navItemById.get(id))
                  .filter((i): i is NavItem =>
                    !!i &&
                    !AI_TEMPLATE_PATHS.includes(i.to) &&
                    !pinnedSidebarItems.includes(i.to)
                  );

                const placeholders = isAdmin
                  ? adminPlaceholders.filter(p => p.section === group.section)
                  : [];

                const hasCustomEcommerce = group.section === ECOMMERCE_SECTION_GROUP && canSeeEcommerce
                  && ecommerceDashboards.some(dash => !dash.built_in && !pinnedSidebarItems.includes(ecommerceDashboardPath(dash.key)));
                if (visibleItems.length === 0 && placeholders.length === 0 && !hasCustomEcommerce && !dragId) return null;

                const sectionOpen = isAdmin ? openSections[group.section] !== false : true;
                const isDropSection = dropTarget?.section === group.section && !!dragId;

                return (
                  <Fragment key={group.section}>
                    <div
                      onDragOver={isAdmin || (canEditCustomPages && dragId?.startsWith("/custom-page/")) ? (e) => handleSectionDragOver(e, group.section) : undefined}
                      onDrop={isAdmin || (canEditCustomPages && dragId?.startsWith("/custom-page/")) ? handleDrop : undefined}
                      className={`rounded-lg transition-colors ${isDropSection ? "bg-indigo-500/5" : ""}`}
                    >
                      {isAdmin && !sidebarCollapsed && (
                        <div className="group mt-4 mb-1 flex w-full items-center justify-between gap-1 px-2">
                          <button
                            type="button"
                            onClick={() => toggleSection(group.section)}
                            onDragOver={(e) => handleHeaderDragOver(e, group.section)}
                            aria-expanded={sectionOpen}
                            className="flex min-w-0 flex-1 items-center rounded-md text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent [@media(pointer:coarse)]:min-h-11"
                          >
                            <span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-dark-text2">
                              <ChevronRight
                                size={12}
                                className={`shrink-0 transition-transform duration-200 ${sectionOpen ? "rotate-90" : ""}`}
                              />
                              <span className="truncate">{group.section}</span>
                            </span>
                          </button>
                          {isAdmin && group.section === ECOMMERCE_SECTION_GROUP ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setIsEcommerceDialogOpen(true);
                              }}
                              className="rounded-md p-1 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                              title="Add Ecommerce dashboard"
                              aria-label="Add Ecommerce dashboard"
                            >
                              <Plus size={12} />
                            </button>
                          ) : isAdmin && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openCreateSheetModal(group.section);
                              }}
                              className="rounded-md p-1 text-dark-text3 opacity-0 transition-opacity hover:bg-dark-bg3 hover:text-dark-text group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                              title="Add dynamic sheet"
                              aria-label={`Add dynamic sheet to ${group.section}`}
                            >
                              <Plus size={11} />
                            </button>
                          )}
                        </div>
                      )}

                      {(() => {
                        const isEcommerceGroup = group.section === ECOMMERCE_SECTION_GROUP;
                        const ecommerceByPath = new Map(ecommerceDashboards.map(dash => [ecommerceDashboardPath(dash.key), dash]));
                        const allGroupItems = [
                          ...visibleItems.map((item, visIndex) => ({
                            label: (isEcommerceGroup && ecommerceByPath.get(item.to)?.label) || item.label,
                            to: item.to,
                            icon: item.icon,
                            sec: item.sec,
                            isCustom: false as const,
                            ecommerce: null as EcommerceDashboardSummary | null,
                            customPage: null as (typeof customPagesList)[number] | null,
                            originalItem: item,
                            originalIndex: visIndex,
                          })),
                          ...(isEcommerceGroup && (sectionOpen || sidebarCollapsed)
                            ? ecommerceDashboards
                              .filter(dash => !dash.built_in && !pinnedSidebarItems.includes(ecommerceDashboardPath(dash.key)))
                              .map(dash => ({
                                label: dash.label,
                                to: ecommerceDashboardPath(dash.key),
                                icon: FileText,
                                sec: ECOMMERCE_SECTION as NavItem["sec"],
                                isCustom: false as const,
                                ecommerce: dash as EcommerceDashboardSummary | null,
                                customPage: null as (typeof customPagesList)[number] | null,
                                originalItem: dash,
                                originalIndex: -1,
                              }))
                            : []),
                          ...((sectionOpen || sidebarCollapsed)
                            ? customSheets
                              .filter(sheet => sheet.section_group.toLowerCase() === group.section.toLowerCase())
                              .filter(sheet => !pinnedSidebarItems.includes(`/custom-sheet/${sheet.sheet_key}`))
                              .map(sheet => ({
                                label: sheet.label,
                                to: `/custom-sheet/${sheet.sheet_key}`,
                                icon: FileText,
                                sec: undefined,
                                isCustom: true as const,
                                ecommerce: null as EcommerceDashboardSummary | null,
                                customPage: null as (typeof customPagesList)[number] | null,
                                originalItem: sheet,
                                originalIndex: -1,
                              }))
                            : []),
                          ...((sectionOpen || sidebarCollapsed)
                            ? navigationCustomPages
                              .filter(page => !isMasterCustomPage(page) && !customPageSection(page))
                              .filter(page => page.sidebar_section?.toLowerCase() === group.section.toLowerCase())
                              .filter(page => !pinnedSidebarItems.includes(`/custom-page/${page.id}`))
                              .map(page => ({
                                label: displayPageTitle(page.title),
                                to: `/custom-page/${page.id}`,
                                icon: TableProperties,
                                sec: "custom_pages" as NavItem["sec"],
                                isCustom: false as const,
                                ecommerce: null as EcommerceDashboardSummary | null,
                                customPage: page,
                                originalItem: page,
                                originalIndex: -1,
                              }))
                            : [])
                        ];

                        allGroupItems.sort((a, b) => {
                          if (a.to === "/audit-template") return -1;
                          if (b.to === "/audit-template") return 1;
                          if (a.to === "/task-management" && b.to === "/task-tracker") return 1;
                          if (a.to === "/task-tracker" && b.to === "/task-management") return -1;
                          return (a.label || "").localeCompare(b.label || "", undefined, { sensitivity: 'base' });
                        });

                        return (sectionOpen || sidebarCollapsed) && allGroupItems.map((item) => {
                          const isCustom = item.isCustom || !!item.ecommerce || !!item.customPage;
                          const itemIsActive = item.to.includes("?")
                            ? `${loc.pathname}${loc.search}` === item.to
                            : item.to === "/orders" ? onOrdersPage : item.to === "/inventory" ? onInventoryPage : item.to === LISTING_WORKSPACE_PATH ? onListingPage : item.to === WHOLESALE_PATH ? onWholesalePage : item.to === CUSTOMERS_SUPPORT_PATH ? onCustomersSupportPage : item.to === MARKETING_PATH ? onMarketingPage : item.to === TEAM_AUTOMATION_PATH ? onTeamAutomationPage : item.to === ADMIN_WORKSPACE_PATH ? onAdminWorkspacePage : loc.pathname === item.to;

                          const isDragging = dragId === item.to;
                          const isPinned = pinnedSidebarItems.includes(item.to);
                          const showIndicatorBefore = !isCustom && isDropSection && dropTarget?.index === item.originalIndex;

                          const canDragItem = !sidebarCollapsed && ((isAdmin && !isCustom) || (canEditCustomPages && !!item.customPage));
                          const dragProps = canDragItem ? {
                            draggable: true,
                            onDragStart: (e: React.DragEvent) => handleItemDragStart(e, item.to),
                            onDragEnd: endDrag,
                            onDragOver: (e: React.DragEvent) => handleItemDragOver(e, group.section, item.originalIndex),
                            onDrop: handleDrop,
                          } : {};

                          const tone = railTone(item.to);
                          const rowClass = sidebarCollapsed
                            ? `group flex items-center justify-center p-2.5 my-1 rounded-md text-xs relative ${RAIL_PILL_BASE} ${tone.pill} ${isDragging ? "opacity-40" : ""}`
                            : `group relative flex min-h-8 items-center gap-2 rounded-md border border-transparent px-2 py-1 text-xs font-normal leading-5 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent [@media(pointer:coarse)]:min-h-11 ${isDragging ? "opacity-40" : ""} ${isPinned ? "bg-dark-bg3/30" : ""}`;

                          const grip = canDragItem && (
                            <GripVertical
                              size={11}
                              className="absolute left-[-1px] top-1/2 -translate-y-1/2 text-dark-text3 opacity-0 group-hover:opacity-60 cursor-grab shrink-0"
                            />
                          );

                          const isExternal = item.to.startsWith("http://") || item.to.startsWith("https://");

                          return (
                            <div key={item.to} className="group relative" title={item.label}>
                              {showIndicatorBefore && dropIndicator}
                              {isExternal ? (
                                <a href={item.to} target="_blank" rel="noopener noreferrer"
                                  {...dragProps}
                                  className={`${rowClass} text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text`}
                                >
                                  {grip}
                                  <span className={sidebarCollapsed ? "contents" : `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>
                                    <item.icon size={sidebarCollapsed ? 18 : 15} className={`shrink-0 ${tone.icon}`} />
                                  </span>
                                  {!sidebarCollapsed && <span className="truncate pr-5 font-normal">{item.label}</span>}
                                </a>
                              ) : (
                                <NavLink to={item.to}
                                  {...dragProps}
                                  onMouseEnter={() => prefetchNav(item.to)}
                                  onFocus={() => prefetchNav(item.to)}
                                  className={() =>
                                    `${rowClass} ${itemIsActive
                                      ? sidebarCollapsed ? NAV_RAIL_ACTIVE : NAV_ROW_ACTIVE
                                      : NAV_ROW_IDLE
                                    }`
                                  }
                                >
                                  {grip}
                                  <span className={sidebarCollapsed ? "contents" : `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${tone.pill}`}>
                                    <item.icon size={sidebarCollapsed ? 18 : 15} className={`shrink-0 ${tone.icon}`} />
                                  </span>
                                  {!sidebarCollapsed && <span className={`truncate pr-5 ${itemIsActive ? "font-medium" : "font-normal"}`}>{item.label}</span>}
                                  {!sidebarCollapsed && item.sec === "work_orders" && <WorkOrderBadge />}
                                </NavLink>
                              )}

                              {!sidebarCollapsed && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    togglePinnedSidebarItem(item.to);
                                  }}
                                  className={`absolute right-1.5 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${isPinned ? "bg-dark-bg3 text-dark-text2 opacity-100" : "text-dark-text3 opacity-0 hover:bg-dark-bg3 hover:text-dark-text group-hover:opacity-100 group-focus-within:opacity-100"}`}
                                  title={isPinned ? "Unpin from top" : "Pin to top"}
                                  aria-label={isPinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                                >
                                  <Pin size={11} className={isPinned ? "fill-current" : ""} />
                                </button>
                              )}

                              {item.ecommerce && isAdmin && !sidebarCollapsed && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setEcommerceToDelete(item.ecommerce);
                                  }}
                                  className="absolute right-7 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-md text-dark-text3 opacity-0 transition-colors hover:bg-rose-500/10 hover:text-rose-500 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                                  title="Delete dashboard"
                                  aria-label={`Delete ${item.label}`}
                                >
                                  <Trash2 size={11} />
                                </button>
                              )}

                              {item.isCustom && isAdmin && !sidebarCollapsed && (
                                <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      openEditSheetModal(item.originalItem);
                                    }}
                                    className="p-0.5 text-dark-text3 hover:text-indigo-400 rounded"
                                    title="Share & Edit Permissions"
                                  >
                                    <Share2 size={11} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setSheetToDelete(item.originalItem);
                                    }}
                                    className="p-0.5 text-dark-text3 hover:text-red-400 rounded"
                                    title="Delete dynamic subsection"
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                </div>
                              )}
                              {item.customPage && canEditCustomPages && !sidebarCollapsed && (
                                <button type="button" title={`Delete ${item.label}`} aria-label={`Delete ${item.label}`} onClick={event => { event.preventDefault(); event.stopPropagation(); setCustomPageDeleteError(""); setCustomPageToDelete(item.customPage); }} className="absolute right-7 top-1/2 -translate-y-1/2 rounded-md p-1 text-dark-text3 opacity-0 transition-all hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100 focus:opacity-100"><Trash2 size={12} /></button>
                              )}
                            </div>
                          );
                        });
                      })()}

                      {sectionOpen && !sidebarCollapsed && isDropSection && dropTarget?.index === visibleItems.length && dropIndicator}

                      {sectionOpen && !sidebarCollapsed && placeholders.map(p => (
                        <div key={p.label}
                          className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-dark-text3 text-xs cursor-not-allowed opacity-40"
                        >
                          <p.icon size={15} />
                          <span>{p.label}</span>
                        </div>
                      ))}
                    </div>
                    {group.section === "Generic Template" && templatesSection}
                  </Fragment>
                );
              });
              return <>{sections}{!navItems.some(group => group.section === "Generic Template") && templatesSection}</>;
            })()}


          </div>

          {/* User footer */}
          <div className="sticky bottom-0 z-10 mt-auto border-t border-dark-border bg-dark-bg2 p-2">
            <div className={`flex items-center ${sidebarCollapsed ? "justify-center py-1" : "gap-2 rounded-md border border-dark-border bg-dark-bg3/40 p-1.5 shadow-sm"}`}>
              <div className="relative shrink-0" title={auth.user?.name || "User"}>
                <div className="grid h-8 w-8 place-items-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-500 text-xs font-semibold text-white shadow-sm ring-2 ring-dark-bg2">
                  {auth.user?.name?.[0]?.toUpperCase() || "U"}
                </div>
                <span aria-hidden className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-dark-bg2" />
              </div>
              {!sidebarCollapsed && (
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold leading-4 text-dark-text">{auth.user?.name}</div>
                  <div className="truncate text-[10px] capitalize leading-4 text-dark-text3">{auth.user?.role}</div>
                </div>
              )}
              {!sidebarCollapsed && (
                <>
                  <button type="button" onClick={toggleTheme} role="switch" aria-checked={theme === "dark"} aria-label="Dark mode"
                    title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                    className="group/theme relative grid h-7 w-7 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-md transition-[background-color,transform] duration-150 hover:bg-dark-bg3 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">
                    <Sun size={14} aria-hidden className={`absolute text-amber-500 transition-[transform,opacity] duration-500 ease-out group-hover/theme:rotate-45 motion-reduce:transition-none ${theme === "dark" ? "rotate-0 scale-100 opacity-100" : "rotate-90 scale-0 opacity-0"}`} />
                    <Moon size={14} aria-hidden className={`absolute text-indigo-600 transition-[transform,opacity] duration-500 ease-out group-hover/theme:-rotate-12 motion-reduce:transition-none dark:text-indigo-300 ${theme === "dark" ? "-rotate-90 scale-0 opacity-0" : "rotate-0 scale-100 opacity-100"}`} />
                  </button>
                  <button type="button" onClick={() => setLogoutOpen(true)} aria-label="Log out" title="Log out"
                    className="group/logout grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text2 transition-[background-color,color,transform] duration-150 active:scale-95 hover:bg-rose-500/10 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:hover:text-rose-300">
                    <LogOut size={14} aria-hidden className="transition-transform duration-200 ease-out group-hover/logout:translate-x-0.5 motion-reduce:transition-none" />
                  </button>
                </>
              )}
            </div>
          </div>
        </nav>
      </div>

      {/* Main */}
      <main className="flex-1 flex flex-col bg-dark-bg min-w-0 overflow-hidden">
        {/* Global Navigation Header. Closed, it collapses to nothing rather
            than holding a 56px band for one icon — pages have their own search
            button, and Ctrl+K works from anywhere. */}
        <header
          style={{ paddingRight: "calc(var(--tdo-right-panel-w, 0px) + 1.5rem)" }}
          className={`relative z-[80] flex shrink-0 items-center justify-end pl-6 transition-all duration-200 ${searchOpen ? "h-14 border-b border-dark-border bg-dark-bg2/40 backdrop-blur-md" : "h-0 overflow-visible"
            }`}
        >
          <div className={`w-full max-w-md relative ${searchOpen ? "" : "hidden"}`} ref={searchRef}>
            <div className="relative flex items-center">
              <Search className="absolute left-3 text-dark-text3" size={15} />
              <input
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setSearchActive(true);
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" && searchResults.length > 0) {
                    e.preventDefault();
                    handleResultClick(searchResults[0]);
                  }
                }}
                onFocus={() => setSearchActive(true)}
                placeholder="Global Search... (Ctrl+K)"
                className="w-full bg-dark-bg/60 border border-dark-border hover:border-dark-border/80 focus:border-indigo-500 rounded-lg pl-9 pr-8 py-1.5 text-xs text-dark-text focus:outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  onClick={() => {
                    setSearchQuery("");
                    setSearchResults([]);
                  }}
                  className="absolute right-3 text-dark-text3 hover:text-dark-text"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {searchActive && (searchQuery.trim() || searchLoading) && (
              <div className="absolute top-full left-0 right-0 z-[89] mt-1 max-h-96 overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-2xl">
                {(<PageLoadingBoundary loading={searchLoading} compact skeleton={<PageSkeleton name="dashboard search"><div className="space-y-1">{[0, 1, 2, 3].map(row => <div key={row} className="grid grid-cols-[40px_minmax(0,1fr)] gap-3 p-2"><SkBlock width={40} height={40} /><div className="space-y-2"><SkBlock width="50%" height={12} /><SkBlock width="75%" height={16} /></div></div>)}</div></PageSkeleton>}>{searchLoading ? null : searchResults.length === 0 ? (
                  <div className="px-3 py-4 text-xs text-dark-text3 italic">
                    No matching products found.
                  </div>
                ) : (
                  <div className="flex flex-col gap-1">
                    {searchResults.map(prod => (
                      <div
                        key={prod.style_number}
                        className="grid grid-cols-[40px_minmax(0,1fr)] gap-3 p-2 rounded-lg hover:bg-dark-bg3 transition-colors cursor-pointer border border-transparent hover:border-dark-border/40"
                        onClick={() => handleResultClick(prod)}
                      >
                        <img
                          src={prod.image_url || "/placeholder-image.png"}
                          alt={prod.style_number}
                          onError={e => {
                            (e.target as HTMLImageElement).src = "https://images.unsplash.com/photo-1595777457583-95e059d581b8?w=80";
                          }}
                          className="w-10 h-10 object-cover rounded bg-dark-bg border border-dark-border/40 shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 text-xs font-bold text-dark-text">{prod.style_number}</span>
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {getVisibleInternalTags(prod.internal_tags || []).map((t: string) => (
                              <span
                                key={t}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSectionBadgeClick(prod.style_number, `/products?search=tag:${encodeURIComponent(t)}`);
                                }}
                                className="text-[9px] px-1.5 py-0.5 rounded border border-indigo-500/25 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 transition-colors cursor-pointer"
                                title={`Filter products by #${t}`}
                              >
                                #{t}
                              </span>
                            ))}
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-1" onClick={e => e.stopPropagation()}>
                            {prod.active_sections.map(sec => {
                              let label = sec.toUpperCase();
                              let path = getSectionPath(sec);
                              const destinations = getSectionDestinations(prod, sec, path);
                              const rawCount = prod.section_counts?.[sec] ?? destinations.length;
                              const destinationCount = destinations.length > 0 ? destinations.length : rawCount;
                              const visitKey = destinationKey(prod.style_number, sec);
                              const visitedCount = visitedSearchDestinations[visitKey] || 0;
                              const count = Math.max(0, destinationCount - visitedCount);
                              if (sec === "errors") {
                                label = "LISTING MAINTENANCE";
                              } else if (sec === "customer_master") {
                                label = "CUSTOMER MASTER";
                              }

                              if (sec.startsWith("custom_sheet:")) {
                                const sheetKey = sec.substring("custom_sheet:".length);
                                const sheet = customSheets.find(s => s.sheet_key === sheetKey);
                                label = sheet ? sheet.label.toUpperCase() : "SHEET";
                              }
                              return (
                                <button
                                  key={sec}
                                  onClick={() => count > 0 && handleSectionDestinationClick(prod, sec, path)}
                                  disabled={count <= 0}
                                  className={`group text-[9px] font-bold px-2 py-0.5 rounded border transition-all uppercase ${count > 0
                                    ? "bg-indigo-600/20 text-indigo-300 hover:bg-indigo-600 hover:text-white focus:bg-indigo-600 focus:text-white border-indigo-500/20"
                                    : "cursor-not-allowed bg-dark-bg3/50 text-dark-text3 border-dark-border/50 opacity-70"
                                    }`}
                                  title={count > 0 ? `Open style in ${label}` : `No matching records in ${label}`}
                                >
                                  {label} <span className="ml-1 rounded bg-indigo-500/20 px-1 text-[8px] text-current group-hover:text-white group-focus:text-white">{count}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}</PageLoadingBoundary>)}
              </div>
            )}
          </div>
        </header>

        <div ref={contentScrollRef} className={`flex-1 min-h-0 min-w-0 ${loc.pathname === "/stylehub" ? "overflow-hidden" : "overflow-y-auto"}`}>
          <WorkspaceCatalogContext.Provider value={subtabsFor}><CustomPageNavigationContext.Provider value={canSeeCustomPages ? templateNavigation : null}>
            {onOrdersPage ? <OrdersPage tabs={[...ordersTabs, ...templateSectionTabs.orders]} onCreateTemplate={canEditCustomPages ? () => setIsPageBuilderOpen(true) : undefined}>{children}</OrdersPage>
              : onInventoryPage ? <InventoryPage tabs={[...inventorySectionTabs, ...templateSectionTabs.inventory]}>{children}</InventoryPage>
                : onListingPage ? <ListingWorkspace tabs={[...listingSectionTabs, ...templateSectionTabs.listing]}>{children}</ListingWorkspace>
                  : loc.pathname === "/audit-template" ? <OrdersPage title="Audit Template" icon={dashboardIcon("ShieldCheck")} tabs={[{ path: "/audit-template", label: "Audit Template", dashboard: { component: "AuditPage", icon: "ShieldCheck" } }]}>{children}</OrdersPage>
                    : onAdminWorkspacePage ? <AdminWorkspace tabs={adminSectionTabs}>{children}</AdminWorkspace>
                      : onTeamAutomationPage ? <TeamAutomationWorkspace tabs={[...teamAutomationSectionTabs, ...templateSectionTabs.teamAutomation]}>{children}</TeamAutomationWorkspace>
                        : onMarketingPage ? <MarketingWorkspace tabs={marketingSectionTabs}>{children}</MarketingWorkspace>
                          : onCustomersSupportPage ? <CustomersSupportWorkspace tabs={customersSupportSectionTabs}>{children}</CustomersSupportWorkspace>
                            : onWholesalePage ? <WholesaleWorkspace tabs={wholesaleSectionTabs}>{children}</WholesaleWorkspace>
                              : <StandaloneDashboard path={loc.pathname} title={displayPageTitle(standaloneTemplate?.title ?? standaloneDashboard?.label ?? "")} icon={standaloneDashboard?.icon} pageId={standaloneTemplate?.id} defaultExpanded={standaloneDashboard?.id === "onboarding_tracker"}>{children}</StandaloneDashboard>}
          </CustomPageNavigationContext.Provider></WorkspaceCatalogContext.Provider>
        </div>
      </main>

      <ConfirmDialog open={logoutOpen} title="Log out of TDO OS?" detail="You will need to sign in again to continue." icon={<LogOut size={18} />}
        confirmLabel="Log out" cancelLabel="Stay" confirmVariant="solid" onCancel={() => setLogoutOpen(false)}
        onConfirm={() => { setLogoutOpen(false); auth.logout(); nav("/login"); }} />

      {navSearchOpen && <NavSearchModal title="Search panels, tabs and sub-tabs" items={navSearchItems()} onClose={() => setNavSearchOpen(false)}
        onPick={item => { setOpenSections(prev => ({ ...prev, [item.crumbs[0]]: true })); }} />}

      {/* Dynamic Sheet Create Modal */}
      {isEcommerceDialogOpen && (
        <Suspense fallback={null}>
          <EcommerceDashboardDialog
            open={isEcommerceDialogOpen}
            onClose={() => setIsEcommerceDialogOpen(false)}
            onCreated={(dashboardKey) => {
              setIsEcommerceDialogOpen(false);
              setOpenSections(prev => ({ ...prev, [ECOMMERCE_SECTION_GROUP]: true }));
              fetchEcommerceDashboards();
              nav(ecommerceDashboardPath(dashboardKey));
            }}
          />
        </Suspense>
      )}

      {ecommerceToDelete && (
        <EcommerceConfirmDialog
          title={<>Do you really want to delete the dashboard <strong className="font-bold">{ecommerceToDelete.label}</strong>?</>}
          detail="All of its rows and columns will be removed. You can restore it from Settings › Recycle Bin."
          onConfirm={async () => {
            await ecommerceApi.remove(ecommerceToDelete.key);
            const path = ecommerceDashboardPath(ecommerceToDelete.key);
            setEcommerceDashboards(current => current.filter(dash => dash.key !== ecommerceToDelete.key));
            if (loc.pathname === path) nav(ecommerceDashboardPath("discounts"));
          }}
          onClose={() => setEcommerceToDelete(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(customPageToDelete)}
        title={`Delete custom page “${customPageToDelete?.title || ""}”?`}
        detail={customPageDeleteError || "All rows, connections, and customization for this page will be permanently removed."}
        confirmLabel="Delete page"
        cancelLabel="Keep page"
        busy={customPageDeleteBusy}
        busyLabel="Deleting..."
        confirmVariant="solid"
        size="md"
        onConfirm={() => void deleteCustomPageFromSidebar()}
        onCancel={() => { if (!customPageDeleteBusy) { setCustomPageToDelete(null); setCustomPageDeleteError(""); } }}
      />

      {(isCreateModalOpen || isEditModalOpen) && (
        <div className="tdo-dialog-scrim fixed inset-0 flex items-center justify-center z-[100] p-4">
          <div className="card w-full max-w-md max-h-[90vh] border-dark-border bg-dark-bg2 text-dark-text p-6 rounded-xl shadow-2xl relative flex flex-col overflow-hidden">
            <button
              onClick={() => {
                setIsCreateModalOpen(false);
                setIsEditModalOpen(false);
              }}
              className="absolute right-4 top-4 text-dark-text3 hover:text-dark-text transition-colors z-10"
            >
              <X size={16} />
            </button>

            <h3 className="text-sm font-bold text-dark-text mb-1 flex items-center gap-2 border-b border-dark-border/40 pb-3 shrink-0">
              {isEditModalOpen ? (
                <Share2 size={16} className="text-indigo-400" />
              ) : (
                <Plus size={16} className="text-indigo-400 animate-pulse" />
              )}
              {isEditModalOpen ? `Share "${sheetLabel}"` : `Add Subsection to ${selectedSectionGroup}`}
            </h3>
            <p className="text-[11px] text-dark-text3 mb-4 leading-relaxed mt-2 font-sans shrink-0">
              Connect a Google Sheet to render it as a dynamic subsection. Access will be governed by the section role and custom email permissions.
            </p>

            {modalError && (
              <div className="mb-4 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-[11px] text-red-300 font-sans shrink-0">
                {modalError}
              </div>
            )}

            <form onSubmit={isEditModalOpen ? handleEditSheetSubmit : handleCreateSheetSubmit} className="flex-1 flex flex-col min-h-0 space-y-4">
              <div className="flex-1 overflow-y-auto pr-1 space-y-4 custom-scrollbar pb-2">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                    Subsection Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={sheetLabel}
                    onChange={(e) => setSheetLabel(e.target.value)}
                    placeholder="e.g. Inbound Shipping logs"
                    className="input-field w-full text-xs"
                  />
                </div>

                {!isEditModalOpen && (
                  <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                        Custom fields
                      </label>
                      <button
                        type="button"
                        onClick={() => setCustomFields(fields => [...fields, ""])}
                        className="text-[10px] font-semibold text-indigo-300 hover:text-indigo-200"
                      >
                        + Add field
                      </button>
                    </div>
                    <p className="text-[10px] text-dark-text3">These become the initial columns in the new sheet.</p>
                    {customFields.map((field, index) => (
                      <div key={index} className="flex gap-2">
                        <input
                          type="text"
                          value={field}
                          onChange={event => setCustomFields(fields => fields.map((item, itemIndex) => itemIndex === index ? event.target.value : item))}
                          placeholder={`Field ${index + 1}`}
                          className="input-field flex-1 text-xs"
                        />
                        {customFields.length > 1 && (
                          <button type="button" onClick={() => setCustomFields(fields => fields.filter((_, itemIndex) => itemIndex !== index))} className="text-dark-text3 hover:text-red-300" title="Remove field">
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                    <label className="flex items-center justify-between gap-3 pt-1 text-[10px] font-semibold text-dark-text2 uppercase tracking-wide">
                      Starting blank rows
                      <input
                        type="number"
                        min={0}
                        max={1000}
                        value={initialRows}
                        onChange={event => setInitialRows(Math.max(0, Math.min(1000, Number(event.target.value) || 0)))}
                        className="input-field w-24 text-xs"
                      />
                    </label>
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                    Google Sheet Link *
                  </label>
                  <input
                    type="url"
                    required
                    value={sheetUrl}
                    onChange={(e) => setSheetUrl(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    className="input-field w-full text-xs"
                  />
                </div>

                {/* Service Account Edit Access Warning Alert */}
                {sheetUrl.trim() && saHasEditAccess === false && (
                  <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex flex-col gap-2 font-sans">
                    <div className="flex items-center gap-2 font-semibold text-amber-300 text-xs">
                      <ShieldAlert size={16} className="text-amber-400 shrink-0 animate-pulse" />
                      <span>
                        {saStatus === "viewer_only"
                          ? "Editor Permission Required (Currently Viewer Only)"
                          : "Service Account Not Shared"}
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-200/90 leading-relaxed">
                      {saStatus === "viewer_only" ? (
                        <>
                          This service account is currently listed as <strong>Viewer</strong>. Please open Google Sheets share settings and change permission to <strong>Editor</strong> for:
                        </>
                      ) : (
                        <>
                          This Google Sheet is not shared with our system email address. Please share the sheet with <strong>Editor</strong> access to:
                        </>
                      )}
                    </p>
                    <div className="flex items-center gap-2 bg-dark-bg/80 p-2 rounded border border-amber-500/25 text-[11px] font-mono">
                      <span className="truncate flex-1 text-amber-100 font-medium select-all">{saEmail}</span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(saEmail);
                          setCopiedEmail(true);
                          setTimeout(() => setCopiedEmail(false), 2000);
                        }}
                        className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 hover:text-amber-200 font-sans font-semibold text-[10px] shrink-0 transition-colors flex items-center gap-1 border border-amber-500/30 cursor-pointer"
                      >
                        {copiedEmail ? <CheckCircle2 size={12} className="text-emerald-400" /> : null}
                        {copiedEmail ? "Copied!" : "Copy Email"}
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                    Sheet Tab Name *
                  </label>
                  {(<PageLoadingBoundary loading={fetchingTabs} compact skeleton={<PageSkeleton name="spreadsheet tabs"><div className="space-y-2 rounded-lg border border-dark-border p-2.5">{[0, 1, 2, 3].map(row => <div key={row} className="flex items-center gap-2"><SkBlock width={14} height={14} /><SkBlock width="60%" height={12} /></div>)}</div></PageSkeleton>}>{fetchingTabs ? null : availableTabs.length > 0 ? (
                    <div className="border border-dark-border/40 rounded-lg p-2.5 max-h-36 overflow-y-auto bg-dark-bg3/10 space-y-2 custom-scrollbar">
                      {availableTabs.map(t => {
                        const currentTabs = sheetTab.split(",").map(x => x.trim()).filter(Boolean);
                        const isChecked = currentTabs.includes(t);
                        return (
                          <label key={t} className="flex items-center gap-2 text-xs text-dark-text2 cursor-pointer hover:text-dark-text font-sans select-none">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                let nextTabs: string[];
                                if (e.target.checked) {
                                  nextTabs = [...currentTabs, t];
                                } else {
                                  nextTabs = currentTabs.filter(x => x !== t);
                                }
                                setSheetTab(nextTabs.join(", "));
                              }}
                              className="rounded border-dark-border bg-dark-bg text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
                            />
                            <span>{t}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <input
                      type="text"
                      required
                      value={sheetTab}
                      onChange={(e) => setSheetTab(e.target.value)}
                      placeholder="e.g. Sheet1"
                      className="input-field w-full text-xs"
                    />
                  )}</PageLoadingBoundary>)}
                </div>

                <div className="border-t border-dark-border/40 my-3" />

                {/* Add People Section */}
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                    Add People
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="email"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder={saHasEditAccess === false ? "Share sheet with tdo-ops first..." : "Enter email address..."}
                      disabled={saHasEditAccess === false || isSyncingPermission}
                      className="input-field flex-1 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (saHasEditAccess !== false) handleAddPerson();
                        }
                      }}
                    />
                    <select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as any)}
                      disabled={saHasEditAccess === false || isSyncingPermission}
                      className="input-field w-24 text-xs font-sans disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                    </select>
                    <button
                      type="button"
                      onClick={handleAddPerson}
                      disabled={saHasEditAccess === false || isSyncingPermission}
                      title={saHasEditAccess === false ? "Please share Google Sheet with tdo-ops@email-agent-491107.iam.gserviceaccount.com as Editor first" : ""}
                      className="btn-primary text-xs px-3.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {/* People with access list */}
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                      People with access
                    </label>
                    {isSyncingPermission && (
                      <span className="flex items-center gap-1 text-[10px] text-indigo-400 font-sans">
                        <RefreshCw size={10} /> Syncing with Google Drive…
                      </span>
                    )}
                  </div>
                  <div className="max-h-36 overflow-y-auto pr-1 border border-dark-border/40 rounded-lg p-2 bg-dark-bg3/25 divide-y divide-dark-border/30 custom-scrollbar">
                    {/* Owner (You) */}
                    <div className="flex items-center justify-between py-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-6 h-6 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center justify-center font-bold text-[10px] shrink-0 uppercase">
                          {auth.user?.name?.[0] || "A"}
                        </div>
                        <div className="min-w-0 font-sans">
                          <p className="text-xs font-semibold text-dark-text truncate">{auth.user?.name} (You)</p>
                          <p className="text-[9px] text-dark-text3 truncate">{auth.user?.email || "Admin"}</p>
                        </div>
                      </div>
                      <span className="text-[10px] text-dark-text3 font-semibold select-none pr-3 font-sans">Owner</span>
                    </div>

                    {/* List of custom emails */}
                    {people.map(p => {
                      const isSA = p.email.toLowerCase().trim() === saEmail.toLowerCase().trim();
                      const needsEditor = isSA && p.role === "viewer";
                      return (
                        <div key={p.email} className="flex items-center justify-between py-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className={`w-6 h-6 rounded-full border flex items-center justify-center font-bold text-[10px] shrink-0 uppercase ${getAvatarColor(p.email)}`}>
                              {p.email[0]}
                            </div>
                            <div className="min-w-0 font-sans flex items-center gap-1.5">
                              <p className="text-xs font-medium text-dark-text truncate">{p.email}</p>
                              {needsEditor && (
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-medium shrink-0">
                                  Needs Editor
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <select
                              value={p.role}
                              disabled={saHasEditAccess === false || isSyncingPermission}
                              title={saHasEditAccess === false ? "First grant Editor access to tdo-ops@email-agent-491107.iam.gserviceaccount.com in Google Sheets to modify permissions" : ""}
                              onChange={(e) => {
                                if (e.target.value === "remove") {
                                  handleRemovePerson(p.email);
                                } else {
                                  handleRoleChange(p.email, e.target.value as any);
                                }
                              }}
                              className="bg-transparent border-0 text-[11px] text-dark-text2 font-semibold focus:ring-0 cursor-pointer text-right outline-none pr-1 font-sans disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <option value="viewer" className="bg-dark-bg2">Viewer</option>
                              <option value="editor" className="bg-dark-bg2">Editor</option>
                              <option value="remove" className="bg-dark-bg2 text-red-400">Remove access</option>
                            </select>
                          </div>
                        </div>
                      );
                    })}

                    {people.length === 0 && (
                      <div className="py-4 text-center text-[10px] text-dark-text3 font-sans select-none">
                        No specific users added. Manage public access via General Access below.
                      </div>
                    )}
                  </div>
                </div>

                {/* General Access settings */}
                <div className="flex flex-col gap-1.5 border border-dark-border/40 rounded-lg p-3 bg-dark-bg3/10 mt-1">
                  <label className="text-[10px] font-semibold text-dark-text2 tracking-wide uppercase font-sans">
                    General access
                  </label>
                  <div className="flex items-center justify-between gap-3 mt-1">
                    <div className="flex items-start gap-2 min-w-0">
                      <div className={`w-7 h-7 rounded-full flex items-center justify-center border shrink-0 mt-0.5 ${generalAccess === "restricted"
                        ? "bg-dark-bg3 text-dark-text3 border-dark-border"
                        : "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                        }`}>
                        {generalAccess === "restricted" ? <Lock size={13} /> : <Globe size={13} />}
                      </div>
                      <div className="min-w-0 font-sans">
                        <p className="text-xs font-bold text-dark-text leading-tight">
                          {generalAccess === "restricted" ? "Restricted" : "Anyone with the link"}
                        </p>
                        <p className="text-[10px] text-dark-text3 leading-normal mt-0.5 pr-2">
                          {generalAccess === "restricted"
                            ? "Only people explicitly added can view or edit this sub-section."
                            : "Anyone on this site with the link can view or edit based on the role."}
                        </p>
                      </div>
                    </div>
                    <select
                      value={generalAccess}
                      onChange={(e) => setGeneralAccess(e.target.value as any)}
                      className="input-field w-28 text-xs shrink-0 select-none cursor-pointer font-sans"
                    >
                      <option value="restricted">Restricted</option>
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-dark-border pt-4 mt-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateModalOpen(false);
                    setIsEditModalOpen(false);
                  }}
                  className="btn-secondary"
                  disabled={isSaving}
                >
                  Cancel
                </button>
                <button aria-busy={isSaving}
                  type="submit"
                  className="btn-primary flex items-center gap-1.5"
                  disabled={isSaving}
                >
                  {isSaving ? (
                    <>
                      <RefreshCw size={12} /> {isEditModalOpen ? "Saving…" : "Creating…"}
                    </>
                  ) : (
                    <>{isEditModalOpen ? "Save Changes" : "Create Subsection"}</>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Dynamic Subsection Confirmation Modal */}
      {sheetToDelete && (
        <div className="fixed inset-0 bg-dark-bg/85 backdrop-blur-sm flex items-center justify-center z-[60] p-4 animate-fadeIn">
          <div className="card w-full max-w-sm border-red-500/20 bg-dark-bg2 text-dark-text p-6 rounded-xl shadow-2xl relative">
            <button
              onClick={() => setSheetToDelete(null)}
              className="absolute right-4 top-4 text-dark-text3 hover:text-dark-text transition-colors"
            >
              <X size={16} />
            </button>

            <h3 className="text-sm font-bold text-red-400 mb-1 flex items-center gap-2 border-b border-dark-border/40 pb-3">
              <Trash2 size={16} />
              Delete Subsection?
            </h3>
            <p className="text-xs text-dark-text3 mt-3 mb-5 leading-relaxed font-sans">
              Are you sure you want to delete the dynamic subsection <strong>"{sheetToDelete.label}"</strong>? This will permanently remove it and revoke all access.
            </p>

            <div className="flex justify-end gap-2 border-t border-dark-border pt-4">
              <button
                type="button"
                onClick={() => setSheetToDelete(null)}
                className="btn-secondary text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleDeleteCustomSheet(sheetToDelete.sheet_key)}
                className="bg-red-500 hover:bg-red-650 text-white font-semibold text-xs px-4 py-1.5 rounded-lg border border-red-600 transition-colors flex items-center gap-1.5 shadow-lg shadow-red-950/10"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {isPageBuilderOpen && (
        <Suspense fallback={null}>
          <CustomPageBuilderModal
            isOpen={isPageBuilderOpen}
            onClose={() => setIsPageBuilderOpen(false)}
            onSuccess={async (newId) => {
              await fetchCustomPagesList();
              nav(`/custom-page/${newId}`);
            }}
          />
        </Suspense>
      )}
      <GlobalNotifications />
      {auth.user && <ViktorBackgroundPoller />}
    </div>
  );
}
