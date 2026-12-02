import { MasterLookScope } from "./components/MasterLookScope";
import AIUsagesPage from "./pages/AIUsagesPage";
import BotManagementPage from "./pages/BotManagementPage";
import { adminWorkspaceTabs, ADMIN_WORKSPACE_PATH } from "./components/AdminWorkspace";
import { teamAutomationTabs, TEAM_AUTOMATION_PATH } from "./components/TeamAutomationWorkspace";
import { marketingTabs, MARKETING_PATH } from "./components/MarketingWorkspace";
import { customersSupportTabs, CUSTOMERS_SUPPORT_PATH, NEW_CUSTOMER_LEADS_PATH } from "./components/CustomersSupportWorkspace";
import { wholesaleTabs, WHOLESALE_PATH } from "./components/WholesaleWorkspace";
import { WorkspaceLandingRedirect } from "./components/custom-pages/CustomPageNavigation";
import { ListingExternalTool, ListingToolTab, listingExternalTools, listingTabs, referenceDataTabs, REFERENCE_DATA_PATH, LISTING_WORKSPACE_PATH } from "./components/ListingWorkspace";
import { inventoryTabs } from "./components/InventoryPage";
import { orderTabs } from "./components/OrdersPage";
import { lazy, useEffect, useState, type ReactNode } from "react";
import { Routes, Route, Navigate, matchPath, useLocation } from "react-router-dom";
import { Lock, RefreshCw, WifiOff } from "lucide-react";
import { useAuth } from "./hooks/useAuth";
import Layout from "./components/Layout";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PageLoadingBoundary, PageSuspenseBoundary } from "./components/ui/PageLoadingBoundary";
import LoginPage from "./pages/LoginPage";
import { DashboardMenuProvider, useDashboardMenu } from "./context/DashboardMenuContext";
import { canOpenDashboard, canUseDashboardFeature } from "./lib/dashboardMenu";
import { dashboardPage } from "./lib/dashboardPages";
import { CustomPageRenderer } from "./pages/CustomPageRenderer";
import { CustomPageDispatch } from "./components/custom-pages/order-management/CustomPageDispatch";
const V2Page = lazy(() => import("./v2/V2Page"));

export default function App() {
  const auth = useAuth();
  const sessionKey = auth.identityVerified && auth.user ? String(auth.user.id) : null;
  return (
    <DashboardMenuProvider sessionKey={sessionKey}>
      <WorkspaceBoundary auth={auth}><AppRoutes auth={auth} /></WorkspaceBoundary>
    </DashboardMenuProvider>
  );
}

const WORKSPACE_STALL_MS = 25_000;

function useLoadingStall(loading: boolean, attempt: number) {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!loading) {
      setStalled(false);
      return;
    }
    setStalled(false);
    const timer = window.setTimeout(() => setStalled(true), WORKSPACE_STALL_MS);
    return () => window.clearTimeout(timer);
  }, [loading, attempt]);
  return stalled;
}

function WorkspaceBoundary({ auth, children }: { auth: ReturnType<typeof useAuth>; children: ReactNode }) {
  const menu = useDashboardMenu();
  const [attempt, setAttempt] = useState(0);
  const identityError = Boolean(auth.user && !auth.identityVerified && auth.identityUnreachable);
  const waitingForSections = Boolean(auth.user && auth.user.role !== "admin" && auth.sections === null);
  const loading = auth.loading || (!identityError && (waitingForSections || Boolean(auth.user && menu.loading)));
  const stalled = useLoadingStall(loading, attempt);
  const menuFailed = Boolean(!loading && auth.user && menu.error && menu.dashboards.length === 0);
  // A hung session check used to leave the shell on an empty placeholder. That
  // placeholder is the page background, so production looked blank until the
  // request gave up minutes later.
  if (identityError || stalled || menuFailed) {
    const message = identityError
      ? "Your access could not be confirmed. Check the connection and try again."
      : menu.error || "The workspace took too long to open. Check the connection and try again.";
    const retry = () => {
      setAttempt(value => value + 1);
      auth.retryIdentity();
      void menu.refresh();
    };
    return <div className="h-screen"><ConnectionError message={message} retry={retry} /></div>;
  }
  return <div className="h-screen"><PageLoadingBoundary name="workspace" loading={loading}>{children}</PageLoadingBoundary></div>;
}

