import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

export type OrderedCustomization = { key: string; label: string; visible: boolean; order: number };
export type DashboardTableCustomization = { columns: OrderedCustomization[]; page_size: number };
export type DashboardPageTools = { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean; show_sync: boolean; show_export: boolean };
export type SavedViewCustomization = {
  id: string; label: string; visible: boolean; order: number;
  field: string; operator: "equals" | "not_equals" | "contains" | "greater_than" | "less_than";
  value: string; columns: string[];
};
export type RowModalTabKind = "field" | "details" | "text" | "number" | "url" | "tags" | "notes" | "status" | "metric" | "analytics" | "task" | "comparison" | "attachment";
export type RowModalContentCustomization = {
  id: string; label: string; kind: RowModalTabKind; source_column: string; secondary_source_column?: string; order: number; width?: number; height?: number;
};
export type ColumnColorTone = "red" | "green" | "yellow" | "blue" | "purple" | "gray";
export type ColumnColorRule = { value: string; color: ColumnColorTone };
export type RowModalTabLayout = "compact" | "studio" | "balanced" | "spotlight" | "grid";
export type RowModalTabCustomization = {
  id: string; label: string; visible: boolean; order: number; contents: RowModalContentCustomization[];
  kind?: RowModalTabKind; source_column?: string; layout?: RowModalTabLayout;
};
export type DashboardCustomization = {
  version: number;
  general: { display_name: string; description: string; default_tab: string; refresh_seconds: number };
  tools: DashboardPageTools;
  tools_by_tab: Record<string, DashboardPageTools>;
  tabs: OrderedCustomization[];
  metrics: OrderedCustomization[];
  sections: OrderedCustomization[];
  tables: Record<string, DashboardTableCustomization>;
  default_filters: { period: string; channel: string; exception: string; search: string };
  filter_columns: string[];
  filter_columns_by_tab?: Record<string, string[]>;
  visible_columns_by_tab?: Record<string, string[]>;
  pinned_columns_by_tab?: Record<string, string[]>;
  tab_labels: Record<string, string>;
  hidden_tabs: string[];
  tab_order?: string[];
  display: { variance_warning: number; variance_danger: number; empty_value: string };
  saved_views: SavedViewCustomization[];
  row_modal: { tabs_by_sheet: Record<string, RowModalTabCustomization[]>; enabled_by_sheet: Record<string, boolean>; column_color_rules_by_sheet: Record<string, Record<string, ColumnColorRule[]>> };
  kpi_cards?: { enabled: boolean; columns: string[] };
};

export type DashboardCustomizationDefinition = {
  dashboardId: string;
  defaultConfig: DashboardCustomization;
  savedViewFields: Array<{ key: string; label: string; kind: "text" | "number" }>;
};

const mergeOrdered = (defaults: OrderedCustomization[], stored: OrderedCustomization[] | undefined) => {
  const storedByKey = new Map((stored || []).map(item => [item.key, item]));
  return defaults.map(item => ({ ...item, ...(storedByKey.get(item.key) || {}) })).sort((a, b) => a.order - b.order);
};

