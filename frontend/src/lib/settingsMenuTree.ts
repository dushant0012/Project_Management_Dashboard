import type { DashboardMenuItem, DashboardTab } from "./dashboardMenu";

export interface SettingsMenuItem {
  id: string;
  label: string;
  group: string;
  icon: string;
  description: string;
  enabled: boolean;
  locked: boolean;
  admin_only: boolean;
  dashboardId?: string;
  tabKey?: string;
  tabs: DashboardTab[];
  children?: SettingsMenuItem[];
  path?: string;
  template?: boolean;
  /** Shows another row's switch a second time (Audit Template = Google health); not counted twice. */
  mirror?: boolean;
}

export interface SettingsTabDefinition {
  path: string;
  label: string;
  dashboard?: Pick<DashboardMenuItem, "id">;
  tabKey?: string;
  children?: SettingsTabDefinition[];
  tabPrefix?: string;
}

export interface SettingsWorkspaceDefinition {
  id: string;
  label: string;
  icon: string;
  group: string;
  tabs: SettingsTabDefinition[];
}

const movedTab = (key: string, root: string) => key === root || key.startsWith(`${root}_`);

/** Presentation only: controls always retain their original dashboard/tab IDs. */
export function buildSettingsMenuTree(dashboards: DashboardMenuItem[], workspaces: SettingsWorkspaceDefinition[]): SettingsMenuItem[] {
  const byId = new Map(dashboards.map(item => [item.id, item]));
  const consumed = new Set<string>();
  const moved = new Map<string, Set<string>>();
  const collectMoved = (tabs: SettingsTabDefinition[]) => {
    for (const tab of tabs) {
      if (tab.children) collectMoved(tab.children);
      if (!tab.tabKey || !tab.dashboard) continue;
      const keys = moved.get(tab.dashboard.id) || new Set<string>();
      (byId.get(tab.dashboard.id)?.tabs || []).filter(item => movedTab(item.key, tab.tabPrefix || tab.tabKey!)).forEach(item => keys.add(item.key));
      moved.set(tab.dashboard.id, keys);
    }
  };
  workspaces.forEach(section => collectMoved(section.tabs));

  const folder = (id: string, label: string, icon: string, group: string, children: SettingsMenuItem[]): SettingsMenuItem => ({
    id, label, icon, group, children, description: "", tabs: [],
    enabled: children.some(child => child.enabled), locked: false, admin_only: children.every(child => child.admin_only),
  });
  const leaf = (source: DashboardMenuItem, group: string, label = source.label, tabKey?: string, tabPrefix = tabKey): SettingsMenuItem => {
    const control = tabKey ? source.tabs?.find(tab => tab.key === tabKey) : undefined;
    const tabs = (source.tabs || []).filter(tab => tabKey ? movedTab(tab.key, tabPrefix!) : !moved.get(source.id)?.has(tab.key));
    return {
      id: tabKey ? `${source.id}:${tabKey}` : source.id, dashboardId: source.id, tabKey,
      group, label, icon: source.icon, description: source.description,
      enabled: control ? control.enabled : source.enabled,
      locked: control ? control.locked : source.locked, admin_only: source.admin_only, tabs,
    };
  };
  const makeTab = (tab: SettingsTabDefinition, group: string): SettingsMenuItem[] => {
    if (tab.children) {
      const children = tab.children.flatMap(child => makeTab(child, group));
      return children.length ? [folder(tab.path, tab.label, "PanelsTopLeft", group, children)] : [];
    }
    const source = tab.dashboard && byId.get(tab.dashboard.id);
    if (!source) return [];
    if (tab.tabKey && !source.tabs?.some(item => item.key === tab.tabKey)) return [];
    if (!tab.tabKey) consumed.add(source.id);
    return [leaf(source, group, tab.label, tab.tabKey, tab.tabPrefix)];
  };
  const sections = workspaces.flatMap(section => {
    const children = section.tabs.flatMap(tab => makeTab(tab, section.group));
    return children.length ? [folder(section.id, section.label, section.icon, section.group, children)] : [];
  });
  const standalone = dashboards.filter(item => item.navigation !== false && !item.locked && !consumed.has(item.id))
    .map(item => leaf(item, item.group));
  // Keep older standalone entries with the same name inside their workspace.
  const remaining = standalone.filter(item => {
    const section = sections.find(section => section.label.toLowerCase() === item.label.toLowerCase());
    if (!section?.children) return true;
    const toolIndex = section.children.findIndex(child => child.label === "Tool Tab");
    section.children.splice(toolIndex < 0 ? section.children.length : toolIndex, 0, item);
    return false;
  });
  return [...remaining, ...sections];
}

export function settingsMenuLeaves(items: SettingsMenuItem[]): SettingsMenuItem[] {
  return items.flatMap(item => item.children ? settingsMenuLeaves(item.children) : [item]);
}

export function filterSettingsMenu(items: SettingsMenuItem[], search: string, status: "all" | "enabled" | "disabled", parentMatches = false): SettingsMenuItem[] {
  return items.flatMap(item => {
    const matches = parentMatches || !search || [item.label, item.description, item.group, item.id, ...item.tabs.map(tab => tab.label)]
      .some(value => value.toLowerCase().replace(/[^a-z0-9]/g, "").includes(search));
    if (item.children) {
      const children = filterSettingsMenu(item.children, search, status, matches);
      return children.length ? [{ ...item, children }] : [];
    }
    return matches && (status === "all" || item.enabled === (status === "enabled")) ? [item] : [];
  });
}
