import { createContext, useContext, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { canUseDashboardFeature, isDashboardTabOn, type DashboardMenuItem } from "./dashboardMenu";

export type SubtabOption = { key: string; label: string; count?: number };
export type Subtab = SubtabOption & { filters?: readonly SubtabOption[] };
export type PublishedSubtabs = { path: string; tabs: Subtab[]; active?: string };

/** The secondary panel listens here; null means the page is not inside a workspace. */
export const WorkspaceSubtabsContext = createContext<((value: PublishedSubtabs | null) => void) | null>(null);

/**
 * Hands a page's sub-tabs to the secondary panel and follows `?tab=` links from it.
 * Returns true when the panel shows them, so the page hides its own strip.
 */
export function useWorkspaceSubtabs(tabs: readonly Subtab[], active: string | undefined, select: (key: string) => void, enabled = true): boolean {
  const publisher = useContext(WorkspaceSubtabsContext);
  const publish = enabled ? publisher : null;
  const { pathname, search } = useLocation();
  const keys = tabs.map(tab => tab.key).join("|");
  const signature = JSON.stringify(tabs.map(({ key, label, count, filters }) => [key, label, count, filters]));
  const selectRef = useRef(select);
  selectRef.current = select;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const wanted = new URLSearchParams(search).get("tab");
  // A `?tab=` link replaces the whole query, so for one render the page can fall back to its
  // default tab before it follows the link; the panel box would glide there and back. Until the
  // page reaches the asked-for tab, the panel shows that tab.
  const pending = useRef<{ wanted: string | null; key: string | null }>({ wanted: null, key: null });
  if (pending.current.wanted !== wanted) pending.current = { wanted, key: wanted && tabs.some(tab => tab.key === wanted) ? wanted : null };
  if (pending.current.key === active) pending.current.key = null;
  const shown = pending.current.key ?? active; // ponytail: assumes select(wanted) succeeds; a page that refuses it keeps the panel on `wanted`

  useEffect(() => {
    publish?.({ path: pathname, tabs: [...tabsRef.current], active: shown });
    return () => publish?.(null);
  }, [publish, pathname, signature, shown]);

  useEffect(() => {
    if (enabled && wanted && tabsRef.current.some(tab => tab.key === wanted)) selectRef.current(wanted);
  }, [enabled, wanted, keys]);

  return Boolean(publish);
}

type CatalogEntry = [key: string, label: string, feature?: string, section?: string];
const CONNECTION_SHEET = "Connection Sheet";

/**
 * Sub-tabs of pages not open yet, so the panel and search can reach them. Keys match each
 * page's own. Once a page is open, the list it publishes replaces this one.
 */
const SUBTAB_CATALOG: Record<string, CatalogEntry[]> = {
  "/audit": [["all", "All audits"], ["acct", "Account & Website"], ["feed", "Products & Feed"], ["policy", "Policy & Returns"], ["ship", "Shipping & Coverage"], ["ads", "Ads & Promotions"], ["mon", "Monitoring"]],
  "/shipstation-exceptions": [["action", "Action queue"], ["mine", "My work"], ["waiting", "Waiting"], ["resolved", "Resolved"], ["review", "Data review"]],
  "/customer-master": [["dashboard", "Overview"], ["whiteboard", "First Overview", "wl_first_overview"], ["new_customer_leads", "New Customers Leads", "wl_leads"], ["connections", "Connections", "wl_connections"]],
  "/products": [["all", "All", "products_all"], ["issues", "Sync"], ["productSync", "Product Sync"], ["imageHealth", "Image Health"], ["customLabel", "Google Custom Labels"], ["connectionSheet", CONNECTION_SHEET, "products_connection_sheet"], ["connection", "Connection", "products_connection"]],
  "/collection": [["overview", "Overview", "collection_overview"], ["connection_sheet", CONNECTION_SHEET, "collection_connection_sheet"], ["connections", "Connection", "collection_connections"]],
  "/alt-tag": [["overview", "Overview", "alt_tag_overview"], ["connection_sheet", CONNECTION_SHEET, "alt_tag_connection_sheet"], ["connection", "Connection", "alt_tag_connection"]],
  "/seo": [["overview", "Overview"], ["issues", "Issues"], ["pages", "Pages"], ["sitemaps", "Sitemaps"], ["product", "Product snippets"], ["merchant", "Merchant listings"], ["breadcrumbs", "Breadcrumbs"], ["images", "Image Metadata"], ["reviews", "Review snippets"], ["unparsable", "Unparsable structured data"], ["video-rich", "Videos"]],
  "/sop": [["overview", "Overview", "sop_overview"], ["new_overview", "New Overview", "sop_new_overview"], ["main", "Main", "sop_main"], ["connectionSheet", CONNECTION_SHEET, "sop_connection_sheet"], ["connection", "Connection", "sop_connection"]],
  "/risky-orders": [["overview", "Sheet Data", "risky_overview"], ["connection_sheet", CONNECTION_SHEET, "risky_connection_sheet"], ["connection", "Connection", "risky_connection"]],
  "/preorder-dashboard": [["board", "Pre-Order Command Center"], ["connections", "Connections"]],
  "/returns": [["returns", "Returns", "returns_returns"], ["redo_return", "Redo Return"], ["manual_returns", "Manual Returns"], ["return_analysis", "Return Analysis", "returns_return_analysis"], ["returns_health", "Returns Health"], ["connection_sheet", CONNECTION_SHEET, "returns_connection_sheet"], ["connections", "Connections", "returns_connections"]],
  "/customer-service": [["service", "Customer Service"], ["inbox", "Inbox"], ["overview", "Overview"], ["missed_calls", "Missed Calls", undefined, "missed_calls"], ["connection_sheet", CONNECTION_SHEET, "cs_connection_sheet"], ["connection", "Connection", "cs_connection"]],
  "/inventory-update": [["history", "Inventory history"], ["checks", "Assigned checks"], ["sources", "Sources"]],
  "/dropship-checker": [["overview", "Overview"], ["connection", CONNECTION_SHEET, "dropship_connection"], ["connections", "Connection", "dropship_connections"]],
  "/product-errors": [["vendor_tracker", "Overview", "pe_vendor_tracker"], ["incoming", "Incoming", "pe_incoming"], ["missing", "Missing", "pe_missing"], ["listing_queue", "Listing Queue", "pe_listing_queue"], ["vendor_coverage", "Vendor Coverage", "pe_vendor_coverage"], ["listing", "Listing"], ["listing_health", "Google Listing Health", "pe_listing_health"], ["connection_sheet", CONNECTION_SHEET, "pe_connection_sheet"], ["connections", "Connections", "pe_connections"]],
  "/designer": [["images", "Images"], ["pdp_process", "PDP Process", "des_pdp_process"], ["option1", "Option 1"], ["option2", "Option 2", "des_option2"], ["connections", "Connections"]],
  "/stylehub": [["styles", "Styles", "sh_styles"], ["history", "Upload History", "sh_history"]],
  "/viktor-logs": [["workflows", "Workflows"], ["history", "Run History", "viktor_history"], ["promptHistory", "Prompt History", "viktor_prompt_history"]],
  "/productivity": [["productivity", "Productivity", "productivity_productivity"], ["screenshots", "Screenshots", "productivity_screenshots"], ["access", "Access", "productivity_access"]],
  "/tdo-sop": [["tracker", "Responsibility Tracker"], ["hourly", "Hourly"], ["connections", "Connections"]],
  "/ads": [["campaigns", "Campaigns", "ads_meta"], ["adsets", "Ad sets", "ads_hierarchy"], ["ads", "Ads", "ads_hierarchy"], ["connection_sheet", CONNECTION_SHEET, "ads_connection_sheet"], ["connection", "Connection", "ads_connection"]],
  "/klaviyo": [["dashboard", "Overview", "email_overview"], ["klaviyo", "Klaviyo"], ["connectionSheet", CONNECTION_SHEET, "email_connection_sheet"], ["connections", "Connections", "email_connections"]],
  "/content": [["overview", "Overview"], ["connectionSheet", CONNECTION_SHEET, "content_connection_sheet"], ["connection", "Connection", "content_connection"]],
  "/reviews": [["store", "Store", "reviews_store"], ["connection_sheet", CONNECTION_SHEET, "reviews_connection_sheet"], ["connection", "Connection", "reviews_connection"]],
};

const snake = (key: string) => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

/** Same permission and on/off rules the pages apply to their own strips. */
export function catalogSubtabs(path: string, dashboard: DashboardMenuItem | undefined, dashboards: readonly DashboardMenuItem[], role: string | undefined, sections: Record<string, any> | null | undefined): Subtab[] {
  const entries = SUBTAB_CATALOG[path];
  if (!entries || !dashboard) return [];
  const access = dashboard.section ? sections?.[dashboard.section] : undefined;
  return entries.filter(([key, , feature, section]) => {
    if (!isDashboardTabOn(dashboards, dashboard.id, snake(key))) return false;
    if (section && role !== "admin" && sections?.[section]?.can_view !== true) return false;
    const featureKey = feature && `can_feature_${feature}`;
    // A feature the catalog no longer lists has no switch to honour; the page still applies its own rule.
    return !featureKey || !dashboard.features?.some(item => item.key === featureKey) || canUseDashboardFeature(dashboard, featureKey, role, access, dashboards);
  }).map(([key, label]) => ({ key, label }));
}

/** Lets the workspace shell ask Layout for sub-tabs without threading auth through every page. */
export const WorkspaceCatalogContext = createContext<((path: string) => Subtab[]) | null>(null);

/** Categories within a product view, without replacing the product tabs. */
export type NestedSubtabs = { parent: string; tabs: Subtab[]; active?: string; select: (key: string) => void };
export const NestedSubtabsContext = createContext<((value: NestedSubtabs | null) => void) | null>(null);
export function useNestedSubtabs(parent: string | null, tabs: readonly Subtab[], active: string | undefined, select: (key: string) => void) {
  const publisher = useContext(NestedSubtabsContext);
  const location = useLocation();
  const navigate = useNavigate();
  const current = useRef({ tabs, select, location, navigate });
  current.current = { tabs, select, location, navigate };
  const signature = tabs.map(tab => `${tab.key}:${tab.label}:${tab.count ?? ""}`).join("|");
  const wanted = new URLSearchParams(location.search).get("category") || "all";
  useEffect(() => {
    if (parent && publisher && current.current.tabs.some(tab => tab.key === wanted)) current.current.select(wanted);
  }, [parent, publisher, wanted, signature]);
  useEffect(() => {
    if (!parent || !publisher) return;
    publisher({ parent, tabs: [...current.current.tabs], active, select: key => {
      const { select, location, navigate } = current.current;
      select(key);
      const params = new URLSearchParams(location.search);
      if (key === "all") params.delete("category"); else params.set("category", key);
      navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash });
    } });
    return () => publisher(null);
  }, [parent, publisher, signature, active]);
  return Boolean(parent && publisher);
}