export function mergeDashboardCustomization(definition: DashboardCustomizationDefinition, stored?: Partial<DashboardCustomization>): DashboardCustomization {
  const defaults = definition.defaultConfig;
  const storedTables = stored?.tables || {};
  return {
    ...defaults,
    ...stored,
    general: { ...defaults.general, ...(stored?.general || {}) },
    tools: { ...defaults.tools, ...(stored?.tools || {}) },
    tools_by_tab: { ...(defaults.tools_by_tab || {}), ...(stored?.tools_by_tab || {}) },
    tabs: mergeOrdered(defaults.tabs, stored?.tabs),
    metrics: mergeOrdered(defaults.metrics, stored?.metrics),
    sections: mergeOrdered(defaults.sections, stored?.sections),
    tables: Object.fromEntries(Object.entries(defaults.tables).map(([key, table]) => [key, {
      ...table,
      ...(storedTables[key] || {}),
      columns: mergeOrdered(table.columns, storedTables[key]?.columns),
    }])),
    default_filters: { ...defaults.default_filters, ...(stored?.default_filters || {}) },
    filter_columns: Array.isArray(stored?.filter_columns) ? stored.filter_columns : defaults.filter_columns,
    filter_columns_by_tab: { ...(defaults.filter_columns_by_tab || {}), ...(stored?.filter_columns_by_tab || {}) },
    visible_columns_by_tab: { ...(defaults.visible_columns_by_tab || {}), ...(stored?.visible_columns_by_tab || {}) },
    pinned_columns_by_tab: { ...(defaults.pinned_columns_by_tab || {}), ...(stored?.pinned_columns_by_tab || {}) },
    tab_labels: { ...defaults.tab_labels, ...(stored?.tab_labels || {}) },
    hidden_tabs: Array.isArray(stored?.hidden_tabs) ? stored.hidden_tabs : defaults.hidden_tabs,
    tab_order: Array.isArray(stored?.tab_order) ? stored.tab_order : (defaults as any).tab_order || [],
    display: { ...defaults.display, ...(stored?.display || {}) },
    saved_views: Array.isArray(stored?.saved_views) ? stored.saved_views : defaults.saved_views,
    row_modal: {
      tabs_by_sheet: {
        ...(defaults.row_modal?.tabs_by_sheet || {}),
        ...((stored?.row_modal?.tabs_by_sheet && typeof stored.row_modal.tabs_by_sheet === "object") ? stored.row_modal.tabs_by_sheet : {}),
      },
      enabled_by_sheet: {
        ...(defaults.row_modal?.enabled_by_sheet || {}),
        ...((stored?.row_modal?.enabled_by_sheet && typeof stored.row_modal.enabled_by_sheet === "object") ? stored.row_modal.enabled_by_sheet : {}),
      },
      column_color_rules_by_sheet: {
        ...(defaults.row_modal?.column_color_rules_by_sheet || {}),
        ...((stored?.row_modal?.column_color_rules_by_sheet && typeof stored.row_modal.column_color_rules_by_sheet === "object") ? stored.row_modal.column_color_rules_by_sheet : {}),
      },
    },
    kpi_cards: stored?.kpi_cards || defaults.kpi_cards || { enabled: false, columns: [] },
  };
}

export function useDashboardCustomization(definition: DashboardCustomizationDefinition, pageId?: string) {
  const [stored, setStored] = useState<Partial<DashboardCustomization>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [canCustomize, setCanCustomize] = useState(false);
  const [customized, setCustomized] = useState(false);
  const config = useMemo(() => mergeDashboardCustomization(definition, stored), [definition, stored]);

  const reload = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await api.dashboardCustomizations.get<Partial<DashboardCustomization>>(definition.dashboardId);
      const workspace = pageId ? await api.customPages.getWorkspace(pageId) : null;
      setStored(workspace ? workspace.config.dashboard || {} : response.config || {}); setCanCustomize(response.can_customize); setCustomized(workspace ? Boolean(workspace.config.dashboard) : response.customized);
    } catch (requestError: any) {
      setError(requestError?.message || "Dashboard customization could not be loaded.");
      setStored({});
    } finally { setLoading(false); }
  }, [definition.dashboardId, pageId]);
  useEffect(() => { void reload(); }, [reload]);

  const save = useCallback(async (next: DashboardCustomization) => {
    setSaving(true); setError("");
    try {
      const response = pageId
        ? { config: (await api.customPages.patchWorkspace(pageId, { dashboard: next })).config.dashboard as DashboardCustomization }
        : await api.dashboardCustomizations.save<DashboardCustomization>(definition.dashboardId, next);
      setStored(response.config); setCustomized(true);
      window.dispatchEvent(new Event("tdo:menu-invalidated"));
      if (pageId) window.dispatchEvent(new Event("tdo:custom-pages-changed"));
      return mergeDashboardCustomization(definition, response.config);
    } catch (requestError: any) {
      setError(requestError?.message || "Dashboard customization could not be saved.");
      throw requestError;
    } finally { setSaving(false); }
  }, [definition, pageId]);

  const reset = useCallback(async () => {
    setSaving(true); setError("");
    try {
      if (pageId) await api.customPages.patchWorkspace(pageId, { dashboard: definition.defaultConfig });
      else await api.dashboardCustomizations.reset(definition.dashboardId);
      setStored({}); setCustomized(false);
      window.dispatchEvent(new Event("tdo:menu-invalidated"));
      if (pageId) window.dispatchEvent(new Event("tdo:custom-pages-changed"));
    } catch (requestError: any) {
      setError(requestError?.message || "Dashboard customization could not be reset.");
      throw requestError;
    } finally { setSaving(false); }
  }, [definition, pageId]);

  return { config, loading, saving, error, canCustomize, customized, save, reset, reload };
}
