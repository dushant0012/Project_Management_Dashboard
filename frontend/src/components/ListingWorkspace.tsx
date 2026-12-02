import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { ClipboardList, ExternalLink, ListChecks, RefreshCw, ScanSearch, type LucideIcon } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";

export const LISTING_WORKSPACE_PATH = "/listing-workspace";
export const REFERENCE_DATA_PATH = `${LISTING_WORKSPACE_PATH}/reference-data`;
const REFERENCE_PAGES = [
  { id: "ecommerce_size_chart", label: "Size Chart" },
  { id: "ecommerce_discount_sheet", label: "Discount Sheet" },
];
const LISTING_PAGES = [
  "product_errors", "audit", "alt_tag", "stylehub",
  "ecommerce_size_chart", "ecommerce_discount_sheet", "product_listings_health",
];
const TOOL_PAGES = ["product_listing", "product_scraper", "shopify_generator"];
const GROUPED_TOOLS = ["product_listing", "product_scraper", "shopify_generator"];
const LISTING_LABELS: Record<string, string> = {
  audit: "Google health",
  alt_tag: "Alt tags",
  stylehub: "Images",
  product_listings_health: "Listings Health",
};

export const listingExternalTools = (dashboards: DashboardMenuItem[]) => dashboards.filter(item => GROUPED_TOOLS.includes(item.id) && /^https?:\/\//i.test(item.path));

export function referenceDataTabs(dashboards: DashboardMenuItem[]) {
  return REFERENCE_PAGES.flatMap(section => {
    const dashboard = dashboards.find(item => item.id === section.id);
    return dashboard ? [{ path: dashboard.path, label: section.label, dashboard }] : [];
  });
}

export function isListingDashboard(item: DashboardMenuItem) {
  return LISTING_PAGES.includes(item.id) || (item.navigation && item.id !== "tdo_sop" && (
    item.group.trim().toLowerCase() === "tool" || TOOL_PAGES.includes(item.id)
  ));
}

// Access and global enable/disable checks are applied by callers, as for Orders.
export function listingTabs(dashboards: DashboardMenuItem[]) {
  const listing = dashboards.find(item => item.id === "product_errors");
  const tools = dashboards.filter(item => isListingDashboard(item) && !LISTING_PAGES.includes(item.id));
  const pages = LISTING_PAGES.slice(1).flatMap(id => {
    const item = dashboards.find(candidate => candidate.id === id);
    return item ? [item] : [];
  });
  let groupedToolsAdded = false;
  let referenceAdded = false;
  const referenceTabs = referenceDataTabs(dashboards);
  return [...(listing ? [listing] : []), ...tools, ...pages].flatMap(dashboard => {
    const external = /^https?:\/\//i.test(dashboard.path);
    const grouped = external && GROUPED_TOOLS.includes(dashboard.id);
    if (grouped && groupedToolsAdded) return [];
    if (grouped) groupedToolsAdded = true;
    const reference = REFERENCE_PAGES.some(item => item.id === dashboard.id);
    if (reference && referenceAdded) return [];
    if (reference) referenceAdded = true;
    return {
      path: reference ? REFERENCE_DATA_PATH : grouped ? `${LISTING_WORKSPACE_PATH}/tools` : external ? `${LISTING_WORKSPACE_PATH}/tools/${encodeURIComponent(dashboard.id)}` : dashboard.path,
      label: reference ? "Reference data" : grouped ? "Tool Tab" : LISTING_LABELS[dashboard.id] || dashboard.label,
      activePaths: reference ? referenceTabs.map(tab => tab.path) : undefined,
      referenceTabs: reference ? referenceTabs : undefined,
      dashboard, external,
    };
  });
}

export function isListingPath(path: string, dashboards: DashboardMenuItem[]) {
  return path === LISTING_WORKSPACE_PATH || listingTabs(dashboards).some(tab => tab.path === path)
    || referenceDataTabs(dashboards).some(tab => tab.path === path)
    || listingExternalTools(dashboards).some(item => path === `${LISTING_WORKSPACE_PATH}/tools/${encodeURIComponent(item.id)}`);
}

export default function ListingWorkspace({ tabs, children, onCreateTemplate }: { tabs: (WorkspaceTab & { referenceTabs?: ReturnType<typeof referenceDataTabs> })[]; children: ReactNode; onCreateTemplate?: () => void }) {
  const { pathname } = useLocation();
  const references = tabs.find(tab => tab.referenceTabs)?.referenceTabs || [];
  const inReferenceData = pathname === REFERENCE_DATA_PATH || references.some(tab => tab.path === pathname);
  const toolPath = `${LISTING_WORKSPACE_PATH}/tools`;
  const orderedTabs = [...tabs.filter(tab => tab.path !== toolPath), ...tabs.filter(tab => tab.path === toolPath)];
  return <OrdersPage title="Listing" icon={ListChecks} tabs={orderedTabs} onCreateTemplate={onCreateTemplate}>
    {inReferenceData ? <div className="flex h-full min-h-0 flex-col">
      <nav aria-label="Reference data sections" className="flex shrink-0 gap-2 overflow-x-auto border-b border-dark-border px-4 py-3">
        {references.map(tab => <NavLink key={tab.path} to={tab.path}
          className={({ isActive }) => `shrink-0 rounded-md border px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${isActive ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text"}`}>
          {tab.label}
        </NavLink>)}
      </nav>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div> : children}
  </OrdersPage>;
}

export function ListingToolTab({ tools }: { tools: DashboardMenuItem[] }) {
  return <section aria-label="Listing tools" className="mx-auto w-full max-w-[1440px] p-4 sm:p-6">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-dark-text2">Choose a workspace to get started.</p>
      <span className="inline-flex items-center gap-1.5 text-xs text-dark-text3"><ExternalLink size={12} aria-hidden="true" />Opens in a new tab</span>
    </div>
    <div className="grid auto-rows-fr gap-4 md:grid-cols-2 xl:grid-cols-3">
      {tools.map(dashboard => <ToolLaunchCard key={dashboard.id} dashboard={dashboard} />)}
    </div>
  </section>;
}

const TOOL_PRESENTATION: Record<string, { icon: LucideIcon; tone: string; description: string }> = {
  product_listing: {
    icon: ClipboardList,
    tone: "border-indigo-500/20 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
    description: "Review product listings in your listing workspace.",
  },
  product_scraper: {
    icon: ScanSearch,
    tone: "border-sky-500/20 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    description: "Access the product scraping workspace.",
  },
  shopify_generator: {
    icon: RefreshCw,
    tone: "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    description: "Open the Shopify generator and vendor sync workspace.",
  },
};

function ToolLaunchCard({ dashboard }: { dashboard: DashboardMenuItem }) {
  const presentation = TOOL_PRESENTATION[dashboard.id];
  const Icon = presentation?.icon || ExternalLink;
  let hostname = "";
  try { hostname = new URL(dashboard.path).hostname.replace(/^www\./, ""); } catch { /* The original link remains available. */ }
  return <a href={dashboard.path} target="_blank" rel="noopener noreferrer"
    aria-label={`Open ${dashboard.label} (opens in a new tab)`}
    className="group flex min-h-[230px] min-w-0 flex-col rounded-xl border border-dark-border bg-dark-bg2 p-5 text-left transition-colors hover:border-indigo-400/60 hover:bg-dark-bg3/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-dark-bg sm:p-6">
    <span className={`mb-5 grid h-11 w-11 shrink-0 place-items-center rounded-lg border ${presentation?.tone || "border-dark-border bg-dark-bg3 text-dark-text2"}`}>
      <Icon size={21} strokeWidth={1.75} aria-hidden="true" />
    </span>
    <h2 className="text-xs font-semibold tracking-tight text-dark-text">{dashboard.label}</h2>
    <p className="mb-6 mt-2 max-w-sm text-xs leading-relaxed text-dark-text3">{presentation?.description || dashboard.description}</p>
    <div className="mt-auto flex min-w-0 items-center justify-between gap-3 border-t border-dark-border pt-4">
      <span className="min-w-0 truncate text-[11px] text-dark-text3" title={hostname}>{hostname}</span>
      <span className="inline-flex shrink-0 items-center gap-2 rounded-md border border-indigo-500/20 bg-indigo-500/10 px-3 py-2 text-xs font-semibold text-indigo-700 transition-colors group-hover:border-indigo-600 group-hover:bg-indigo-600 group-hover:text-white dark:text-indigo-300 dark:group-hover:text-white">
        Open tool<ExternalLink size={13} aria-hidden="true" />
      </span>
    </div>
  </a>;
}

export function ListingExternalTool({ dashboard }: { dashboard: DashboardMenuItem }) {
  return <div className="max-w-lg p-4 sm:p-6"><ToolLaunchCard dashboard={dashboard} /></div>;
}
