import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { request } from "../../lib/api";

export type PanelColumnType = "text" | "number" | "date" | "dropdown" | "select" | "radio" | "checkbox" | "toggle";
/** Kinds that have a list of choices (pills, plain dropdown, radio buttons). */
export const hasChoices = (type: PanelColumnType | undefined) => type === "dropdown" || type === "select" || type === "radio";
export const PANEL_COLUMN_TYPE_LABELS: Record<PanelColumnType, string> = { dropdown: "Pills", select: "Dropdown", radio: "Radio buttons", checkbox: "Checkbox", toggle: "On / Off", text: "Text", number: "Number", date: "Date" };
/** The order the kinds are offered in when a column is added, and a line on what each one is. */
export const PANEL_COLUMN_TYPE_ORDER: PanelColumnType[] = ["text", "number", "checkbox", "toggle", "radio", "select", "dropdown", "date"];
export const PANEL_COLUMN_TYPE_HINTS: Record<PanelColumnType, string> = {
  dropdown: "Pick from a list; people can also type a new pill.",
  select: "Pick one from a fixed list.",
  radio: "Pick one — all choices are visible in the cell.",
  checkbox: "A tick box in each row.",
  toggle: "An on / off switch in each row.",
  text: "Free text.",
  number: "Numbers only.",
  date: "A date picker.",
};
export type PanelColumnAppearance ={ emoji?: string; color?: string; label?: string };

export interface PanelCustomColumn {
  id: string;
  label: string;
  type: PanelColumnType;
  options: string[];
  inherited?: boolean;
}

/** Shared (server): column definitions + cell values. Per user (browser): which columns are hidden and their order. */
export interface PanelColumnsState {
  hidden: string[];
  order: string[];
  widths: Record<string, number>;
  styles?: Record<string, PanelColumnAppearance>;
  columns: PanelCustomColumn[];
  values: Record<string, Record<string, string>>;
}

export interface NewPanelColumn {
  label: string;
  type: PanelColumnType;
  options?: string[];
}

export interface PanelColumnsStore {
  state: PanelColumnsState;
  loading: boolean;
  canEdit: boolean;
  persistenceError: string | null;
  setHidden: (columnIds: string[]) => void;
  setOrder: (columnIds: string[]) => void;
  setWidth: (columnId: string, width: number) => void;
  setStyle: (columnId: string, patch: Partial<PanelColumnAppearance>) => void;
  addColumn: (column: NewPanelColumn) => Promise<PanelCustomColumn | null>;
  renameColumn: (columnId: string, label: string) => Promise<void>;
  setValue: (rowId: string, columnId: string, value: string) => Promise<void>;
  removeColumn: (columnId: string) => Promise<boolean>;
  setOptions: (columnId: string, options: string[]) => Promise<boolean>;
  reset: () => void;
}

type Layout = { hidden: string[]; order: string[]; widths: Record<string, number>; styles: Record<string, PanelColumnAppearance> };
type ApiColumn = Omit<PanelCustomColumn, "id"> & { id: number };

const toColumn = (column: ApiColumn): PanelCustomColumn => ({ ...column, id: String(column.id) });
const message = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;
const path = (panelKey: string, suffix = "") => `/panel-columns/${encodeURIComponent(panelKey)}${suffix}`;

export function panelLayoutKey(panelKey: string, userId: string | number | null | undefined): string | null {
  if (!panelKey.trim() || userId == null || String(userId).trim() === "") return null;
  return `tdo.panelcols.v2::${panelKey}::u:${userId}`;
}

function readLayout(key: string | null): Layout {
  if (!key) return { hidden: [], order: [], widths: {}, styles: {} };
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "null");
    const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const widths = parsed?.widths && typeof parsed.widths === "object"
      ? Object.fromEntries(Object.entries(parsed.widths).filter(([, value]) => Number.isFinite(Number(value))).map(([id, value]) => [id, Math.max(90, Math.min(720, Number(value)))]))
      : {};
    const styles: Record<string, PanelColumnAppearance> = {};
    if (parsed?.styles && typeof parsed.styles === "object" && !Array.isArray(parsed.styles)) {
      for (const [id, value] of Object.entries(parsed.styles)) {
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const appearance = value as Record<string, unknown>;
        styles[id] = {
          ...(typeof appearance.emoji === "string" ? { emoji: appearance.emoji } : {}),
          ...(typeof appearance.color === "string" && /^#[0-9a-f]{6}$/i.test(appearance.color) ? { color: appearance.color } : {}),
          ...(typeof appearance.label === "string" ? { label: appearance.label } : {}),
        };
      }
    }
    return { hidden: list(parsed?.hidden), order: list(parsed?.order), widths, styles };
  } catch { return { hidden: [], order: [], widths: {}, styles: {} }; }
}

function writeLayout(key: string | null, layout: Layout) {
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(layout)); } catch { /* Layout is a convenience; the table still works. */ }
}

