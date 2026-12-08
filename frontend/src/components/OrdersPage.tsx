import { PanelTitleApprovalContext } from "./products/PanelTitle";
import { PanelApproval } from "./products/PanelApproval";
import { useMemo, useState, type ReactNode } from "react";
import { Package, PanelLeft, Plus, type LucideIcon } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import { isDashboardTabOn } from "../lib/dashboardMenu";
import { OrdersToolbarContext } from "./orders/OrdersToolbar";
import WorkspacePanel from "./WorkspacePanel";
import { NestedSubtabsContext, type NestedSubtabs, WorkspaceSubtabsContext, type PublishedSubtabs } from "../lib/workspaceSubtabs";
import { useLocation, useNavigate } from "react-router-dom";
import ProductPageSidebar from "./products/ProductPageSidebar";

const ORDER_SECTIONS: { path: string; label: string; dashboardPath?: string }[] = [
  { path: "/shipstation-exceptions", label: "Action queue" },
  { path: "/risky-orders", label: "Risky orders" },
  { path: "/preorder-dashboard", label: "Pre-orders" },
  { path: "/returns", label: "Returns" },
  { path: "/oos-health", label: "Out of Stock Health" },
  { path: "/order-shipping-health", label: "Order Shipping Health" },
  { path: "/shipping-cost-control", label: "Shipping Cost" },
  { path: "/orders/chargeback-risk", label: "Chargeback Risk", dashboardPath: "/customer-service" },
  { path: "/pick-desk", label: "Pick Desk" },
];

export const isOrdersPath = (path: string) => ORDER_SECTIONS.some(section => section.path === path);
// Google health and the bot-health tabs draw one compact title bar of their own (as Product Sync and Task Management do),
// so from lg up the workspace band would only leave empty space above it. Below lg it stays: it holds the menu button.
const OWN_HEADER_PAGES = new Set(["/audit", "/oos-health", "/order-shipping-health", "/onboarding-tracker", "/audit-template", "/pick-desk", "/inventory/health", "/customers-support/health", "/listing-workspace/health", "/seo", "/ads", "/klaviyo"]);

// Callers supply dashboards already filtered by the existing access rules.
export function orderTabs(dashboards: DashboardMenuItem[], canViewChargebackRisk = false) {
  return ORDER_SECTIONS.flatMap(section => {
    const dashboard = dashboards.find(item => item.path === (section.dashboardPath || section.path));
    if (section.path === "/orders/chargeback-risk") {
      if (!dashboard || !canViewChargebackRisk || !isDashboardTabOn(dashboards, "customer_service", "chargeback_risk")) return [];
      return [{ ...section, dashboard: { ...dashboard, label: section.label, component: "OrdersChargebackRiskPage" } }];
    }
    return dashboard ? [{ ...section, dashboard }] : [];
  });
}

export type WorkspaceTab = {
  path: string;
  label: string;
  dashboard?: Partial<Pick<DashboardMenuItem, "component" | "icon">>;
  activePaths?: string[];
  pageId?: string;
  onDelete?: () => void;
  defaultExpanded?: boolean;
};

