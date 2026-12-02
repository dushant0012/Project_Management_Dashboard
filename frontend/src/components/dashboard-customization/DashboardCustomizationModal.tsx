import { createPortal } from "react-dom";
import { useDialogAppearance } from "../ui/DialogAppearance";
import { useEffect, useMemo, useState } from "react";
import { ArrowUpDown, BarChart3, ChevronDown, ChevronUp, Database, GripVertical, Hash, Layers, PanelsTopLeft, Pin, PinOff, Plus, RotateCcw, Save, Search, Settings2, SlidersHorizontal, TableProperties, Trash2, UserRound, X } from "lucide-react";
import type { DashboardCustomization, DashboardCustomizationDefinition } from "../../features/dashboardCustomization";
import type { ChartSpec } from "../custom-pages/KlaviyoTemplateCharts";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { CustomDropdown } from "../ui/CustomDropdown";

type Props = {
  open: boolean;
  config: DashboardCustomization;
  definition: DashboardCustomizationDefinition;
  saving: boolean;
  availableTabs?: Array<{ key: string; label: string; sheetTitle?: string }>;
  availableColumns?: string[];
  availableColumnsByTab?: Record<string, string[]>;
  initialVisibleColumns?: string[];
  defaultFilterColumns?: string[];
  reachOutUsers?: Array<{ id: number; name: string; email: string }>;
  reachOutUserIds?: number[];
  templateId?: string;
  templateOptions?: Array<{ id: string; label: string; description: string }>;
  dataSourceLabel?: string;
  chartsAvailable?: boolean;
  chartSpecs?: ChartSpec[];
  suggestedChartSpecs?: ChartSpec[];
  chartColumns?: string[];
  chartValueColumns?: string[];
  kpiCardsAvailable?: boolean;
  kpiCardsConfig?: { enabled: boolean; columns: string[] };
  numericColumns?: string[];
  onChangeDataSource?: () => void;
  onClose: () => void;
  onSave: (config: DashboardCustomization, reachOutUserIds?: number[], templateId?: string, charts?: ChartSpec[], kpiCards?: { enabled: boolean; columns: string[] }) => Promise<unknown>;
  onReset: () => Promise<unknown>;
  onDeletePage?: () => void;
  assignedColumnsByTab?: Record<string, string[]>;
  allowColumnReuseAcrossTabs?: boolean;
  onAddPageTab?: (label: string, columns: string[], currentAssignments: Record<string, string[]>) => Promise<string>;
  allowHiddenTabAdd?: boolean;
  onDeletePageTab?: (tabKey: string) => Promise<void>;
  protectedPageTabKeys?: string[];
  onDeleteColumns?: (columns: string[]) => Promise<void>;
  toolLabels?: Partial<Record<keyof DashboardCustomization["tools"], string>>;
};

const isFixedTab = (key: string) => key === "sync" || key === "connection";

