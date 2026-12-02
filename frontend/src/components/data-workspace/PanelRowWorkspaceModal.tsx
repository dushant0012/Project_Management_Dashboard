import { useCallback, useEffect, useMemo, useState } from "react";
import { api, request } from "../../lib/api";
import type { ColumnColorRule, RowModalTabCustomization } from "../../features/dashboardCustomization";
import { ConfigurableRowModal } from "./ConfigurableRowModal";
import { ensureDataWorkspace } from "./DataWorkspaceHost";
import { resolveSectionWorkspacePreset } from "./workspacePresets";

type PanelColumn = { id: number; label: string; type: "text" | "date" | "dropdown"; options: string[] };
type PanelData = { columns: PanelColumn[]; values: Record<string, Record<string, string>>; can_edit: boolean };
type Row = Record<string, string>;

export function PanelRowWorkspaceModal({ panelKey, rowId, row, rows, headers, canCustomize, onClose, contextLabel = "dashboard", embedded = false, showOverview = true, openAddTabOnMount = false, openAddToolOnMount = false }: {
  panelKey: string;
  rowId: string;
  row: Row;
  rows: Row[];
  headers: string[];
  canCustomize: boolean;
  onClose: () => void;
  contextLabel?: string;
  embedded?: boolean;
  showOverview?: boolean;
  openAddTabOnMount?: boolean;
  openAddToolOnMount?: boolean;
}) {
  const [workspaceId, setWorkspaceId] = useState("");
  const [workspace, setWorkspace] = useState<Record<string, any>>({ tabs_by_source: {}, color_rules_by_source: {} });
  const [panel, setPanel] = useState<PanelData>({ columns: [], values: {}, can_edit: false });
  const sourceKey = `${panelKey}:rows`;

  const loadPanel = useCallback(async () => {
    setPanel(await request<PanelData>(`/panel-columns/${encodeURIComponent(panelKey)}`));
  }, [panelKey]);

  useEffect(() => { void loadPanel().catch(() => undefined); }, [loadPanel]);
  useEffect(() => {
    let cancelled = false;
    const preset = resolveSectionWorkspacePreset(panelKey);
    ensureDataWorkspace(panelKey, preset.title, preset.columns).then(async id => {
      if (cancelled) return;
      setWorkspaceId(id);
      const response = await api.customPages.getWorkspace(id);
      if (!cancelled) setWorkspace(response.config || {});
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [panelKey]);

  const customHeaders = panel.columns.map(column => column.label);
  const modalHeaders = [...headers, ...customHeaders.filter(header => !headers.includes(header))];
  const withCustomValues = useCallback((sourceRow: Row, id: string) => ({
    ...sourceRow,
    _row_id: id,
    ...Object.fromEntries(panel.columns.map(column => [column.label, panel.values[id]?.[String(column.id)] || ""])),
  }), [panel.columns, panel.values]);
  const modalRow = useMemo(() => withCustomValues(row, rowId), [row, rowId, withCustomValues]);
  const modalRows = useMemo(() => rows.map((item, index) => withCustomValues(item, item._row_id || String(index))), [rows, withCustomValues]);
  const tabs = (workspace.tabs_by_source?.[sourceKey] || []) as RowModalTabCustomization[];
  const colors = (workspace.color_rules_by_source?.[sourceKey] || {}) as Record<string, ColumnColorRule[]>;

  const saveWorkspace = async (next: Record<string, any>) => {
    if (!workspaceId) throw new Error("The customization workspace is still loading.");
    setWorkspace(next);
    const response = await api.customPages.saveWorkspace(workspaceId, next);
    setWorkspace(response.config || next);
  };
  const saveField = async (header: string, value: string) => {
    const column = panel.columns.find(item => item.label === header);
    if (!column) throw new Error(`${header} is source data and is read-only here.`);
    await request(`/panel-columns/${encodeURIComponent(panelKey)}/${column.id}/value`, { method: "PUT", body: JSON.stringify({ row_key: rowId, value }) });
    setPanel(current => ({ ...current, values: { ...current.values, [rowId]: { ...current.values[rowId], [String(column.id)]: value } } }));
  };
  const addColumn = async (name: string, type: "dropdown" | "text" | "date" | "url", options: string[]) => {
    await request(`/panel-columns/${encodeURIComponent(panelKey)}`, { method: "POST", body: JSON.stringify({ label: name, type: type === "url" ? "text" : type, options }) });
    await loadPanel();
    window.dispatchEvent(new CustomEvent("tdo:panel-columns-changed", { detail: { panelKey } }));
  };

  return <ConfigurableRowModal
    embedded={embedded}
    showOverview={showOverview}
    openAddTabOnMount={openAddTabOnMount}
    openAddToolOnMount={openAddToolOnMount}
    tabTitle={sourceKey}
    contextLabel={contextLabel}
    row={modalRow}
    headers={modalHeaders}
    rows={modalRows}
    tabs={tabs}
    columnColorRules={colors}
    canEdit={panel.can_edit}
    canConfigure={panel.can_edit && Boolean(workspaceId)}
    readOnlyHeaders={headers}
    onClose={onClose}
    onSaveField={saveField}
    onAddColumn={addColumn}
    onTabsChange={nextTabs => saveWorkspace({ ...workspace, tabs_by_source: { ...(workspace.tabs_by_source || {}), [sourceKey]: nextTabs } })}
    onColumnColorRulesChange={rules => saveWorkspace({ ...workspace, color_rules_by_source: { ...(workspace.color_rules_by_source || {}), [sourceKey]: rules } })}
    loadContent={() => workspaceId ? api.customPages.getRowContent(workspaceId, sourceKey, rowId) : Promise.resolve({ items: {} })}
    saveStoredContent={(content, value) => workspaceId
      ? api.customPages.saveRowContent(workspaceId, { source_key: sourceKey, row_id: rowId, content_id: content.id, content_kind: content.kind, value })
      : Promise.reject(new Error("The customization workspace is still loading."))}
  />;
}
