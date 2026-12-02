import { InventorySelect } from "./InventorySelect";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../../lib/api";
import { Modal } from "../panel/Modal";
import { CustomizeViewButton, FilterToolbar, calendarDateFilters, FiltersColumnsDropdown, type RefreshButtonProps } from "../custom-pages/Filters";
import { expandColumnIds, orderedColumns, type InventoryCustomColumn, type InventoryTableConfig, type InventoryView } from "./InventoryTable";
import { setInventoryColumnDeleted } from "./inventoryColumnLayout";
import { buttonClass, inputClass } from "./presentation";

export function useInventoryViewConfig(pageId: string) {
  const [workspace, setWorkspace] = useState<Record<string, any>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true; setReady(false); setWorkspace({}); setError("");
    api.customPages.getWorkspace(pageId).then(({ config }) => { if (alive) { setWorkspace(config); setReady(true); } })
      .catch(err => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [pageId]);
  const update = async (change: (current: Record<string, any>) => Record<string, any>, persist = true) => {
    const current = persist ? (await api.customPages.getWorkspace(pageId)).config : workspace;
    const next = change(current);
    if (persist) await api.customPages.saveWorkspace(pageId, next);
    setWorkspace(next);
  };
  const save = (view: string, next: InventoryTableConfig, persist: boolean) => update(current => ({ ...current, inventory_tables: { ...current.inventory_tables, [view]: next } }), persist);
  const configs=useMemo(()=> (workspace.inventory_tables || {}) as Record<string, InventoryTableConfig>,[workspace]);
  return { configs, workspace, ready, error, save, update };
}

export const datePreset = (days: number, today = new Date()) => {
  if (!days) return { start: "", end: "" };
  const end = today.toISOString().slice(0, 10);
  const from = new Date(`${end}T00:00:00Z`); from.setUTCDate(from.getUTCDate() - days + 1);
  return { start: from.toISOString().slice(0, 10), end };
};