function AppRoutes({ auth }: { auth: ReturnType<typeof useAuth> }) {
  const location = useLocation();
  const menu = useDashboardMenu();

  if (auth.loading) return null;

  if (auth.user && !auth.identityVerified && auth.identityUnreachable) {
    return <ConnectionError message="Your access could not be confirmed. Check the connection and try again." retry={auth.retryIdentity} />;
  }

  if (auth.user && auth.user.role !== "admin" && auth.sections === null) return null;

  if (!auth.user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage auth={auth} />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  if (menu.loading) return null;
  if (menu.error && menu.dashboards.length === 0) {
    return <ConnectionError message={menu.error} retry={() => void menu.refresh()} />;
  }

  const home = auth.defaultPath(menu.dashboards);
  const pages = menu.dashboards.filter(item => item.path.startsWith("/") && canOpenDashboard(item, auth.user?.role, auth.canView));
  const ordersSectionTabs = orderTabs(pages, auth.canView("chargeback_risk"));
  const chargebackTab = ordersSectionTabs.find(item => item.path === "/orders/chargeback-risk");
  const ChargebackOrdersPage = chargebackTab ? dashboardPage(chargebackTab.dashboard) : null;
  const adminSectionTabs = adminWorkspaceTabs(pages);
  const teamAutomationSectionTabs = teamAutomationTabs(pages);
  const marketingSectionTabs = marketingTabs(pages);
  const customersSupportSectionTabs = customersSupportTabs(pages);
  const wholesaleSectionTabs = wholesaleTabs(pages);
  const listingDashboards = menu.dashboards.filter(item => canOpenDashboard(item, auth.user?.role, auth.canView));
  const listingSectionTabs = listingTabs(listingDashboards);
  const externalListingTools = listingExternalTools(listingDashboards);
  const activeListingTool = externalListingTools.find(item => `${LISTING_WORKSPACE_PATH}/tools/${encodeURIComponent(item.id)}` === location.pathname)
    || listingSectionTabs.find(item => item.external && item.path === location.pathname)?.dashboard;
  const canViewInventoryHealth = canUseDashboardFeature(pages.find(item => item.id === "inventory_health"), "can_feature_inventory_health", auth.user?.role, auth.sections?.products, menu.dashboards);
  const inventorySectionTabs = inventoryTabs(pages, auth.canSubViewProductErrorsOos("product_errors"), menu.verified && auth.canSubViewWListWholesaleOos("w_list"), canViewInventoryHealth);
  const oosTab = inventorySectionTabs.find(item => item.path === "/inventory/oos");
  const OosPage = oosTab ? dashboardPage(oosTab.dashboard) : null;
  const wholesaleOosTab = inventorySectionTabs.find(item => item.path === "/inventory/wholesale-oos");
  const WholesaleOosPage = wholesaleOosTab ? dashboardPage(wholesaleOosTab.dashboard) : null;
  const auditDashboard = pages.find(item => item.id === "audit");
  const AuditTemplatePage = auditDashboard ? dashboardPage(auditDashboard) : null;
  const currentPage = pages.find(item => matchPath(item.path, location.pathname))
    || (location.pathname === "/inventory/wholesale-oos" ? wholesaleOosTab?.dashboard : location.pathname === "/inventory/oos" ? oosTab?.dashboard : location.pathname === "/orders/chargeback-risk" ? chargebackTab?.dashboard : activeListingTool);
  const pageName = currentPage?.label || "dashboard";
  // AI Usages subroutes share one workspace, including its pinned sidebar state.
  const boundaryPath = location.pathname === "/ai-usages" || location.pathname.startsWith("/ai-usages/")
    ? "/ai-usages" : location.pathname;

  return (
    <Layout auth={auth}>
      {/* Master Template design reaches every Master-linked page from here. */}
      <MasterLookScope />
      {/* Route keys give each lazy page its own loading and error state. */}
      <ErrorBoundary key={`boundary:${boundaryPath}`} name={pageName}>
        <PageSuspenseBoundary key={`suspense:${boundaryPath}`} name={pageName} skeletonKey={currentPage?.id} tab={new URLSearchParams(location.search).get("tab") || undefined}>
          <Routes>
            <Route path="/audit-template" element={AuditTemplatePage ? <AuditTemplatePage {...auditDashboard?.props} auth={auth} title="Audit Template" auditKey="merchant_center_template" /> : <Navigate to="/no-access" replace />} />
            <Route path="/ai-usages/*" element={auth.user?.role === "admin" ? <AIUsagesPage /> : <Navigate to="/no-access" replace />} />
            <Route path="/bot-management" element={auth.user?.role === "admin" ? <BotManagementPage /> : <Navigate to="/no-access" replace />} />
            <Route path="/" element={<Navigate to={home} replace />} />
            <Route path="/login" element={<Navigate to={home} replace />} />
            <Route path={LISTING_WORKSPACE_PATH} element={<WorkspaceLandingRedirect section="listing" defaultPath={listingSectionTabs[0]?.path} />} />
            <Route path={REFERENCE_DATA_PATH} element={<Navigate to={referenceDataTabs(listingDashboards)[0]?.path || "/no-access"} replace />} />
            <Route path={`${LISTING_WORKSPACE_PATH}/tools`} element={externalListingTools.length ? <ListingToolTab tools={externalListingTools} /> : <Navigate to="/no-access" replace />} />
            <Route path={`${LISTING_WORKSPACE_PATH}/tools/:toolId`} element={activeListingTool ? <ListingExternalTool dashboard={activeListingTool} /> : <Navigate to="/no-access" replace />} />
            <Route path={ADMIN_WORKSPACE_PATH} element={<Navigate to={adminSectionTabs[0]?.path || "/no-access"} replace />} />
            <Route path={TEAM_AUTOMATION_PATH} element={<WorkspaceLandingRedirect section="team-automation" defaultPath={teamAutomationSectionTabs[0]?.path} />} />
            <Route path={MARKETING_PATH} element={<Navigate to={marketingSectionTabs[0]?.path || "/no-access"} replace />} />
            <Route path={CUSTOMERS_SUPPORT_PATH} element={<Navigate to={customersSupportSectionTabs[0]?.path || "/no-access"} replace />} />
            <Route path={WHOLESALE_PATH} element={<Navigate to={wholesaleSectionTabs[0]?.path || "/no-access"} replace />} />
            <Route path={NEW_CUSTOMER_LEADS_PATH} element={<Navigate to="/customer-master?tab=new_customer_leads" replace />} />
            <Route path="/inventory" element={<WorkspaceLandingRedirect section="inventory" defaultPath={inventorySectionTabs[0]?.path} />} />
            <Route path="/inventory/oos" element={OosPage ? <OosPage auth={auth} embedded initialTab="oos_details" /> : <Navigate to="/no-access" replace />} />
            <Route path="/inventory/wholesale-oos" element={WholesaleOosPage ? <WholesaleOosPage canEdit={auth.canEdit("w_list")} /> : <Navigate to="/no-access" replace />} />
            <Route path="/orders" element={<WorkspaceLandingRedirect section="orders" defaultPath={ordersSectionTabs[0]?.path} />} />
            <Route path="/orders/chargeback-risk" element={ChargebackOrdersPage ? <ChargebackOrdersPage auth={auth} /> : <Navigate to="/no-access" replace />} />
            <Route path="/custom-page/:id" element={<CustomPageDispatch><CustomPageRenderer auth={auth} /></CustomPageDispatch>} />
            <Route path="/v2/:slug" element={<V2Page />} />
            {pages.map(item => {
              if (item.redirect) return <Route key={item.id} path={item.path} element={<Navigate to={item.redirect} replace />} />;
              const Page = dashboardPage(item);
              if (!Page) return null;
              return <Route key={item.id} path={item.path} element={<Page {...item.props} auth={auth} canEdit={item.section ? auth.canEdit(item.section) : false} />} />;
            })}
            <Route path="/no-access" element={home !== "/no-access" ? <Navigate to={home} replace /> : (
              <div className="flex h-full items-center justify-center p-6 text-center">
                <div>
                  <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text3"><Lock size={20} /></div>
                  <h2 className="mb-1 text-lg font-semibold text-dark-text">No available dashboards</h2>
                  <p className="text-sm text-dark-text3">Ask your administrator to enable a dashboard and grant you access.</p>
                </div>
              </div>
            )} />
            <Route path="*" element={<Navigate to={home} replace />} />
          </Routes>
        </PageSuspenseBoundary>
      </ErrorBoundary>
    </Layout>
  );
}

function ConnectionError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="flex h-screen items-center justify-center bg-dark-bg p-6">
      <div className="max-w-sm text-center">
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text3"><WifiOff size={20} /></div>
        <h2 className="mb-1 text-lg font-semibold text-dark-text">Could not open your workspace</h2>
        <p className="mb-4 text-sm text-dark-text3">{message}</p>
        <button
          type="button"
          onClick={retry}
          className="inline-flex items-center justify-center gap-2 rounded-md bg-dark-accent px-4 py-2 text-xs font-semibold text-dark-bg transition-opacity hover:opacity-90"
        >
          <RefreshCw size={14} />
          <span>Retry connection</span>
        </button>
      </div>
    </div>
  );
}
