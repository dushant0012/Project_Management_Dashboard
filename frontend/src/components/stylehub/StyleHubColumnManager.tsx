import { FiltersColumnsDropdown } from "../custom-pages/Filters";
import { useEffect, useRef, useState } from "react";

import { type HeaderTone } from "../ColumnPill";

import { DeleteColumnDialog } from "../DeleteColumnDialog";
import { loadUserColumns, moveColumnOrder, normalizeColumnOrder, saveUserColumns, toggleColumnVisibility, userColumnKey } from "../../lib/columnPrefs";

/** `removable` marks a team-added column; built-in columns can only be hidden. */
/** `locked` columns can be moved but never hidden. */
export interface StyleHubColumnDefinition { key: string; label: string; tone?: HeaderTone; pinned?: boolean; removable?: boolean; locked?: boolean }
/** `deleted` holds built-in columns this user removed; they stay restorable from the menu. */
interface Preferences { order: string[]; visibility: Record<string, boolean>; deleted: string[] }
const PREFS_KEY = "stylehub-columns-v1";
const EMPTY: Preferences = { order: [], visibility: {}, deleted: [] };
function loadPreferences(prefsKey = PREFS_KEY): Preferences {
  const saved = loadUserColumns<Preferences>(prefsKey, EMPTY);
  return { order: Array.isArray(saved?.order) ? saved.order.filter(key => typeof key === "string") : [],
    visibility: saved?.visibility && typeof saved.visibility === "object" && !Array.isArray(saved.visibility) ? saved.visibility : {},
    deleted: Array.isArray(saved?.deleted) ? saved.deleted.filter(key => typeof key === "string") : [] };
}

/** Per-user column order + visibility. `prefsKey` lets other dashboards reuse it. */
export function useStyleHubColumns<T extends StyleHubColumnDefinition>(columns: T[], prefsKey = PREFS_KEY) {
  const userKey = userColumnKey(prefsKey);
  const [state, setState] = useState(() => ({ userKey, preferences: loadPreferences(prefsKey) }));
  const preferences = state.userKey === userKey ? state.preferences : loadPreferences(prefsKey);
  useEffect(() => { if (state.userKey !== userKey) setState({ userKey, preferences: loadPreferences(prefsKey) }); }, [state.userKey, userKey]);
  const pinned = columns.filter(column => column.pinned).map(column => column.key);
  const fixed = columns.filter(column => column.pinned || column.locked).map(column => column.key);
  const keys = columns.map(column => column.key);
  const order = normalizeColumnOrder(keys, preferences.order, pinned);
  const isVisible = (key: string) => fixed.includes(key) || preferences.visibility[key] !== false;
  const deleted = preferences.deleted.filter(key => keys.includes(key) && !fixed.includes(key));
  const orderedColumns = order.filter(key => !deleted.includes(key)).map(key => columns.find(column => column.key === key)!).filter(Boolean);
  const update = (change: (previous: Preferences) => Preferences) => setState(previous => {
    const next = change(previous.userKey === userKey ? previous.preferences : loadPreferences(prefsKey));
    saveUserColumns(prefsKey, next);
    return { userKey, preferences: next };
  });
  return {
    orderedColumns, visibleColumns: orderedColumns.filter(column => isVisible(column.key)), isVisible,
    toggle: (key: string) => { if (!fixed.includes(key)) update(previous => ({ ...previous, visibility: toggleColumnVisibility(previous.visibility, keys.filter(field => !fixed.includes(field)), key) })); },
    move: (source: string, target: string) => update(previous => ({ ...previous, order: moveColumnOrder(normalizeColumnOrder(keys, previous.order, pinned), source, target, pinned) })),
    /** Replace the whole order (used by the shared header grip: drag to move, click two grips to swap). */
    setOrder: (next: string[]) => update(previous => ({ ...previous, order: normalizeColumnOrder(keys, next, pinned) })),
    reset: () => update(() => ({ order: keys, visibility: {}, deleted: [] })),
    deletedColumns: deleted.map(key => columns.find(column => column.key === key)!),
    remove: (key: string) => { if (!fixed.includes(key)) update(previous => ({ ...previous, deleted: previous.deleted.includes(key) ? previous.deleted : [...previous.deleted, key] })); },
    restore: (key: string) => update(previous => ({ ...previous, deleted: previous.deleted.filter(item => item !== key) })),
  };
}

export function StyleHubColumnManager({ columns, isVisible, onToggle, onMove, onReset, onDelete, onRemove, deletedColumns = [], onRestore }: {
  /** Built-in columns: trash removes the column for this user; it is listed under "Deleted columns" to restore. */
  onRemove?: (key: string) => void; deletedColumns?: StyleHubColumnDefinition[]; onRestore?: (key: string) => void;
  columns: StyleHubColumnDefinition[]; isVisible: (key: string) => boolean;
  onToggle: (key: string) => void; onMove: (source: string, target: string) => void; onReset: () => void;
  /** Deletes a removable column (it goes to Settings -> Recycle Bin). Rejects with the reason on failure. */
  onDelete?: (key: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [doomed, setDoomed] = useState<StyleHubColumnDefinition | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const confirmDelete = async () => {
    if (!doomed || !onDelete || deleting) return;
    setDeleting(true); setDeleteError("");
    try { await onDelete(doomed.key); setDoomed(null); }
    catch (reason) { setDeleteError(reason instanceof Error ? reason.message : "Unable to delete column"); }
    finally { setDeleting(false); }
  };
  const [dragging, setDragging] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  return <>
    <FiltersColumnsDropdown config={{
      columns: columns.map(column => column.key), columnLabel: key => [...columns, ...deletedColumns].find(column => column.key === key)?.label || key,
      visibleColumns: columns.filter(column => isVisible(column.key)).map(column => column.key),
      lockedColumns: columns.filter(column => column.pinned || column.locked).map(column => column.key),
      onToggleColumn: onToggle, onReset, onReorder: onMove,
      onShowAll: () => columns.forEach(column => { if (!column.pinned && !column.locked && !isVisible(column.key)) onToggle(column.key); }),
      canDeleteColumn: key => { const column = columns.find(column => column.key === key); return Boolean(column && !column.pinned && !column.locked && (column.removable && onDelete || onRemove)); },
      onDeleteColumn: key => { const column = columns.find(column => column.key === key); if (column?.removable && onDelete) { setDeleteError(""); setDoomed(column); } else onRemove?.(key); },
      deletedColumns: deletedColumns.map(column => column.key), onRestoreColumn: onRestore,
    }} />
    <DeleteColumnDialog open={Boolean(doomed)} label={doomed?.label || ""} surface="the Pic Bank sheet" restorable error={deleteError} busy={deleting}
      onConfirm={() => { void confirmDelete(); }} onCancel={() => { if (!deleting) setDoomed(null); }} />
  </>;
}