export function DashboardCustomizationModal({
  open,
  config,
  availableTabs,
  availableColumns: fallbackAvailableColumns,
  availableColumnsByTab,
  initialVisibleColumns,
  defaultFilterColumns,
  reachOutUsers,
  reachOutUserIds,
  templateId,
  templateOptions,
  dataSourceLabel,
  chartsAvailable = false,
  chartSpecs,
  suggestedChartSpecs,
  chartColumns = [],
  chartValueColumns = [],
  kpiCardsAvailable = false,
  kpiCardsConfig,
  numericColumns = [],
  onChangeDataSource,
  saving,
  onClose,
  onSave,
  onReset,
  onDeletePage,
  assignedColumnsByTab,
  allowColumnReuseAcrossTabs = false,
  onAddPageTab,
  allowHiddenTabAdd = false,
  onDeletePageTab,
  protectedPageTabKeys = [],
  onDeleteColumns,
  toolLabels,
}: Props) {
  const appearance = useDialogAppearance();
  const [draft, setDraft] = useState(config);
  const [error, setError] = useState("");
  const [selectedTabKey, setSelectedTabKey] = useState("");
  const [selectedReachOutUserIds, setSelectedReachOutUserIds] = useState<number[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [chartsEnabled, setChartsEnabled] = useState(false);
  const [chartDrafts, setChartDrafts] = useState<ChartSpec[]>([]);
  const [kpiCardsEnabled, setKpiCardsEnabled] = useState(false);
  const [selectedKpiColumns, setSelectedKpiColumns] = useState<string[]>([]);
  const [reachOutUserSearch, setReachOutUserSearch] = useState("");
  const [newTabOpen, setNewTabOpen] = useState(false);
  const [newTabName, setNewTabName] = useState("");
  const [newTabColumns, setNewTabColumns] = useState<string[]>([]);
  const [creatingTab, setCreatingTab] = useState(false);
  const [columnsToDelete, setColumnsToDelete] = useState<string[]>([]);
  const [deleteColumnsOpen, setDeleteColumnsOpen] = useState(false);
  const [deletingColumns, setDeletingColumns] = useState(false);
  const [draggedColumn, setDraggedColumn] = useState("");
  const [draggedTabKey, setDraggedTabKey] = useState("");
  const [dragOverTabKey, setDragOverTabKey] = useState("");
  const [tabToDelete, setTabToDelete] = useState<{ key: string; label: string } | null>(null);
  const [deletingTab, setDeletingTab] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(structuredClone(config));
    setError("");
    setSelectedReachOutUserIds(reachOutUserIds || []);
    setSelectedTemplateId(templateId || "");
    setChartsEnabled(Boolean(chartSpecs?.length));
    setChartDrafts(chartSpecs?.length ? structuredClone(chartSpecs) : structuredClone(suggestedChartSpecs || []));
    setKpiCardsEnabled(Boolean(kpiCardsConfig?.enabled));
    setSelectedKpiColumns(Array.isArray(kpiCardsConfig?.columns) ? kpiCardsConfig.columns : []);
    setReachOutUserSearch("");
    setNewTabOpen(false); setNewTabName(""); setNewTabColumns([]); setColumnsToDelete([]); setDeleteColumnsOpen(false); setTabToDelete(null); setDraggedTabKey(""); setDragOverTabKey("");
    setSelectedTabKey(current => availableTabs?.some(tab => tab.key === current) ? current : availableTabs?.[0]?.key || "");
  }, [open, config, availableTabs, reachOutUserIds, templateId, chartSpecs, suggestedChartSpecs, kpiCardsConfig]);

  useEffect(() => {
    setColumnsToDelete([]);
    setDeleteColumnsOpen(false);
  }, [selectedTabKey]);


  const orderedTabs = useMemo(() => {
    if (!availableTabs?.length) return [];
    const dataTabs = availableTabs.filter(tab => !isFixedTab(tab.key));
    const fixedTabs = availableTabs.filter(tab => isFixedTab(tab.key));
    const tabOrder = draft.tab_order || [];
    if (!tabOrder.length) return [...dataTabs, ...fixedTabs];
    const dataMap = new Map(dataTabs.map(tab => [tab.key, tab]));
    const result: Array<{ key: string; label: string; sheetTitle?: string }> = [];
    for (const key of tabOrder) {
      const tab = dataMap.get(key);
      if (tab) {
        result.push(tab);
        dataMap.delete(key);
      }
    }
    for (const tab of dataTabs) {
      if (dataMap.has(tab.key)) {
        result.push(tab);
      }
    }
    return [...result, ...fixedTabs];
  }, [availableTabs, draft.tab_order]);
  const reorderableTabs = useMemo(() => orderedTabs.filter(tab => !isFixedTab(tab.key)), [orderedTabs]);

  if (!open) return null;

  const toolChoices = [
    ["search", "Search bar", Search],
    ["filter", "Filter toolbar", SlidersHorizontal],
    ["columns", "Column manager", Layers],
    ["sorting", "Column sorting", ArrowUpDown],
    ["table", "Data table", TableProperties],
    ["pagination", "Auto pagination", TableProperties],
    ["show_sync", "Sync sheet", RotateCcw],
    ["show_export", "Export data", TableProperties],
  ] as const;

  const configurableTabs = (availableTabs || []).filter(tab => !isFixedTab(tab.key));
  const secondaryTabTools = { ...draft.tools, columns: false, sorting: false, show_sync: false, show_export: false };
  const defaultToolsForTab = (tabKey: string) => configurableTabs[0]?.key === tabKey ? draft.tools : secondaryTabTools;
  const availableColumnsForTab = (tabKey: string) => availableColumnsByTab?.[tabKey] || fallbackAvailableColumns || [];
  const defaultFiltersForTab = (tabKey: string) => {
    const available = new Set(availableColumnsForTab(tabKey));
    return (defaultFilterColumns || []).filter(column => available.has(column));
  };
  const defaultVisibleForTab = (tabKey: string) => {
    const available = availableColumnsForTab(tabKey);
    const assigned = (assignedColumnsByTab?.[tabKey] || []).filter(column => available.includes(column));
    if (assigned.length) return assigned;
    const initial = (initialVisibleColumns || []).filter(column => available.includes(column));
    return initial.length ? initial : available;
  };
  const visibleTabCount = (availableTabs || []).filter(tab => tab.key === "sync" || tab.key === "connection" || !draft.hidden_tabs.includes(tab.key)).length;
  const nextHiddenTab = configurableTabs.find(tab => draft.hidden_tabs.includes(tab.key));
  const selectedTab = orderedTabs.find(tab => tab.key === selectedTabKey) || orderedTabs[0];
  const availableColumns = selectedTab ? availableColumnsForTab(selectedTab.key) : fallbackAvailableColumns || [];
  const selectedTabIsConfigurable = Boolean(selectedTab && selectedTab.key !== "connection" && selectedTab.key !== "sync");
  const selectedPageTools = selectedTab ? (draft.tools_by_tab[selectedTab.key] || defaultToolsForTab(selectedTab.key)) : draft.tools;
  const selectedFilterColumns = selectedTab
    ? (Object.prototype.hasOwnProperty.call(draft.filter_columns_by_tab || {}, selectedTab.key)
      ? draft.filter_columns_by_tab?.[selectedTab.key] || []
      : defaultFiltersForTab(selectedTab.key))
    : defaultFilterColumns || [];
  const selectedVisibleColumns = selectedTab
    ? (Object.prototype.hasOwnProperty.call(draft.visible_columns_by_tab || {}, selectedTab.key)
      ? draft.visible_columns_by_tab?.[selectedTab.key] || []
      : defaultVisibleForTab(selectedTab.key))
    : availableColumns;
  const selectedPinnedColumns = selectedTab
    ? (draft.pinned_columns_by_tab?.[selectedTab.key] || []).filter(column => selectedVisibleColumns.includes(column)).slice(0, 2)
    : [];
  const orderedVisibleChoices = [
    ...selectedVisibleColumns.filter(column => availableColumns.includes(column)),
    ...availableColumns.filter(column => !selectedVisibleColumns.includes(column)),
  ];
  const currentTabAssignments = configurableTabs.reduce<Record<string, string[]>>((result, tab) => {
    if (assignedColumnsByTab?.[tab.key]) result[tab.key] = assignedColumnsByTab[tab.key];
    else result[tab.key] = Object.prototype.hasOwnProperty.call(draft.visible_columns_by_tab || {}, tab.key)
      ? draft.visible_columns_by_tab?.[tab.key] || []
      : defaultVisibleForTab(tab.key);
    return result;
  }, {});
  const assignedColumnNames = new Set(Object.values(currentTabAssignments).flat());
  const availableNewTabColumns = (fallbackAvailableColumns || []).filter(column => allowColumnReuseAcrossTabs || !assignedColumnNames.has(column));

  const setPageTool = (key: keyof typeof draft.tools, value: boolean) => {
    if (!selectedTab) return;
    setDraft(current => ({
      ...current,
      tools_by_tab: { ...current.tools_by_tab, [selectedTab.key]: { ...selectedPageTools, [key]: value }, },
    }));
  };
  const setTabVisible = (tabKey: string, visible: boolean) => {
    setDraft(current => ({
      ...current,
      hidden_tabs: visible ? current.hidden_tabs.filter(key => key !== tabKey) : [...current.hidden_tabs, tabKey],
    }));
  };
  const setFilterColumns = (columns: string[]) => {
    if (!selectedTab) return;
    setDraft(current => ({
      ...current,
      filter_columns_by_tab: { ...(current.filter_columns_by_tab || {}), [selectedTab.key]: columns },
    }));
  };
  const setVisibleColumns = (columns: string[]) => {
    if (!selectedTab) return;
    setDraft(current => ({
      ...current,
      visible_columns_by_tab: { ...(current.visible_columns_by_tab || {}), [selectedTab.key]: columns },
      pinned_columns_by_tab: { ...(current.pinned_columns_by_tab || {}), [selectedTab.key]: (current.pinned_columns_by_tab?.[selectedTab.key] || []).filter(column => columns.includes(column)).slice(0, 2) },
    }));
  };
  const togglePinnedColumn = (column: string) => {
    if (!selectedTab || !selectedVisibleColumns.includes(column)) return;
    setDraft(current => {
      const pinned = current.pinned_columns_by_tab?.[selectedTab.key] || [];
      const next = pinned.includes(column) ? pinned.filter(item => item !== column) : [...pinned, column].slice(-2);
      return { ...current, pinned_columns_by_tab: { ...(current.pinned_columns_by_tab || {}), [selectedTab.key]: next } };
    });
  };
  const moveVisibleColumn = (from: string, to: string) => {
    if (!from || from === to || !selectedVisibleColumns.includes(from) || !selectedVisibleColumns.includes(to)) return;
    const next = [...selectedVisibleColumns];
    const fromIndex = next.indexOf(from);
    const toIndex = next.indexOf(to);
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    setVisibleColumns(next);
  };
  const moveTab = (fromKey: string, toKey: string) => {
    if (!fromKey || fromKey === toKey || isFixedTab(fromKey) || isFixedTab(toKey)) return;
    const currentKeys = reorderableTabs.map(tab => tab.key);
    const fromIndex = currentKeys.indexOf(fromKey);
    const toIndex = currentKeys.indexOf(toKey);
    if (fromIndex === -1 || toIndex === -1) return;
    const nextKeys = [...currentKeys];
    const [moved] = nextKeys.splice(fromIndex, 1);
    nextKeys.splice(toIndex, 0, moved);
    setDraft(current => ({
      ...current,
      tab_order: nextKeys,
    }));
  };
  const swapTab = (tabKey: string, direction: "up" | "down") => {
    if (isFixedTab(tabKey)) return;
    const currentKeys = reorderableTabs.map(tab => tab.key);
    const idx = currentKeys.indexOf(tabKey);
    if (idx === -1) return;
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= currentKeys.length) return;
    const nextKeys = [...currentKeys];
    const temp = nextKeys[idx];
    nextKeys[idx] = nextKeys[targetIdx];
    nextKeys[targetIdx] = temp;
    setDraft(current => ({
      ...current,
      tab_order: nextKeys,
    }));
  };
  const createPageTab = async () => {
    if (!onAddPageTab || !newTabName.trim() || !newTabColumns.length || creatingTab) return;
    setCreatingTab(true); setError("");
    try {
      const tabKey = await onAddPageTab(newTabName.trim(), newTabColumns, currentTabAssignments);
      setNewTabOpen(false); setNewTabName(""); setNewTabColumns([]); setSelectedTabKey(tabKey);
      if (tabKey) setDraft(current => ({ ...current, tab_order: current.tab_order ? [...current.tab_order.filter(k => k !== tabKey), tabKey] : undefined }));
    } catch (requestError: any) {
      setError(requestError?.message || "Could not create the page tab.");
    } finally { setCreatingTab(false); }
  };
  const deletePageTab = async () => {
    if (!tabToDelete || !onDeletePageTab || deletingTab) return;
    setDeletingTab(true); setError("");
    try {
      await onDeletePageTab(tabToDelete.key);
      setSelectedTabKey(reorderableTabs.find(tab => tab.key !== tabToDelete.key)?.key || "");
      setDraft(current => ({ ...current, tab_order: current.tab_order ? current.tab_order.filter(key => key !== tabToDelete.key) : undefined }));
      setTabToDelete(null);
    } catch (requestError: any) {
      setError(requestError?.message || "Could not delete the page tab.");
    } finally { setDeletingTab(false); }
  };
  const deleteSelectedColumns = async () => {
    if (!onDeleteColumns || !columnsToDelete.length || deletingColumns) return;
    setDeletingColumns(true); setError("");
    try {
      await onDeleteColumns(columnsToDelete);
      setColumnsToDelete([]); setDeleteColumnsOpen(false);
    } catch (requestError: any) {
      setError(requestError?.message || "Could not delete the selected columns.");
    } finally { setDeletingColumns(false); }
  };
  const save = async (afterSave?: () => void) => {
    setError("");
    const savedCharts = chartsEnabled ? chartDrafts.map(chart => ({
      title: chart.title.trim() || "Chart",
      x: chart.x,
      y: chart.y.filter(Boolean).slice(0, 2),
    })) : [];
    if (chartsEnabled && (!savedCharts.length || savedCharts.some(chart => !chart.x || !chart.y.length))) {
      setError("Each visible chart needs an X-axis and at least one value column.");
      return;
    }
    const toolsByTab = configurableTabs.reduce<Record<string, typeof draft.tools>>((result, tab) => {
      result[tab.key] = draft.tools_by_tab[tab.key] || defaultToolsForTab(tab.key);
      return result;
    }, { ...draft.tools_by_tab });
    const filterColumnsByTab = configurableTabs.reduce<Record<string, string[]>>((result, tab) => {
      result[tab.key] = Object.prototype.hasOwnProperty.call(draft.filter_columns_by_tab || {}, tab.key)
        ? draft.filter_columns_by_tab?.[tab.key] || []
        : defaultFiltersForTab(tab.key);
      return result;
    }, { ...(draft.filter_columns_by_tab || {}) });
    const visibleColumnsByTab = configurableTabs.reduce<Record<string, string[]>>((result, tab) => {
      const available = availableColumnsForTab(tab.key);
      const selected = Object.prototype.hasOwnProperty.call(draft.visible_columns_by_tab || {}, tab.key)
        ? draft.visible_columns_by_tab?.[tab.key] || []
        : defaultVisibleForTab(tab.key);
      result[tab.key] = selected.filter(column => available.includes(column));
      return result;
    }, { ...(draft.visible_columns_by_tab || {}) });
    const pinnedColumnsByTab = configurableTabs.reduce<Record<string, string[]>>((result, tab) => {
      result[tab.key] = (draft.pinned_columns_by_tab?.[tab.key] || [])
        .filter(column => visibleColumnsByTab[tab.key]?.includes(column))
        .slice(0, 2);
      return result;
    }, { ...(draft.pinned_columns_by_tab || {}) });
    try {
      const kpiCardsResult = kpiCardsAvailable
        ? {
            enabled: kpiCardsEnabled,
            columns: kpiCardsEnabled ? selectedKpiColumns.filter(c => (numericColumns || []).includes(c)) : [],
          }
        : undefined;
      await onSave(
        {
          ...draft,
          hidden_tabs: draft.hidden_tabs.filter(key => key !== "sync" && key !== "connection"),
          tools_by_tab: toolsByTab,
          filter_columns_by_tab: filterColumnsByTab,
          visible_columns_by_tab: visibleColumnsByTab,
          pinned_columns_by_tab: pinnedColumnsByTab,
          tab_order: draft.tab_order && draft.tab_order.length > 0 ? draft.tab_order : reorderableTabs.map(tab => tab.key),
          ...(kpiCardsResult ? { kpi_cards: kpiCardsResult } : {}),
        },
        reachOutUsers ? selectedReachOutUserIds : undefined,
        templateOptions?.length ? selectedTemplateId || templateId : undefined,
        chartsAvailable ? savedCharts : undefined,
        kpiCardsResult,
      );
      onClose();
      afterSave?.();
    } catch (requestError: any) {
      setError(requestError?.message || "Could not save customization.");
    }
  };
  const reset = async () => {
    if (!window.confirm("Reset this dashboard to its coded defaults for everyone?")) return;
    setError("");
    try { await onReset(); onClose(); }
    catch (requestError: any) { setError(requestError?.message || "Could not reset customization."); }
  };

  return createPortal(<>
    <div className="fixed inset-y-0 z-[10030] bg-slate-950/25 backdrop-blur-md" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !saving && onClose()} />
    <div className={`${appearance === "inventory" ? "inventory-modal" : ""} fixed inset-y-0 z-[10031] flex items-center justify-center p-4 sm:p-6`} style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Dashboard customization" onMouseDown={event => event.stopPropagation()} className="flex max-h-[calc(100vh-32px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text sm:max-h-[calc(100vh-48px)]">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-dark-border">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-violet-100 text-indigo-600 shadow-sm dark:border-indigo-500/30 dark:from-indigo-500/20 dark:to-violet-500/10 dark:text-indigo-300"><Settings2 size={18} /></span>
            <div className="min-w-0"><h2 className="truncate text-base font-bold text-slate-950 dark:text-dark-text">Customize dashboard</h2><p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-dark-text3">{draft.general.display_name} · changes apply to everyone</p></div>
          </div>
          <button type="button" disabled={saving} onClick={onClose} aria-label="Close customization" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-dark-text"><X size={17} /></button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/60 p-4 dark:bg-dark-bg/35 sm:p-5">
          {error && <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-600 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-400">{error}</div>}
          <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
            <div className="grid items-end gap-4 md:grid-cols-[1fr_minmax(260px,420px)]">
              <div><h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">Dashboard details</h3><p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-dark-text3">Set the shared page title, then configure each data tab independently.</p></div>
              <label><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3">Page title</span><input value={draft.general.display_name} onChange={event => setDraft({ ...draft, general: { ...draft.general, display_name: event.target.value } })} className="input-field h-10 w-full bg-white text-xs font-semibold dark:bg-dark-bg" /></label>
            </div>
          </section>

          {!!templateOptions?.length && <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
            <div className="grid items-end gap-4 md:grid-cols-[1fr_minmax(260px,420px)]">
              <div className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-violet-200 bg-violet-50 text-violet-600 dark:border-violet-500/25 dark:bg-violet-500/10 dark:text-violet-300"><PanelsTopLeft size={16} /></span><div><h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">Page template</h3><p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-dark-text3">Change how this page presents its existing data. The data source, connections, records and page link stay unchanged.</p></div></div>
              <div><span className="mb-1.5 block text-[9px] font-bold text-slate-500 dark:text-dark-text3">Template</span><CustomDropdown value={selectedTemplateId} onChange={setSelectedTemplateId} options={templateOptions.map(option => ({ value: option.id, label: option.label }))} placeholder="Choose a template" className="w-full [&>div:first-child]:h-10 [&>div:first-child]:px-3 [&>div:first-child]:text-xs" /></div>
            </div>
            {templateOptions.find(option => option.id === selectedTemplateId)?.description && <div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-[10px] leading-4 text-indigo-700 dark:border-indigo-500/20 dark:bg-indigo-500/[0.07] dark:text-indigo-200">{templateOptions.find(option => option.id === selectedTemplateId)?.description}</div>}
          </section>}

          {onChangeDataSource && <section className="mb-4 rounded-xl border border-amber-200 bg-gradient-to-r from-amber-50/80 to-white p-4 shadow-sm dark:border-amber-500/20 dark:from-amber-500/[0.08] dark:to-dark-bg2">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-amber-200 bg-white text-amber-600 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300"><Database size={16} /></span><div className="min-w-0"><h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">Data source</h3><p className="mt-0.5 truncate text-[11px] font-semibold text-amber-700 dark:text-amber-300">{dataSourceLabel || "Current page source"}</p><p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-dark-text3">Choose a different connected source while keeping this page link and its selected visual template.</p></div></div>
              <button type="button" disabled={saving} onClick={onChangeDataSource} className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 text-[11px] font-bold text-amber-700 shadow-sm transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 dark:hover:bg-amber-500/20"><Database size={13} />Change data source</button>
            </div>
          </section>}

          {kpiCardsAvailable && (
            <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300">
                    <Hash size={16} />
                  </span>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">KPI summary cards</h3>
                    <p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-dark-text3">
                      Display highlight summary KPI cards above the data table. Only valid numeric columns can be selected (URLs, characters, strings, and dates are excluded).
                    </p>
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[10px] font-bold text-slate-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2">
                  <input
                    type="checkbox"
                    checked={kpiCardsEnabled}
                    onChange={event => setKpiCardsEnabled(event.target.checked)}
                    className="h-4 w-4 accent-indigo-600"
                  />
                  Show KPI cards
                </label>
              </div>
              {kpiCardsEnabled && (
                <div className="mt-4 border-t border-slate-200 pt-4 dark:border-dark-border">
                  <p className="mb-2.5 text-[11px] font-semibold text-slate-700 dark:text-dark-text2">
                    Select which numeric columns to activate as KPI cards:
                  </p>
                  {numericColumns && numericColumns.length > 0 ? (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {numericColumns.map(column => {
                        const isSelected = selectedKpiColumns.includes(column);
                        return (
                          <label
                            key={column}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                              isSelected
                                ? "border-indigo-500/50 bg-indigo-500/10 font-semibold text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"
                                : "border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300 hover:text-slate-900 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-indigo-500/30 dark:hover:text-dark-text"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() =>
                                setSelectedKpiColumns(curr =>
                                  isSelected ? curr.filter(c => c !== column) : [...curr, column]
                                )
                              }
                              className="h-3.5 w-3.5 accent-indigo-600"
                            />
                            <span className="truncate">{column}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                      No numeric columns found in this data source. Only numeric data fields can be used for KPI cards (not URLs, text, characters, or dates).
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {chartsAvailable && <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300"><BarChart3 size={16} /></span><div><h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">Dashboard charts</h3><p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-dark-text3">Choose whether charts appear and which data points each chart compares.</p></div></div><label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[10px] font-bold text-slate-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2"><input type="checkbox" checked={chartsEnabled} onChange={event => { const enabled = event.target.checked; setChartsEnabled(enabled); if (enabled && !chartDrafts.length) setChartDrafts(structuredClone(suggestedChartSpecs || [])); }} className="h-4 w-4 accent-indigo-600" />Show charts</label></div>
            {chartsEnabled && <div className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-dark-border">{chartDrafts.map((chart, index) => <div key={index} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-dark-border dark:bg-dark-bg3/45"><div className="flex items-center gap-2"><input value={chart.title} onChange={event => setChartDrafts(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, title: event.target.value } : item))} placeholder={`Chart ${index + 1}`} className="input-field h-9 min-w-0 flex-1 bg-white text-xs font-semibold dark:bg-dark-bg" /><button type="button" onClick={() => setChartDrafts(current => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove chart ${index + 1}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-red-200 bg-white text-red-500 hover:bg-red-50 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300"><Trash2 size={13} /></button></div><div className="mt-2 grid gap-2 md:grid-cols-3"><CustomDropdown value={chart.x} onChange={value => setChartDrafts(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, x: value } : item))} options={chartColumns.map(column => ({ value: column, label: `X · ${column}` }))} placeholder="X-axis column" className="w-full [&>div:first-child]:h-9 [&>div:first-child]:text-[10px]" /><CustomDropdown value={chart.y[0] || ""} onChange={value => setChartDrafts(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, y: [value, item.y[1]].filter(Boolean) } : item))} options={chartValueColumns.map(column => ({ value: column, label: `Value · ${column}` }))} placeholder="Value column" className="w-full [&>div:first-child]:h-9 [&>div:first-child]:text-[10px]" /><CustomDropdown value={chart.y[1] || ""} onChange={value => setChartDrafts(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, y: [item.y[0], value].filter(Boolean) } : item))} options={[{ value: "", label: "No second value" }, ...chartValueColumns.filter(column => column !== chart.y[0]).map(column => ({ value: column, label: `Value 2 · ${column}` }))]} placeholder="Optional second value" className="w-full [&>div:first-child]:h-9 [&>div:first-child]:text-[10px]" /></div></div>)}<button type="button" disabled={!chartColumns.length || !chartValueColumns.length} onClick={() => setChartDrafts(current => [...current, suggestedChartSpecs?.[current.length] || { title: `Chart ${current.length + 1}`, x: chartColumns[0] || "", y: [chartValueColumns[0] || ""].filter(Boolean) }])} className="btn-secondary h-9"><Plus size={12} />Add chart</button>{!chartValueColumns.length && <p className="text-[10px] text-amber-600 dark:text-amber-300">This data source has no numeric columns available for chart values.</p>}</div>}
          </section>}

          {reachOutUsers && <section className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-dark-text"><UserRound size={15} className="text-indigo-500" />Reach Out users</h3><p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-dark-text3">These users appear in Reachouts for every record in this template. Removing one here does not remove the account or affect other templates.</p></div><span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[9px] font-bold text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">{selectedReachOutUserIds.length} selected</span></div>
            <label className="relative mt-3 block"><Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-dark-text3" /><input value={reachOutUserSearch} onChange={event => setReachOutUserSearch(event.target.value)} placeholder="Search users by name or email" className="input-field h-9 w-full bg-white pl-8 text-xs dark:bg-dark-bg" /></label>
            <div className="mt-2 grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">{reachOutUsers.filter(user => !reachOutUserSearch.trim() || `${user.name} ${user.email}`.toLocaleLowerCase().includes(reachOutUserSearch.trim().toLocaleLowerCase())).map(user => { const selected = selectedReachOutUserIds.includes(user.id); return <label key={user.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${selected ? "border-indigo-200 bg-indigo-50 dark:border-indigo-500/30 dark:bg-indigo-500/10" : "border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text3 dark:hover:bg-dark-bg3/60"}`}><input type="checkbox" checked={selected} onChange={event => setSelectedReachOutUserIds(current => event.target.checked ? [...current, user.id] : current.filter(id => id !== user.id))} className="h-3.5 w-3.5 shrink-0 accent-indigo-600" /><span className="min-w-0"><span className="block truncate text-[10px] font-bold text-slate-800 dark:text-dark-text">{user.name}</span><span className="block truncate text-[9px] text-slate-400 dark:text-dark-text3">{user.email}</span></span></label>; })}{!reachOutUsers.length && <div className="col-span-full rounded-lg border border-dashed border-slate-200 px-3 py-6 text-center text-[10px] text-slate-400 dark:border-dark-border dark:text-dark-text3">No active account users are available.</div>}</div>
          </section>}

          {!!availableTabs?.length && <div className="grid min-h-[430px] gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
            <aside className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
              <div className="mb-3 flex items-start justify-between gap-2 px-1"><div><h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-dark-text2">Page tabs</h3><p className="mt-0.5 text-[9px] text-slate-400 dark:text-dark-text3">Choose a tab to configure · drag or arrows to reorder</p></div><div className="flex shrink-0 items-center gap-1.5"><span className="rounded-full bg-indigo-50 px-2 py-1 text-[9px] font-bold text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">{visibleTabCount}/{availableTabs.length}</span>{onAddPageTab && <button type="button" disabled={saving} onClick={() => { setNewTabOpen(true); setNewTabName(""); setNewTabColumns([]); }} className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 text-[9px] font-bold text-indigo-600 transition-colors hover:border-indigo-300 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"><Plus size={12} />New tab</button>}{allowHiddenTabAdd && nextHiddenTab && <button type="button" disabled={saving} onClick={() => { setTabVisible(nextHiddenTab.key, true); setSelectedTabKey(nextHiddenTab.key); }} className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 text-[9px] font-bold text-indigo-600 transition-colors hover:border-indigo-300 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"><Plus size={12} />Add tab</button>}</div></div>
              <div className="space-y-1.5">{orderedTabs.map(tab => {
                const fixed = isFixedTab(tab.key);
                const isDragging = draggedTabKey === tab.key;
                const isDragOver = dragOverTabKey === tab.key;
                const nonFixedIndex = reorderableTabs.findIndex(t => t.key === tab.key);
                const isFirst = nonFixedIndex === 0;
                const isLast = nonFixedIndex === reorderableTabs.length - 1;
                const shown = fixed || !draft.hidden_tabs.includes(tab.key);
                const selected = selectedTab?.key === tab.key;
                return <div
                  key={tab.key}
                  draggable={!fixed}
                  onDragStart={event => {
                    if (fixed) return;
                    setDraggedTabKey(tab.key);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    setDraggedTabKey("");
                    setDragOverTabKey("");
                  }}
                  onDragOver={event => {
                    if (!fixed && draggedTabKey && draggedTabKey !== tab.key) {
                      event.preventDefault();
                      setDragOverTabKey(tab.key);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverTabKey === tab.key) {
                      setDragOverTabKey("");
                    }
                  }}
                  onDrop={event => {
                    event.preventDefault();
                    if (draggedTabKey && !fixed) {
                      moveTab(draggedTabKey, tab.key);
                    }
                    setDraggedTabKey("");
                    setDragOverTabKey("");
                  }}
                  className={`group flex items-center gap-1.5 rounded-xl border p-1.5 transition-all ${
                    isDragging ? "opacity-40 scale-[0.98]" : "opacity-100"
                  } ${
                    isDragOver
                      ? "border-indigo-400 ring-2 ring-indigo-400/30 bg-indigo-50/60 dark:border-indigo-400 dark:bg-indigo-500/20"
                      : selected
                      ? "border-indigo-300 bg-indigo-50 shadow-sm dark:border-indigo-500/40 dark:bg-indigo-500/10"
                      : "border-transparent hover:border-slate-200 hover:bg-slate-50 dark:hover:border-dark-border dark:hover:bg-dark-bg3/60"
                  }`}
                >
                  {!fixed ? (
                    <span className="inline-flex shrink-0">
                      <GripVertical
                        size={13}
                        className="cursor-grab text-slate-300 hover:text-slate-600 active:cursor-grabbing dark:text-dark-text3 dark:hover:text-dark-text"
                      />
                    </span>
                  ) : (
                    <span className="w-3.5 shrink-0" />
                  )}
                  <button type="button" onClick={() => setSelectedTabKey(tab.key)} className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 text-left"><span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${selected ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3"}`}><Layers size={13} /></span><span className="min-w-0"><span className={`block truncate text-[11px] font-bold ${selected ? "text-indigo-700 dark:text-indigo-200" : "text-slate-700 dark:text-dark-text2"}`}>{draft.tab_labels[tab.key] || tab.label}</span><span className="block text-[9px] text-slate-400 dark:text-dark-text3">{tab.key === "connection" ? "Connection" : shown ? "Visible" : "Hidden"}</span></span></button>
                  {!fixed && reorderableTabs.length > 1 && (
                    <div className="flex shrink-0 items-center -space-x-1">
                      <button
                        type="button"
                        disabled={isFirst}
                        onClick={e => { e.stopPropagation(); swapTab(tab.key, "up"); }}
                        aria-label={`Move ${draft.tab_labels[tab.key] || tab.label} tab up`}
                        className="grid h-6 w-6 place-items-center rounded-md text-slate-400 transition-colors hover:bg-indigo-100 hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-20 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300"
                      >
                        <ChevronUp size={12} />
                      </button>
                      <button
                        type="button"
                        disabled={isLast}
                        onClick={e => { e.stopPropagation(); swapTab(tab.key, "down"); }}
                        aria-label={`Move ${draft.tab_labels[tab.key] || tab.label} tab down`}
                        className="grid h-6 w-6 place-items-center rounded-md text-slate-400 transition-colors hover:bg-indigo-100 hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-20 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300"
                      >
                        <ChevronDown size={12} />
                      </button>
                    </div>
                  )}
                  {onDeletePageTab && tab.key !== "connection" && tab.key !== "sync" && tab.key !== configurableTabs[0]?.key && !protectedPageTabKeys.includes(tab.key) && <button type="button" onClick={() => setTabToDelete({ key: tab.key, label: draft.tab_labels[tab.key] || tab.label })} aria-label={`Delete ${tab.label} tab`} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10 dark:hover:text-red-400"><Trash2 size={12} /></button>}
                  <input type="checkbox" aria-label={`Show ${tab.label}`} checked={shown} disabled={fixed || (shown && visibleTabCount <= 1)} onChange={event => setTabVisible(tab.key, event.target.checked)} className="h-4 w-4 shrink-0 accent-indigo-600 disabled:opacity-40" />
                </div>;
              })}</div>
            </aside>

            <div className="space-y-4">
              {newTabOpen && <section className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 shadow-sm dark:border-indigo-500/30 dark:bg-indigo-500/5">
                <div className="flex items-start justify-between gap-3"><div><h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">Create page tab</h3><p className="mt-1 text-[10px] text-slate-500 dark:text-dark-text3">Name the tab and connect columns from this page's existing data source.</p></div><button type="button" onClick={() => { setNewTabOpen(false); setNewTabName(""); setNewTabColumns([]); }} className="grid h-7 w-7 place-items-center rounded-md text-slate-400 hover:bg-white hover:text-slate-800 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"><X size={14} /></button></div>
                <label className="mt-3 block"><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3">Tab name</span><input autoFocus value={newTabName} maxLength={50} onChange={event => setNewTabName(event.target.value)} placeholder="e.g. Review, Marketing, Stock" className="input-field h-9 w-full bg-white text-xs dark:bg-dark-bg" /></label>
                <div className="mt-3"><div className="mb-1.5 flex items-center justify-between"><span className="text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3">{allowColumnReuseAcrossTabs ? "Available data columns" : "Unassigned data columns"}</span><span className="text-[9px] text-slate-400 dark:text-dark-text3">{newTabColumns.length} selected · {availableNewTabColumns.length} available</span></div><div className="grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">{availableNewTabColumns.map(column => { const selected = newTabColumns.includes(column); return <label key={column} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-[10px] ${selected ? "border-indigo-300 bg-white text-indigo-800 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-200" : "border-slate-200 bg-white/60 text-slate-500 hover:bg-white dark:border-dark-border dark:bg-dark-bg3/40 dark:text-dark-text3"}`}><input type="checkbox" checked={selected} onChange={() => setNewTabColumns(current => selected ? current.filter(item => item !== column) : [...current, column])} className="h-3.5 w-3.5 accent-indigo-600" /><span className="truncate font-semibold" title={column}>{column}</span></label>; })}{!availableNewTabColumns.length && <div className="col-span-full rounded-lg border border-dashed border-slate-200 bg-white/60 px-3 py-6 text-center text-[10px] text-slate-500 dark:border-dark-border dark:bg-dark-bg3/30 dark:text-dark-text3">All data columns are already assigned. Uncheck columns from the first tab before creating another tab.</div>}</div></div>
                <div className="mt-3 flex justify-end gap-2"><button type="button" onClick={() => { setNewTabOpen(false); setNewTabName(""); setNewTabColumns([]); }} className="btn-secondary h-9">Cancel</button><button type="button" disabled={creatingTab || !newTabName.trim() || !newTabColumns.length} onClick={() => void createPageTab()} className="btn-primary h-9"><Plus size={12} />{creatingTab ? "Creating..." : "Create tab"}</button></div>
              </section>}
              {selectedTab && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
                <div className="flex flex-wrap items-start justify-between gap-3"><div className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-xl border border-violet-200 bg-violet-50 text-violet-600 dark:border-violet-500/25 dark:bg-violet-500/10 dark:text-violet-300"><Layers size={16} /></span><div><h3 className="text-sm font-bold text-slate-900 dark:text-dark-text">{draft.tab_labels[selectedTab.key] || selectedTab.label}</h3><p className="mt-0.5 text-[10px] text-slate-500 dark:text-dark-text3">Configure only this page tab</p></div></div><span className={`rounded-full px-2.5 py-1 text-[9px] font-bold ${draft.hidden_tabs.includes(selectedTab.key) ? "bg-slate-100 text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3" : "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"}`}>{draft.hidden_tabs.includes(selectedTab.key) ? "Hidden" : "Visible"}</span></div>
                <label className="mt-4 block"><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3">Tab display name</span><input value={draft.tab_labels[selectedTab.key] ?? selectedTab.label} onChange={event => setDraft(current => ({ ...current, tab_labels: { ...current.tab_labels, [selectedTab.key]: event.target.value } }))} className="input-field h-9 w-full bg-white text-xs dark:bg-dark-bg" /></label>
              </section>}

              {selectedTabIsConfigurable && selectedTab && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
                <div className="mb-3"><h4 className="text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-dark-text2">Page behavior</h4><p className="mt-1 text-[10px] text-slate-500 dark:text-dark-text3">Control what happens when a user opens a record.</p></div>
                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-dark-border dark:bg-dark-bg3/50"><span><span className="block text-xs font-bold text-slate-800 dark:text-dark-text">Open row detail workspace</span><span className="mt-0.5 block text-[10px] text-slate-500 dark:text-dark-text3">Clicking a row opens its details, tools and notes.</span></span><input type="checkbox" checked={draft.row_modal.enabled_by_sheet[selectedTab.key] !== false} onChange={event => setDraft(current => ({ ...current, row_modal: { ...current.row_modal, enabled_by_sheet: { ...current.row_modal.enabled_by_sheet, [selectedTab.key]: event.target.checked } } }))} className="h-4 w-4 shrink-0 accent-indigo-600" /></label>
              </section>}

              {selectedTabIsConfigurable && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
                <div className="mb-3"><h4 className="text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-dark-text2">Page tools</h4><p className="mt-1 text-[10px] text-slate-500 dark:text-dark-text3">Enable only the controls needed on this tab.</p></div>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">{toolChoices.map(([key, label, Icon]) => {
                  const enabled = selectedPageTools[key];
                  return <label key={key} className={`flex cursor-pointer items-center gap-2 rounded-xl border p-2.5 transition-colors ${enabled ? "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200" : "border-slate-200 bg-slate-50/70 text-slate-500 hover:border-slate-300 dark:border-dark-border dark:bg-dark-bg3/40 dark:text-dark-text3"}`}><span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${enabled ? "bg-white text-indigo-600 shadow-sm dark:bg-indigo-500/15 dark:text-indigo-300" : "bg-white text-slate-400 dark:bg-dark-bg3"}`}><Icon size={13} /></span><span className="min-w-0 flex-1 text-[10px] font-bold leading-4">{toolLabels?.[key] || label}</span><input type="checkbox" checked={enabled} onChange={event => setPageTool(key, event.target.checked)} className="h-3.5 w-3.5 shrink-0 accent-indigo-600" /></label>;
                })}</div>
              </section>}

              {selectedTabIsConfigurable && selectedTab && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
                <div className="mb-3 flex flex-wrap items-end justify-between gap-3"><div><h4 className="text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-dark-text2">Visible data columns</h4><p className="mt-1 text-[10px] text-slate-500 dark:text-dark-text3">{availableColumns.length ? `${selectedVisibleColumns.length} of ${availableColumns.length} columns shown · drag visible columns to reorder` : "No columns are available for this tab."}</p></div>{!!availableColumns.length && <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-dark-border dark:bg-dark-bg"><button type="button" disabled={!columnsToDelete.length || !onDeleteColumns} onClick={() => setDeleteColumnsOpen(true)} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[9px] font-bold text-red-500 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-500/10"><Trash2 size={10} />Delete{columnsToDelete.length ? ` (${columnsToDelete.length})` : ""}</button><button type="button" disabled={!selectedVisibleColumns.length} onClick={() => setVisibleColumns([])} className="rounded-md px-2.5 py-1.5 text-[9px] font-bold text-slate-500 transition-colors hover:bg-white hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text">Clear all</button><button type="button" disabled={selectedVisibleColumns.length === availableColumns.length} onClick={() => setVisibleColumns([...availableColumns])} className="rounded-md bg-white px-2.5 py-1.5 text-[9px] font-bold text-indigo-600 shadow-sm disabled:cursor-not-allowed disabled:opacity-40 dark:bg-dark-bg3 dark:text-indigo-300">Show all</button></div>}</div>
                {!!availableColumns.length && <div className="grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">{orderedVisibleChoices.map(column => {
                  const checked = selectedVisibleColumns.includes(column);
                  const selectedForDelete = columnsToDelete.includes(column);
                  const canDelete = !["Source Sheet", "Style Number"].includes(column);
                  const pinned = selectedPinnedColumns.includes(column);
                  return <div key={column} draggable={checked} onDragStart={event => { if (!checked) return; setDraggedColumn(column); event.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => setDraggedColumn("")} onDragOver={event => { if (checked && draggedColumn) event.preventDefault(); }} onDrop={event => { event.preventDefault(); moveVisibleColumn(draggedColumn, column); setDraggedColumn(""); }} className={`flex items-center gap-2 rounded-lg border px-2 py-2 text-[10px] transition-colors ${draggedColumn === column ? "opacity-45" : "opacity-100"} ${selectedForDelete ? "border-red-300 bg-red-50 text-red-800 dark:border-red-500/35 dark:bg-red-500/10 dark:text-red-200" : checked ? "border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-200" : "border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text3 dark:hover:bg-dark-bg3/60"}`}><GripVertical size={12} className={`shrink-0 ${checked ? "cursor-grab text-slate-400" : "text-slate-300 opacity-30"}`} /><input type="checkbox" aria-label={`Show ${column}`} checked={checked} onChange={event => setVisibleColumns(event.target.checked ? [...selectedVisibleColumns, column] : selectedVisibleColumns.filter(item => item !== column))} className="h-3.5 w-3.5 shrink-0 accent-indigo-600" /><span className="min-w-0 flex-1 truncate font-semibold" title={column}>{column}</span>{checked && <button type="button" aria-label={`${pinned ? "Unpin" : "Pin"} ${column}`} title={pinned ? "Unpin column" : selectedPinnedColumns.length >= 2 ? "Pinning this column replaces the oldest pinned column" : "Pin column"} onClick={() => togglePinnedColumn(column)} className={`grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors ${pinned ? "bg-indigo-600 text-white shadow-sm" : "text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-300"}`}>{pinned ? <PinOff size={11} /> : <Pin size={11} />}</button>}{onDeleteColumns && <button type="button" disabled={!canDelete} aria-label={`${selectedForDelete ? "Keep" : "Select to delete"} ${column}`} title={selectedForDelete ? "Remove from deletion" : "Select for deletion"} onClick={() => setColumnsToDelete(current => selectedForDelete ? current.filter(item => item !== column) : [...current, column])} className={`grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-20 ${selectedForDelete ? "bg-red-600 text-white" : "text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"}`}><Trash2 size={11} /></button>}</div>;
                })}</div>}
              </section>}

              {selectedTabIsConfigurable && selectedTab && <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
                <div className="mb-3 flex flex-wrap items-end justify-between gap-3"><div><h4 className="text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:text-dark-text2">Filter columns</h4><p className="mt-1 text-[10px] text-slate-500 dark:text-dark-text3">{availableColumns.length ? `${selectedFilterColumns.length} of ${availableColumns.length} columns selected` : "No columns are available for this tab."}</p></div>{!!availableColumns.length && <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-dark-border dark:bg-dark-bg"><button type="button" onClick={() => setFilterColumns([])} className="rounded-md px-2.5 py-1.5 text-[9px] font-bold text-slate-500 hover:bg-white hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text">Clear</button><button type="button" onClick={() => setFilterColumns([...availableColumns])} className="rounded-md bg-white px-2.5 py-1.5 text-[9px] font-bold text-indigo-600 shadow-sm dark:bg-dark-bg3 dark:text-indigo-300">Select all</button></div>}</div>
                {!!availableColumns.length && <div className="grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">{availableColumns.map(column => {
                  const checked = selectedFilterColumns.includes(column);
                  return <label key={column} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-[10px] transition-colors ${checked ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-200" : "border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text3 dark:hover:bg-dark-bg3/60"}`}><input type="checkbox" checked={checked} onChange={event => setFilterColumns(event.target.checked ? [...selectedFilterColumns, column] : selectedFilterColumns.filter(item => item !== column))} className="h-3.5 w-3.5 shrink-0 accent-emerald-600" /><span className="min-w-0 flex-1 truncate font-semibold" title={column}>{column}</span></label>;
                })}</div>}
              </section>}
            </div>
          </div>}

          {onDeletePage && <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/60 p-4 dark:border-red-500/20 dark:bg-red-500/5"><div><h4 className="text-xs font-bold text-red-700 dark:text-red-300">Delete custom page</h4><p className="mt-0.5 text-[10px] text-red-500/80 dark:text-red-300/70">Permanently remove this page and its saved configuration.</p></div><button type="button" onClick={onDeletePage} className="inline-flex h-9 items-center gap-2 rounded-lg border border-red-200 bg-white px-3 text-[10px] font-bold text-red-600 shadow-sm hover:bg-red-50 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"><Trash2 size={13} />Delete page</button></section>}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3.5 dark:border-dark-border dark:bg-dark-bg2">
          <button type="button" disabled={saving} onClick={() => void reset()} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 text-[10px] font-bold text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300"><RotateCcw size={12} />Reset defaults</button>
          <div className="flex gap-2"><button type="button" disabled={saving} onClick={onClose} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[10px] font-bold text-slate-600 shadow-sm hover:bg-slate-50 disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2"><X size={12} />Cancel</button><button type="button" disabled={saving} onClick={() => void save()} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-indigo-600 bg-indigo-600 px-4 text-[10px] font-bold text-white shadow-sm shadow-indigo-500/20 hover:bg-indigo-700 disabled:opacity-50"><Save size={12} />{saving ? "Saving..." : "Save changes"}</button></div>
        </footer>
      </div>
    </div>
    <ConfirmDialog
      open={deleteColumnsOpen}
      title={columnsToDelete.length === 1 ? `Delete column “${columnsToDelete[0]}”?` : `Delete ${columnsToDelete.length} columns?`}
      detail={`This permanently removes ${columnsToDelete.length === 1 ? "the selected column" : "all selected columns"} and its cell data. Visibility selections for the other columns will not change.`}
      confirmLabel={columnsToDelete.length === 1 ? "Delete column" : `Delete ${columnsToDelete.length} columns`}
      cancelLabel="Keep columns"
      busy={deletingColumns}
      busyLabel="Deleting..."
      confirmVariant="solid"
      size="md"
      onConfirm={() => void deleteSelectedColumns()}
      onCancel={() => { if (!deletingColumns) setDeleteColumnsOpen(false); }}
    />
    <ConfirmDialog
      open={Boolean(tabToDelete)}
      title={`Delete “${tabToDelete?.label || ""}” tab?`}
      detail="The tab layout will be removed. Its data columns remain available and can be assigned to another tab."
      confirmLabel="Delete tab"
      cancelLabel="Keep tab"
      busy={deletingTab}
      busyLabel="Deleting..."
      confirmVariant="solid"
      size="md"
      onConfirm={() => void deletePageTab()}
      onCancel={() => { if (!deletingTab) setTabToDelete(null); }}
    />
  </>, document.body);
}
