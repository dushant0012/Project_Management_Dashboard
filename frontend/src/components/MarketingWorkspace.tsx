import { useLocation } from "react-router-dom";
import { MarketingFiltersProvider } from "./marketingFilters";
import type { ReactNode } from "react";
import { Megaphone } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";

export const MARKETING_PATH = "/marketing";
const SECTIONS = [
  { path: "/ads", label: "Ads" },
  { path: "/seo", label: "SEO" },
  { path: "/klaviyo", label: "Email / Klaviyo" },
  { path: "/content", label: "Content" },
  { path: "/social-media", label: "Social Media" },
];

export const isMarketingPath = (path: string) => path === MARKETING_PATH || SECTIONS.some(section => section.path === path);

// Callers supply dashboards filtered by the existing access and enable rules.
export function marketingTabs(dashboards: DashboardMenuItem[]) {
  return SECTIONS.flatMap(section => {
    const dashboard = dashboards.find(item => item.path === section.path);
    return dashboard ? [{ ...section, dashboard }] : [];
  });
}

export default function MarketingWorkspace({ tabs, children }: { tabs: WorkspaceTab[]; children: ReactNode }) {
  const onAds = useLocation().pathname === "/ads";
  // Ads views (Campaigns, Ad sets, Ads, and the rest) live in this panel, so the section starts open.
  const panelTabs = tabs.map(tab => tab.path === "/ads" ? { ...tab, defaultExpanded: tab.defaultExpanded ?? true } : tab);
  return <MarketingFiltersProvider><OrdersPage title="Marketing" icon={Megaphone} tabs={panelTabs} className={onAds ? "ads-workspace" : ""} metaBelowHeader={onAds} toolbarClassName={onAds ? "!flex-nowrap overflow-x-auto [&>*]:shrink-0" : ""}>{children}</OrdersPage></MarketingFiltersProvider>;
}
