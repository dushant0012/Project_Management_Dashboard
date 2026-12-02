export type CustomPageNavigationTab = { id: string; label: string };

const utilityTabs: CustomPageNavigationTab[] = [
  { id: "sync", label: "Sync" },
  { id: "connection", label: "Connection" },
];

export function buildCustomPageNavigationTabs({
  databaseLayout,
  dataLoaded,
  activeTab,
  managedTabs = [],
  cachedTabs = [],
  sourceTabs = [],
  tabOrder,
}: {
  databaseLayout: boolean;
  dataLoaded: boolean;
  activeTab: string;
  managedTabs?: CustomPageNavigationTab[];
  cachedTabs?: CustomPageNavigationTab[];
  sourceTabs?: CustomPageNavigationTab[];
  tabOrder?: string[];
}): CustomPageNavigationTab[] {
  const isDataTab = (tab: CustomPageNavigationTab) => !utilityTabs.some(utility => utility.id === tab.id);
  const overview = { id: isDataTab({ id: activeTab, label: "" }) ? activeTab : "all", label: "Overview" };
  let tabs: CustomPageNavigationTab[];
  if (databaseLayout) {
    const baseTabs = (managedTabs.length ? managedTabs : cachedTabs).filter(isDataTab);
    tabs = [...(baseTabs.length ? baseTabs : [overview]), ...sourceTabs];
  } else if (dataLoaded) {
    tabs = sourceTabs;
  } else {
    tabs = cachedTabs.length ? cachedTabs : [overview];
  }
  // Cached shells already include utility/source tabs. Rebuilding from them
  // must be idempotent, including shells saved before duplicate tabs were fixed.
  const unique = new Map<string, CustomPageNavigationTab>();
  for (const tab of [...tabs.filter(isDataTab), ...utilityTabs]) {
    if (!unique.has(tab.id)) unique.set(tab.id, { id: tab.id, label: tab.label });
  }
  const result = [...unique.values()];
  if (tabOrder && tabOrder.length > 0) {
    const orderMap = new Map(tabOrder.map((key, idx) => [key, idx]));
    const dataTabs = result.filter(isDataTab);
    const utility = result.filter(tab => !isDataTab(tab));
    dataTabs.sort((a, b) => {
      const idxA = orderMap.has(a.id) ? orderMap.get(a.id)! : 999;
      const idxB = orderMap.has(b.id) ? orderMap.get(b.id)! : 999;
      return idxA - idxB;
    });
    return [...dataTabs, ...utility];
  }
  return result;
}