export function usePanelColumns(panelKey: string, userId: string | number | null | undefined, enabled = true): PanelColumnsStore {
  const layoutKey = panelLayoutKey(panelKey, userId);
  const [layout, setLayout] = useState<Layout>(() => readLayout(layoutKey));
  const [columns, setColumns] = useState<PanelCustomColumn[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const loadKey = enabled && userId != null ? JSON.stringify([panelKey, userId]) : null;
  const loading = loadKey != null && loadKey !== loadedKey;

  useEffect(() => { setLayout(readLayout(layoutKey)); }, [layoutKey]);

  useEffect(() => {
    if (!enabled || userId == null) return;
    let active = true;
    const load = () => request<{ columns: ApiColumn[]; values: Record<string, Record<string, string>>; can_edit: boolean }>(path(panelKey))
      .then(data => { if (!active) return; setColumns(data.columns.map(toColumn)); setValues(data.values); setCanEdit(data.can_edit); setError(null); })
      // No access or offline: the native table still works, it just shows no custom columns.
      .catch(() => { if (active) { setColumns([]); setValues({}); setCanEdit(false); } })
      .finally(() => { if (active) setLoadedKey(loadKey); });
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ panelKey?: string }>).detail;
      if (!detail?.panelKey || detail.panelKey === panelKey) void load();
    };
    void load();
    window.addEventListener("tdo:panel-columns-changed", refresh);
    return () => { active = false; window.removeEventListener("tdo:panel-columns-changed", refresh); };
  }, [panelKey, userId, enabled, loadKey]);

  const updateLayout = useCallback((change: (previous: Layout) => Layout) => {
    setLayout(previous => { const next = change(previous); writeLayout(layoutKey, next); return next; });
  }, [layoutKey]);

  const setHidden = useCallback((ids: string[]) => updateLayout(previous => ({ ...previous, hidden: [...new Set(ids)] })), [updateLayout]);
  const setOrder = useCallback((ids: string[]) => updateLayout(previous => ({ ...previous, order: [...new Set(ids)] })), [updateLayout]);
  const setWidth = useCallback((columnId: string, width: number) => updateLayout(previous => ({ ...previous, widths: { ...previous.widths, [columnId]: Math.max(90, Math.min(720, Math.round(width))) } })), [updateLayout]);
  const setStyle = useCallback((columnId: string, patch: Partial<PanelColumnAppearance>) => updateLayout(previous => ({
    ...previous, styles: { ...previous.styles, [columnId]: { ...previous.styles[columnId], ...patch } },
  })), [updateLayout]);
  const reset = useCallback(() => updateLayout(() => ({ hidden: [], order: [], widths: {}, styles: {} })), [updateLayout]);

  const addColumn = useCallback(async (input: NewPanelColumn) => {
    if (!input.label.trim()) return null;
    try {
      const created = toColumn(await request<ApiColumn>(path(panelKey), { method: "POST", body: JSON.stringify({ label: input.label.trim(), type: input.type, options: input.options ?? [] }) }));
      setColumns(current => [...current, created]);
      setError(null);
      return created;
    } catch (reason) { setError(message(reason, "Could not add column")); return null; }
  }, [panelKey]);

  // Optimistic: the cell shows the new value at once and rolls back (rejecting, so the cell can show why) on failure.
  const setValue = useCallback(async (rowId: string, columnId: string, value: string) => {
    const previous = valuesRef.current[rowId]?.[columnId] ?? "";
    const apply = (next: string) => setValues(current => ({ ...current, [rowId]: { ...current[rowId], [columnId]: next } }));
    apply(value);
    try {
      await request(path(panelKey, `/${columnId}/value`), { method: "PUT", body: JSON.stringify({ row_key: rowId, value }) });
    } catch (reason) {
      apply(previous);
      throw new Error(message(reason, "Could not save value"));
    }
  }, [panelKey]);

  const removeColumn = useCallback(async (columnId: string) => {
    try {
      await request(path(panelKey, `/${columnId}`), { method: "DELETE" });
      setColumns(current => current.filter(column => column.id !== columnId));
      updateLayout(previous => { const widths = { ...previous.widths }; const styles = { ...previous.styles }; delete widths[columnId]; delete styles[columnId]; return { hidden: previous.hidden.filter(id => id !== columnId), order: previous.order.filter(id => id !== columnId), widths, styles }; });
      setError(null);
      return true;
    } catch (reason) { setError(message(reason, "Could not delete column")); return false; }
  }, [panelKey, updateLayout]);

  const renameColumn = useCallback(async (columnId: string, label: string) => {
    const updated = toColumn(await request<ApiColumn>(path(panelKey, `/${columnId}`), {
      method: "PATCH", body: JSON.stringify({ label: label.trim() }),
    }));
    setColumns(current => current.map(column => column.id === columnId ? updated : column));
  }, [panelKey]);

  const setOptions = useCallback(async (columnId: string, options: string[]) => {
    try {
      const updated = toColumn(await request<ApiColumn>(path(panelKey, `/${columnId}`), { method: "PATCH", body: JSON.stringify({ options }) }));
      setColumns(current => current.map(column => column.id === columnId ? updated : column));
      // Mirror the server: rows holding a removed option are cleared everywhere at once.
      setValues(current => Object.fromEntries(Object.entries(current).map(([rowId, row]) => [rowId,
        row[columnId] && !updated.options.includes(row[columnId]) ? { ...row, [columnId]: "" } : row])));
      setError(null);
      return true;
    } catch (reason) { setError(message(reason, "Could not update options")); return false; }
  }, [panelKey]);

  const state = useMemo(() => ({ ...layout, columns, values }), [layout, columns, values]);
  return { state, loading, canEdit, persistenceError: error, setHidden, setOrder, setWidth, setStyle, addColumn, renameColumn, setValue, removeColumn, setOptions, reset };
}
