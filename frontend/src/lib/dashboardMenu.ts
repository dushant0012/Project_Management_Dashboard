import { CONNECTION_SHEETS_ENABLED, isConnectionSheetFeature, isConnectionSheetTab } from "./connectionSheets";

export interface DashboardFeature {
  key: `can_feature_${string}`;
  label: string;
  kind: "tab" | "modal" | "action";
  access: "view" | "edit";
  parent_key?: `can_feature_${string}` | null;
}

export interface DashboardMenuItem {
  id: string;
  path: string;
  label: string;
  description: string;
  group: string;
  icon: string;
  section: string | null;
  access_sections: string[];
  default_enabled: boolean;
  enabled: boolean;
  locked: boolean;
  admin_only: boolean;
  navigation: boolean;
  revision: number;
  component: string | null;
  export_name: string;
  props: Record<string, unknown>;
  redirect: string | null;
  features?: DashboardFeature[];
  /** Code-registered tabs with their global on/off state. */
  tabs?: DashboardTab[];
}

export interface DashboardTab {
  key: string;
  label: string;
  locked: boolean;
  enabled: boolean;
  revision: number;
  integration_detached?: boolean;
}

/** Parked Connection Sheets cannot be restored by saved menu preferences. */
export function isDashboardTabOn(dashboards: readonly DashboardMenuItem[], dashboardId: string, tabKey: string): boolean {
  if (!CONNECTION_SHEETS_ENABLED && isConnectionSheetTab(dashboardId, tabKey)) return false;
  const tab = dashboards.find(item => item.id === dashboardId)?.tabs?.find(entry => entry.key === tabKey);
  return tab ? tab.enabled : true;
}

export interface DashboardCapability {
  section: string;
  label: string;
  description: string;
  group: string;
  icon: string;
  owner_sections?: string[];
}

export interface DashboardMenuSnapshot {
  dashboards: DashboardMenuItem[];
  capabilities: DashboardCapability[];
  revision: number;
}

export function canOpenDashboard(
  item: DashboardMenuItem,
  role: string | undefined,
  canView: (section: string) => boolean,
): boolean {
  if (!role || !item.enabled) return false;
  if (item.admin_only) return role === "admin";
  return role === "admin" || item.access_sections.length === 0 || item.access_sections.some(canView);
}

export function installedDashboards(items: DashboardMenuItem[], modules: ReadonlySet<string>): DashboardMenuItem[] {
  const installed = items.filter(item => !item.component || modules.has(item.component));
  const resolved = new Set(installed.filter(item => !item.redirect).map(item => item.path));
  let pending = installed.filter(item => item.redirect);
  while (pending.length) {
    const ready = new Set(pending.filter(item => resolved.has(item.redirect!.split("?")[0])).map(item => item.path));
    if (!ready.size) break;
    ready.forEach(path => resolved.add(path));
    pending = pending.filter(item => !ready.has(item.path));
  }
  return installed.filter(item => resolved.has(item.path));
}

/** Parents may be shared by enabled dashboards in the same permission section. */
export function canUseDashboardFeature(
  item: DashboardMenuItem | undefined,
  featureKey: string,
  role: string | undefined,
  access: Record<string, boolean | undefined> | null | undefined,
  dashboards: readonly DashboardMenuItem[] = item ? [item] : [],
  options: { requireDashboardEnabled?: boolean } = {},
): boolean {
  if (!item || !role) return false;
  const dashboard = dashboards.find(candidate => candidate.id === item.id);
  if (!dashboard || (options.requireDashboardEnabled !== false && !dashboard.enabled) || !dashboard.section || (dashboard.admin_only && role !== "admin")) return false;
  if (!dashboard.features?.some(feature => feature.key === featureKey)) return false;
  if (role !== "admin" && access?.can_view !== true) return false;
  const features = new Map(dashboards
    .filter(candidate => candidate.section === dashboard.section && (candidate.enabled || options.requireDashboardEnabled === false) && (!candidate.admin_only || role === "admin"))
    .flatMap(candidate => (candidate.features || []).map(feature => [feature.key as string, feature] as const)));
  const visited = new Set<string>();
  let key: string | null | undefined = featureKey;
  while (key) {
    if (!CONNECTION_SHEETS_ENABLED && isConnectionSheetFeature(key)) return false;
    const feature = features.get(key);
    if (!feature || visited.has(key)) return false;
    visited.add(key);
    if (role !== "admin" && (access?.[key] !== true || (feature.access === "edit" && access.can_edit !== true))) return false;
    key = feature.parent_key;
  }
  return visited.size > 0;
}

export const DASHBOARD_MENU_CHANGED = "tdo.dashboard-menu.changed";
