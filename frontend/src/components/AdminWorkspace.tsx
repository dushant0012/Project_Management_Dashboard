import type { ReactNode } from "react";
import { Shield } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";

export const ADMIN_WORKSPACE_PATH = "/admin";
const SECTIONS = [
  { path: "/settings", label: "Settings" },
  { path: "/connections", label: "Connections" },
];
export const isAdminWorkspacePath = (path: string) => path === ADMIN_WORKSPACE_PATH || SECTIONS.some(section => section.path === path);
// Callers apply the existing dashboard permissions, including Settings' admin-only access.
export function adminWorkspaceTabs(dashboards: DashboardMenuItem[]) {
  return SECTIONS.flatMap(section => {
    const dashboard = dashboards.find(item => item.path === section.path);
    return dashboard ? [{ ...section, dashboard }] : [];
  });
}
export default function AdminWorkspace({ tabs, children }: { tabs: WorkspaceTab[]; children: ReactNode }) {
  return <OrdersPage title="Admin" icon={Shield} tabs={tabs}>{children}</OrdersPage>;
}
