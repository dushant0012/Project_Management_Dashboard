import { orderTabs } from "../OrdersPage";
import { inventoryTabs } from "../InventoryPage";
import { customersSupportTabs } from "../CustomersSupportWorkspace";
import { wholesaleTabs } from "../WholesaleWorkspace";
import { teamAutomationTabs } from "../TeamAutomationWorkspace";
import { marketingTabs } from "../MarketingWorkspace";
import { adminWorkspaceTabs } from "../AdminWorkspace";
import { listingTabs, listingExternalTools, referenceDataTabs, LISTING_WORKSPACE_PATH, REFERENCE_DATA_PATH } from "../ListingWorkspace";
import type { DashboardMenuItem } from "../../lib/dashboardMenu";
import { buildSettingsMenuTree, type SettingsTabDefinition } from "../../lib/settingsMenuTree";
import { customPagePath, customPageSection, type CustomPageNavigationItem } from "../../lib/customPageSections";

/* The sidebar (Layout.tsx) puts the three generic templates in their own group, shows Audit as "Audit Template",
   and always lists two admin-only pages that have no menu switch. Settings › Menu lists them the same way. */
const GENERIC_TEMPLATE_PATHS = new Set(["/audit-template", "/master-template-1", "/task-template"]);
const ADMIN_ONLY_PAGES = [
  { id: "admin-only:bot_management", group: "Bot Management", label: "Bot Management", icon: "Bot", description: "Manage the TDO bots" },
  { id: "admin-only:ai_usages", group: "AI Usages", label: "AI Usages", icon: "BarChart3", description: "AI usage and cost tracking" },
];

export function settingsWorkspaceMenu(dashboards: DashboardMenuItem[], templates: readonly CustomPageNavigationItem[] = []) {
  // Settings must include disabled entries, so their existing controls can restore them.
  const catalog = dashboards.map(item => ({ ...item, tabs: item.tabs?.map(tab => ({ ...tab, enabled: true, integration_detached: false })) }));
  const listing = listingTabs(catalog).map(tab => tab.path === REFERENCE_DATA_PATH
    ? { ...tab, children: referenceDataTabs(catalog) }
    : tab.path === `${LISTING_WORKSPACE_PATH}/tools`
      ? { ...tab, children: listingExternalTools(catalog).map(dashboard => ({ path: dashboard.path, label: dashboard.label, dashboard })) }
      : tab);
  const toolPath = `${LISTING_WORKSPACE_PATH}/tools`;
  const listingOrdered = [...listing.filter(tab => tab.path !== toolPath), ...listing.filter(tab => tab.path === toolPath)];
  const inventory: SettingsTabDefinition[] = inventoryTabs(catalog, true, true).map(tab => ({ ...tab,
    tabKey: tab.path === "/inventory/oos" ? "oos_items" : tab.path === "/inventory/wholesale-oos" ? "wholesale_oos" : undefined,
    tabPrefix: tab.path === "/inventory/oos" ? "oos" : undefined,
  }));
  // OOS subviews use oos_* keys, while the workspace entry uses oos_items.
  const orders: SettingsTabDefinition[] = orderTabs(catalog, true).map(tab => ({ ...tab,
    tabKey: tab.path === "/orders/chargeback-risk" ? "chargeback_risk" : undefined,
  }));
  const marketing = marketingTabs(catalog);
  const definitions = [
    { id: "workspace:orders", label: "Orders", icon: "Package", group: "Operations", tabs: orders },
    { id: "workspace:inventory", label: "Inventory", icon: "Warehouse", group: "Merchandising", tabs: inventory },
    { id: "workspace:listing", label: "Listing", icon: "ListChecks", group: "Merchandising", tabs: listingOrdered },
    { id: "workspace:customers", label: "Customers and Support", icon: "Headphones", group: "Operations", tabs: customersSupportTabs(catalog) },
    { id: "workspace:wholesale", label: "Wholesale", icon: "Users", group: "Operations", tabs: wholesaleTabs(catalog) },
    { id: "workspace:team", label: "Team and Automation", icon: "Bot", group: "Operations", tabs: teamAutomationTabs(catalog) },
    { id: "workspace:marketing", label: "Marketing", icon: "Megaphone", group: marketing[0]?.dashboard.group || "Core", tabs: marketing },
    { id: "workspace:admin", label: "Admin", icon: "Shield", group: "Admin control panel", tabs: adminWorkspaceTabs(catalog) },
  ];
  const menu = buildSettingsMenuTree(dashboards, definitions);
  const destinations = { orders: "workspace:orders", inventory: "workspace:inventory", listing: "workspace:listing", "team-automation": "workspace:team" };
  for (const template of templates) {
    const owner = customPageSection(template);
    if (!owner) continue;
    const id = destinations[owner];
    let section = menu.find(item => item.id === id);
    if (!section) {
      const definition = definitions.find(item => item.id === id)!;
      section = { ...definition, description: "", enabled: true, locked: false, admin_only: false, tabs: [], children: [] };
      menu.push(section);
    }
    const children = section.children!;
    const toolIndex = children.findIndex(item => item.label === "Tool Tab");
    children.splice(toolIndex < 0 ? children.length : toolIndex, 0, {
      id: `template:${template.id}`, label: template.title, icon: template.icon || "TableProperties", group: section.group,
      path: customPagePath(template), template: true, description: "Custom template", tabs: [], enabled: true, locked: false, admin_only: false,
    });
    section.enabled = true;
  }
  const pathById = new Map(dashboards.map(item => [item.id, item.path]));
  for (const item of menu) if (!item.children && GENERIC_TEMPLATE_PATHS.has(pathById.get(item.dashboardId || "") || "")) item.group = "Generic Template";
  const audit = dashboards.find(item => item.id === "audit");
  if (audit) menu.push({
    id: "generic:audit", dashboardId: audit.id, label: "Audit Template", group: "Generic Template", icon: audit.icon,
    description: "Same switch as Listing › Google health", enabled: audit.enabled, locked: audit.locked, admin_only: audit.admin_only, tabs: [], mirror: true,
  });
  for (const page of ADMIN_ONLY_PAGES) menu.push({ ...page, enabled: true, locked: true, admin_only: true, tabs: [] });
  return menu;
}
