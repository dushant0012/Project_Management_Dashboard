export type CustomPageSheetSourceDraft = {
  key: string;
  id?: string;
  sheetUrl: string;
  tabName: string;
  availableTabs: string[];
  selectedTabs: string[];
};

export function extractGoogleSpreadsheetId(value: string): string {
  const cleaned = value.trim();
  const urlMatch = cleaned.match(/\/d\/([a-zA-Z0-9-_]{15,})/);
  if (urlMatch) return urlMatch[1];
  return /^[a-zA-Z0-9-_]{20,}$/.test(cleaned) ? cleaned : "";
}

export function expandSheetSources(sources: CustomPageSheetSourceDraft[], selectedOnly: boolean) {
  return sources.flatMap(source => {
    const discoveredTabs = source.availableTabs.length ? source.availableTabs : [source.tabName.trim()].filter(Boolean);
    const tabs = selectedOnly
      ? source.selectedTabs.length
        ? discoveredTabs.filter(tab => source.selectedTabs.includes(tab))
        : source.availableTabs.length
        ? []
        : discoveredTabs
      : discoveredTabs;
    return tabs.map(tabName => ({
      id: source.availableTabs.length > 1 ? `${source.id || source.key}-${discoveredTabs.indexOf(tabName)}` : source.id,
      sheet_url: source.sheetUrl.trim(),
      tab_name: tabName.trim(),
      label: tabName.trim(),
    }));
  });
}

export const hasVisibleSheetTab = (source: CustomPageSheetSourceDraft) => expandSheetSources([source], true).length > 0;
