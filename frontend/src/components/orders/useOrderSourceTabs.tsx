import { lazy, Suspense } from "react";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import { canOpenDashboard, canUseDashboardFeature, isDashboardTabOn } from "../../lib/dashboardMenu";
import { orderSourceIdentity } from "./orderSourceIdentity";

const ConnectedOrderSource = lazy(() => import("./ConnectedOrderSource"));
export const ORDER_SOURCE_TABS = [
  { id: "action-queue", label: "Action Queue", dashboard: "shipstation_exceptions", path: "/shipstation-exceptions" },
  { id: "risky-orders", label: "Risky Orders", dashboard: "risky_orders", path: "/risky-orders" },
  { id: "pre-orders", label: "Pre-orders", dashboard: "preorder_dashboard", path: "/preorder-dashboard" },
  { id: "shipping-cost", label: "Shipping Cost", dashboard: "shipping_cost_control", path: "/shipping-cost-control" },
] as const;
export type OrderSourceKind = typeof ORDER_SOURCE_TABS[number]["id"];

export function useOrderSourceTabs(row: Record<string, unknown> | null, auth: any, enabled: boolean, allowOrderSelection = false) {
  const { dashboards, verified } = useDashboardMenu();
  const identity = orderSourceIdentity(row ?? {});
  const riskyFeature = (name: string) => {
    const dashboard = dashboards.find(item => item.id === "risky_orders");
    if (!canUseDashboardFeature(dashboard, `can_feature_risky_${name}`, auth?.user?.role, auth?.sections?.risky_orders, dashboards)) return false;
    const seen = new Set<string>();
    let key: string | null | undefined = `can_feature_risky_${name}`;
    while (key) {
      if (seen.has(key) || !isDashboardTabOn(dashboards, "risky_orders", key.replace(/^can_feature_risky_/, ""))) return false;
      seen.add(key); key = dashboard?.features?.find(item => item.key === key)?.parent_key;
    }
    return true;
  };
  if (!enabled || (!identity.order && !allowOrderSelection) || !verified) return [];
  return ORDER_SOURCE_TABS.filter(source => {
    const dashboard = dashboards.find(item => item.id === source.dashboard);
    return dashboard && canOpenDashboard(dashboard, auth?.user?.role, section => auth?.canView?.(section) === true)
      && (source.id !== "risky-orders" || (riskyFeature("overview") && riskyFeature("details")));
  }).map(source => {
    const editable = source.id === "action-queue" ? ["shipstation_exceptions", "warehouse", "operations"].some(section => auth?.canEdit?.(section) === true)
      : auth?.canEdit?.(source.dashboard) === true && (source.id !== "risky-orders" || riskyFeature("edit_rows"));
    return { id: `order-source-${source.id}`, label: source.label,
      content: <Suspense fallback={<p className="p-6 text-sm text-dark-text3">Loading {source.label}…</p>}><ConnectedOrderSource key={`${source.id}:${identity.store}:${identity.order}:${auth?.user?.id}:${editable}`} kind={source.id} identity={identity} canEdit={editable} allowOrderSelection={allowOrderSelection} /></Suspense> };
  });
}
