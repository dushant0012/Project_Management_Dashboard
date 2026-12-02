import type { ReactNode } from "react";
import { Warehouse } from "lucide-react";
import { isDashboardTabOn, type DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";

// Inventory Health replaced the Update log (owner, 17 Nov 2026); /inventory-update still opens for old links.
const INVENTORY_SECTIONS: { path: string; label: string; dashboardPath?: string }[] = [
  { path: "/inventory/health", label: "Inventory Health" },
  { path: "/dropship-checker", label: "Dropship check" },
  { path: "/inventory/oos", label: "OOS", dashboardPath: "/product-errors" },
  { path: "/inventory/wholesale-oos", label: "Wholesale OOS", dashboardPath: "/customer-master" },
];

export const isInventoryPath = (path: string) => INVENTORY_SECTIONS.some(section => section.path === path);

// Reuse the existing pages and their route-level access checks.
export function inventoryTabs(dashboards: DashboardMenuItem[], canViewOos = false, canViewWholesaleOos = false, canViewInventoryHealth = true) {
  return INVENTORY_SECTIONS.flatMap(section => {
    const dashboard = dashboards.find(item => item.path === (section.dashboardPath || section.path));
    if (!dashboard) return [];
    if (section.path === "/inventory/health" && !canViewInventoryHealth) return [];
    if (section.path === "/inventory/wholesale-oos") {
      if (!canViewWholesaleOos || !dashboard.tabs?.some(tab => tab.key === "wholesale_oos" && tab.enabled && tab.integration_detached === false)) return [];
      return [{ ...section, dashboard: { ...dashboard, label: section.label, component: "WholesaleOosPage" } }];
    }
    if (section.path === "/inventory/oos") {
      if (!canViewOos || !isDashboardTabOn(dashboards, "product_errors", "oos_items")) return [];
      return [{ ...section, dashboard: { ...dashboard, component: "WarehousePage" } }];
    }
    return [{ ...section, dashboard }];
  });
}

export default function InventoryPage({ tabs, children, onCreateTemplate }: { tabs: WorkspaceTab[]; children: ReactNode; onCreateTemplate?: () => void }) {
  return <OrdersPage title="Inventory" icon={Warehouse} tabs={tabs} onCreateTemplate={onCreateTemplate}>{children}</OrdersPage>;
}
