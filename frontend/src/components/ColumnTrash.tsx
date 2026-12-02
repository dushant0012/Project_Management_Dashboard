import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import { loadUserColumns, saveUserColumns, userColumnKey } from "../lib/columnPrefs";

/* Delete for built-in columns in the hand-written Columns menus.
   A built-in column cannot really be destroyed, so "delete" hides it through the menu's own
   toggle and parks it under "Deleted columns" (per user, the way the Products menu does) until
   it is restored there or the menu is reset. Custom columns keep their own real delete. */
const listeners = new Set<() => void>();
const targets = new Map<string, HTMLElement>();
const cache = new Map<string, string[]>();
let version = 0;
const emit = () => { version += 1; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getVersion = () => version;
const prefs = (menu: string) => `deleted-columns:${menu}`;

function deletedIn(menu: string): string[] {
  const key = userColumnKey(prefs(menu));
  let list = cache.get(key);
  if (!list) {
    const saved = loadUserColumns<unknown>(prefs(menu), []);
    list = Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string") : [];
    cache.set(key, list);
  }
  return list;
}

function setDeleted(menu: string, next: string[]) {
  cache.set(userColumnKey(prefs(menu)), next);
  saveUserColumns(prefs(menu), next);
  emit();
}

const without = (menu: string, column: string) => deletedIn(menu).filter(key => key !== column);
/** The shared Columns menu uses the same saved recycle list as legacy menus. */
export function useDeletedColumns(menu: string, visible: string[]) {
  useSyncExternalStore(subscribe, getVersion);
  const visibleKey = JSON.stringify(visible);
  useEffect(() => {
    const previous = deletedIn(menu);
    const next = previous.filter(key => !visible.includes(key));
    if (next.length !== previous.length) setDeleted(menu, next);
  }, [menu, visibleKey]);
  return {
    deleted: deletedIn(menu).filter(key => !visible.includes(key)),
    remove: (key: string) => setDeleted(menu, [...without(menu, key), key]),
    restore: (key: string) => setDeleted(menu, without(menu, key)),
  };
}
const RESTORE = "shrink-0 cursor-pointer rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 transition-colors duration-150 hover:bg-emerald-500/20 dark:text-emerald-300";

/** Trash button for one row of a Columns menu. Put it as a direct child of the row, after the toggle. */
export function ColumnTrash({ menu, column, label, visible, onToggle, locked = false }: {
  /** Stable id of the menu; also the key the deleted list is saved under. */
  menu: string; column: string; label: string; visible: boolean;
  /** The menu's own show/hide toggle for this column. */
  onToggle: () => void;
  /** Columns that can never be hidden get an empty slot so the rows stay aligned. */
  locked?: boolean;
}) {
  useSyncExternalStore(subscribe, getVersion);
  const deleted = !locked && !visible && deletedIn(menu).includes(column);
  // Anything that shows the column again (Reset, Show all, a page that does not save hidden columns) un-deletes it.
  useEffect(() => { if (visible && deletedIn(menu).includes(column)) setDeleted(menu, without(menu, column)); }, [visible, menu, column]);

  if (locked) return <span aria-hidden className="order-last h-6 w-6 shrink-0" />;
  if (!deleted) return (
    <button type="button" aria-label={`Delete ${label} column`} title="Delete column (restore it from this menu)"
      onClick={event => { event.preventDefault(); event.stopPropagation(); if (visible) onToggle(); setDeleted(menu, [...without(menu, column), column]); }}
      className="order-last grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-rose-500/10 hover:text-rose-600 focus-visible:ring-2 focus-visible:ring-rose-500 dark:hover:text-rose-400">
      <Trash2 size={13} />
    </button>
  );
  const restore = (
    <button type="button" className={RESTORE}
      onClick={event => { event.preventDefault(); event.stopPropagation(); setDeleted(menu, without(menu, column)); onToggle(); }}>
      Restore
    </button>
  );
  const target = targets.get(menu);
  // With a <DeletedColumns> in the menu the row moves down there; without one it stays in place showing Restore.
  return target
    ? <><span hidden data-column-deleted="moved" />{createPortal(<div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-dark-text2"><span className="min-w-0 truncate">{label}</span>{restore}</div>, target)}</>
    : <span data-column-deleted="inline" className="order-last ml-auto">{restore}</span>;
}

/** The "Deleted columns" section. Put it once, after the list of rows. It stays hidden while empty. */
export function DeletedColumns({ menu }: { menu: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    targets.set(menu, node);
    emit();
    return () => { if (targets.get(menu) === node) targets.delete(menu); emit(); };
  }, [menu]);
  return <div ref={ref} className="tdo-deleted-columns" />;
}
