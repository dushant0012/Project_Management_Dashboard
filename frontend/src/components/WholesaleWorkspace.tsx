import type { ReactNode } from "react";
import { Users } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";

export const WHOLESALE_PATH = "/wholesale";
export const isWholesalePath = (path: string) => path === WHOLESALE_PATH || path === "/customer-master";

// Callers apply the existing W List dashboard access rules before grouping it.
export function wholesaleTabs(dashboards: DashboardMenuItem[]) {
  const dashboard = dashboards.find(item => item.path === "/customer-master");
  return dashboard ? [{ path: dashboard.path, label: "Wholesale", dashboard, defaultExpanded: true }] : [];
}

export default function WholesaleWorkspace({ tabs, children }: { tabs: WorkspaceTab[]; children: ReactNode }) {
  return <OrdersPage title="Wholesale" icon={Users} tabs={tabs}>{children}</OrdersPage>;
}