export default function OrdersPage({ tabs, children, title = "Orders", icon: Icon = Package, onCreateTemplate, toolbarClassName = "", controlsBelowTabs = false, metaBelowHeader = false, className = "", pageOwnsHeader = false }: {
  tabs: WorkspaceTab[]; children: ReactNode; title?: string; icon?: LucideIcon; onCreateTemplate?: () => void; toolbarClassName?: string; controlsBelowTabs?: boolean; metaBelowHeader?: boolean; className?: string;
  /** The open page draws its own title bar (Task Management), so from lg up this one would only be an empty band above it.
   *  Below lg it stays: it holds the button that opens this workspace's menu. */
  pageOwnsHeader?: boolean;
}) {
  const [nested, setNested] = useState<NestedSubtabs | null>(null);
  const [published, setPublished] = useState<PublishedSubtabs | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [metaTarget, setMetaTarget] = useState<HTMLDivElement | null>(null);
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const productLayout = title === "Orders";
  const toolbar = useMemo(() => ({ target, metaTarget, actionsTarget, productLayout }), [target, metaTarget, actionsTarget, productLayout]);
  const { pathname } = useLocation();
  const imagesPage = pathname === "/stylehub";
  const activeLabel = tabs.find(tab => tab.path === pathname || tab.activePaths?.includes(pathname))?.label;
  const controls = <div ref={setTarget} style={metaBelowHeader ? { justifyContent: "safe flex-end" } : undefined} className={`tdo-filter-bar tdo-header-controls flex min-h-[30px] min-w-0 max-w-full flex-wrap items-center gap-2 ${controlsBelowTabs ? "w-full border-t border-dark-border py-3" : "flex-1 justify-end"} ${imagesPage ? "basis-[640px] [&>button]:shrink-0" : ""} ${toolbarClassName}`} aria-label={`${title} controls`} />;
  const sectionPill = activeLabel && activeLabel !== title ? <span className="tdo-subpill"><Icon size={10} />{title}</span> : null;
  const ownsHeader = pageOwnsHeader || OWN_HEADER_PAGES.has(pathname) || published?.active === "returns_health";
  return <NestedSubtabsContext.Provider value={setNested}><OrdersToolbarContext.Provider value={toolbar}><WorkspaceSubtabsContext.Provider value={setPublished}><div className={`flex h-full min-h-0 ${productLayout ? "orders-workspace" : ""} ${className}`}>
    {tabs.length > 0 && <WorkspacePanel title={title} icon={Icon} tabs={tabs} published={published} nested={nested} drawer={drawer} onCloseDrawer={() => setDrawer(false)} />}
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {/* Same top bar as Products: flat on the page background, tab name as title, section as subtitle, controls right. */}
      <header className={`tdo-page-header relative z-40 shrink-0 bg-dark-bg pb-1 pl-6 pr-[34px] pt-6 ${ownsHeader ? "lg:hidden" : ""}`}>
        <div className={`tdo-header-row flex items-start justify-between gap-3 ${metaBelowHeader && !imagesPage ? "flex-nowrap" : "flex-wrap"}`}>
          <div className={`flex items-start gap-2 pl-4 lg:pl-0 ${metaBelowHeader ? "shrink-0" : ""}`}>
            {tabs.length > 0 && <button type="button" onClick={() => setDrawer(true)} aria-label={`Open ${title} menu`} className="cursor-pointer rounded-md p-1 text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 lg:hidden"><PanelLeft size={18} /></button>}
            <div>
              <div className="flex flex-wrap items-center gap-3"><h1 className="text-xl font-bold text-dark-text">{activeLabel || title}</h1><PanelApproval published={published} /></div>
              {metaBelowHeader ? <div className="mt-1.5 flex flex-wrap items-center gap-1.5">{sectionPill}<div ref={setMetaTarget} className="contents" /></div> : <div ref={setMetaTarget} className="mt-1.5 flex flex-wrap items-center gap-1.5 empty:hidden">{sectionPill}</div>}
            </div>
          </div>
          {onCreateTemplate && pathname !== "/pick-desk" && pathname !== "/shipstation-exceptions" && pathname !== "/shipping-cost-control" && published?.active !== "returns_health" && <button type="button" onClick={onCreateTemplate} className="btn-secondary inline-flex items-center gap-1.5 text-xs"><Plus size={13} />Create template</button>}
          {!controlsBelowTabs && controls}
        </div>
        {controlsBelowTabs && controls}
        {productLayout && <>
          <div ref={setActionsTarget} aria-label="Order actions" className="orders-actions flex flex-wrap items-center gap-2 mt-5 empty:hidden" />
        </>}
      </header>
      <PanelTitleApprovalContext.Provider value={ownsHeader ? <div className="hidden lg:block"><PanelApproval published={published} /></div> : null}><div data-workspace-content className="min-h-0 flex-1 overflow-y-auto">{children}</div></PanelTitleApprovalContext.Provider>
    </div>
  </div></WorkspaceSubtabsContext.Provider></OrdersToolbarContext.Provider></NestedSubtabsContext.Provider>;
}

/** A dashboard outside any workspace: the secondary panel appears only if the page has sub-tabs. */
export function StandaloneDashboard({ path, title, icon, pageId, children, defaultExpanded }: { path: string; title: string; icon?: string; pageId?: string; children: ReactNode; defaultExpanded?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [published, setPublished] = useState<PublishedSubtabs | null>(null);
  const [nested, setNested] = useState<NestedSubtabs | null>(null);
  const [drawer, setDrawer] = useState(false);
  const tabs = useMemo<WorkspaceTab[]>(() => [{ path, label: title, pageId, dashboard: { icon }, defaultExpanded }], [path, title, icon, pageId, defaultExpanded]);
  const hasSubtabs = Boolean(published?.tabs.length);
  const productPage = path === "/products" || path === "/master-template-1";
  return <NestedSubtabsContext.Provider value={setNested}><WorkspaceSubtabsContext.Provider value={setPublished}><div className="flex h-full min-h-0">
    {hasSubtabs && (productPage
      ? <ProductPageSidebar title={title || "Products"} tabs={published!.tabs} activeTab={published?.active} nested={nested} onSelect={key => {
          const params = new URLSearchParams(location.search);
          params.set("tab", key);
          params.delete("category");
          navigate({ pathname: path, search: params.toString(), hash: location.hash });
        }} />
      : <WorkspacePanel title={title} tabs={tabs} published={published} nested={nested} drawer={drawer} onCloseDrawer={() => setDrawer(false)} />)}
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {hasSubtabs && !productPage && <button type="button" onClick={() => setDrawer(true)} aria-label={`Open ${title} menu`} className="m-2 inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md border border-dark-border px-2 py-1 text-xs text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 lg:hidden"><PanelLeft size={14} />{title}</button>}
      <PanelTitleApprovalContext.Provider value={path === "/master-template-1" ? null : <PanelApproval published={published} />}><div className="min-h-0 flex-1 overflow-y-auto">{children}</div></PanelTitleApprovalContext.Provider>
    </div>
  </div></WorkspaceSubtabsContext.Provider></NestedSubtabsContext.Provider>;
}