export function InventoryViewControls({ view, config, ready, canEdit, start, end, onDates, onSave, onCustomize, showColumns = true, showDates = true, actions, exportAction, refresh }: {
  view: InventoryView; config: InventoryTableConfig; ready: boolean; canEdit: boolean; start: string; end: string;
  onCustomize?: () => void; showColumns?: boolean; showDates?: boolean;
  onDates: (start: string, end: string) => void; onSave: (next: InventoryTableConfig) => Promise<void>;
  actions?: ReactNode; exportAction?: ReactNode; refresh?: RefreshButtonProps;
}) {
  const [mode, setMode] = useState<"add" | "edit" | null>(null);
  const [datesOpen, setDatesOpen] = useState(false);
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [type, setType] = useState<InventoryCustomColumn["type"]>("text");
  const [options, setOptions] = useState("");
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { setMode(null); setDatesOpen(false); }, [view]);
  const save = async (next: InventoryTableConfig) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await onSave(next); setMode(null); } catch (err) { setError(err instanceof Error ? err.message : "Could not save view"); }
    finally { setBusy(false); }
  };
  // Shared Filters columns menu works on labels; Inventory labels are unique (enforced on add).
  const columns = orderedColumns(view, { ...config, deleted: [] });
  const idOf = (label: string) => columns.find(column => column.label === label)?.id ?? label;
  const hidden = expandColumnIds(view, config.hidden);
  const deleted = expandColumnIds(view, config.deleted);
  const dates = calendarDateFilters(start, end, onDates, { allowAll: true });
  return <>
    <FilterToolbar
      {...(showDates ? { period: { ...dates.period, disabled: !ready }, presets: dates.presets, dateRange: { ...dates.dateRange, open: datesOpen, disabled: !ready, onOpenChange: open => { setDatesOpen(open); setMode(null); } } } : undefined)}
      columns={showColumns && <FiltersColumnsDropdown className="inventory-columns-menu" config={{
      columns: columns.filter(column => !deleted.includes(column.id)).map(column => column.label),
      visibleColumns: columns.filter(column => !hidden.includes(column.id) && !deleted.includes(column.id)).map(column => column.label),
      deletedColumns: columns.filter(column => deleted.includes(column.id)).map(column => column.label),
      disabled: !ready || busy,
      onToggleColumn: label => { const id = idOf(label); void save({ ...config, hidden: hidden.includes(id) ? hidden.filter(value => value !== id) : [...hidden, id] }); },
      onShowAll: () => void save({ ...config, hidden: [] }),
      columnOverrides: Object.fromEntries(columns.map(column => [column.label, config.overrides?.[column.id] || {}])),
      onUpdateOverride: canEdit ? (label, patch) => {
        const id = idOf(label), next = { ...config.overrides?.[id] };
        for (const key of ["emoji", "color"] as const) {
          if (patch[key] === null) delete next[key];
          else if (patch[key] !== undefined) next[key] = patch[key]!;
        }
        void save({ ...config, overrides: { ...config.overrides, [id]: next } });
      } : undefined,
      onConfigureColumn: canEdit ? label => {
        const id = idOf(label), custom = config.custom?.find(column => column.id === id);
        setEditingId(id); setName(label); setType(custom?.type || "text"); setOptions((custom?.options || []).join("\n")); setError(""); setMode("edit");
      } : undefined,
      onDeleteColumn: canEdit ? label => void save(setInventoryColumnDeleted({ ...config, hidden, deleted }, idOf(label), true)) : undefined,
      onRestoreColumn: canEdit ? label => void save(setInventoryColumnDeleted({ ...config, hidden, deleted }, idOf(label), false)) : undefined,
      onReorder: (source, target) => {
        const ids = columns.map(column => column.id);
        ids.splice(ids.indexOf(idOf(target)), 0, ...ids.splice(ids.indexOf(idOf(source)), 1));
        void save({ ...config, order: ids });
      },
      canAddColumn: canEdit,
      onAddColumn: () => { setEditingId(null); setName(""); setType("text"); setOptions(""); setError(""); setDatesOpen(false); setMode("add"); },
    }} />}
      actions={<>
        {error && !mode && <span role="alert" className="text-xs text-red-600">{error}</span>}
        {actions}
      </>}
      exportAction={exportAction}
      beforeRefresh={onCustomize && <CustomizeViewButton disabled={!ready || !canEdit} onClick={onCustomize} />}
      refresh={refresh}
    />
    {mode && <Modal title={mode === "edit" ? "Configure column" : "Add inventory column"} width={580} maxHeight="calc(100dvh - 32px)" formDialog busy={busy} onClose={() => setMode(null)} footer={<div className="flex items-center justify-between gap-2"><span role={error ? "alert" : undefined} className="text-xs text-red-600">{error}</span><div className="flex gap-2"><button disabled={busy} className={buttonClass} onClick={() => setMode(null)}>Cancel</button><button disabled={busy} className="btn-primary text-xs" onClick={() => {
      const label = name.trim();
      if (!label || columns.some(c => c.id !== editingId && c.label.toLowerCase() === label.toLowerCase())) { setError("Enter a unique column name"); return; }
      const choices = [...new Set(options.split("\n").map(v => v.trim()).filter(Boolean))];
      if ((mode === "add" || config.custom?.some(column => column.id === editingId)) && type === "dropdown" && !choices.length) { setError("Add at least one dropdown option"); return; }
      if (mode === "edit" && editingId) {
        void save({ ...config, overrides: { ...config.overrides, [editingId]: { ...config.overrides?.[editingId], label } }, custom: config.custom?.map(column => column.id === editingId ? { ...column, label, type, options: choices } : column) });
      } else void save({ ...config, custom: [...(config.custom || []), { id: `custom-${crypto.randomUUID()}`, label, type, options: choices }] });
    }}>{busy ? "Saving…" : mode === "edit" ? "Save changes" : "Add column"}</button></div></div>}>
      <div className="space-y-4 p-5"><><label className="block text-xs">Column name<input maxLength={64} className={`${inputClass} mt-1 w-full`} value={name} onChange={e => setName(e.target.value)} /></label>{(mode === "add" || config.custom?.some(column => column.id === editingId)) && <><label className="block text-xs">Column type<InventorySelect aria-label="Column type" className={`${inputClass} mt-1 w-full`} value={type} onChange={e => setType(e.target.value as InventoryCustomColumn["type"])}>{["text", "number", "date", "url", "dropdown"].map(value => <option key={value}>{value}</option>)}</InventorySelect></label>{type === "dropdown" && <label className="block text-xs">Options (one per line)<textarea className={`${inputClass} mt-1 w-full`} value={options} onChange={e => setOptions(e.target.value)} /></label>}</>}<p className="text-xs text-dark-text3">Saved for each record in this table. Stock quantities continue to come from Inventory.</p></></div>
    </Modal>}
  </>;
}
