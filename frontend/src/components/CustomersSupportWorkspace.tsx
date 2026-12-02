import type { ReactNode } from "react";
import { Headphones } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";

export const CUSTOMERS_SUPPORT_PATH = "/customers-support";
export const NEW_CUSTOMER_LEADS_PATH = `${CUSTOMERS_SUPPORT_PATH}/new-customer-leads`;
// Customer Service Health replaced the Customer Service tab (owner, 17 Nov 2026). The old page stays
// installed because Orders › Chargeback Risk reads its tab settings.
const SECTIONS = [
  { path: "/customers-support/health", label: "Customer Service", dashboardPath: "/customers-support/health" },
];

export const isCustomersSupportPath = (path: string) => path === CUSTOMERS_SUPPORT_PATH || SECTIONS.some(section => section.path === path);

/** Callers filter dashboard access first. */
export function customersSupportTabs(dashboards: DashboardMenuItem[]) {
  return SECTIONS.flatMap(section => {
    const dashboard = dashboards.find(item => item.path === section.dashboardPath);
    if (!dashboard) return [];
    return [{ ...section, dashboard }];
  });
}

export default function CustomersSupportWorkspace({ tabs, children }: { tabs: WorkspaceTab[]; children: ReactNode }) {
  return <OrdersPage title="Customers and Support" icon={Headphones} tabs={tabs}>{children}</OrdersPage>;
}
