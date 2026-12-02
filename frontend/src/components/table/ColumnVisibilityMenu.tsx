import { FiltersColumnsDropdown, type ColumnOverride, type FiltersColumnsConfig } from "../custom-pages/Filters";
import { PanelColumnControls } from "../panelColumns/PanelColumnControls";
import { useDeletedColumns } from "../ColumnTrash";
import type { ReactNode } from "react";

/** Adapt existing keyed column preferences to the Products Columns manager. */
export function ColumnVisibilityMenu<K extends string>({ columns, isVisible, onToggle, onReset, onShowAll, onReorder, disabled, menu, extraControls, withCustomColumns = false, columnOverrides, onUpdateOverride }: {
  withCustomColumns?: boolean;
  /** Optional emoji/colour per column, for a page that applies them to its own table. Without it the menu offers none. */
  columnOverrides?: Partial<Record<K, ColumnOverride>>;
  onUpdateOverride?: (key: K, patch: { emoji?: string | null; color?: string | null }) => void;
  extraControls?: ReactNode;
  columns: readonly { key: K; label: string; locked?: boolean }[];
  isVisible: (key: K) => boolean;
  onToggle: (key: K) => void;
  onReset?: () => void;
  onShowAll?: () => void;
  onReorder?: (source: K, target: K) => void;
  disabled?: boolean;
  menu: string;
}) {
  const visible = columns.filter(column => isVisible(column.key)).map(column => column.key);
  const recycle = useDeletedColumns(menu, visible);
  const find = (key: string) => columns.find(column => column.key === key)!;
  const config: FiltersColumnsConfig = {
    columns: columns.filter(column => !recycle.deleted.includes(column.key)).map(column => column.key),
    visibleColumns: columns.filter(column => isVisible(column.key)).map(column => column.key),
    lockedColumns: columns.filter(column => column.locked).map(column => column.key),
    columnLabel: key => find(key)?.label || key,
    disabled,
    extraControls,
    onToggleColumn: name => onToggle(find(name).key),
    onReset,
    onShowAll: onShowAll || (() => columns.forEach(column => { if (!column.locked && !isVisible(column.key)) onToggle(column.key); })),
    onReorder: onReorder ? (from, to) => onReorder(find(from).key, find(to).key) : undefined,
    canDeleteColumn: name => !find(name).locked,
    onDeleteColumn: name => { const column = find(name); if (isVisible(column.key)) onToggle(column.key); recycle.remove(column.key); },
    deletedColumns: columns.filter(column => recycle.deleted.includes(column.key)).map(column => column.key),
    onRestoreColumn: name => { const column = find(name); recycle.restore(column.key); if (!isVisible(column.key)) onToggle(column.key); },
    ...(onUpdateOverride ? {
      columnOverrides: Object.fromEntries(columns.map(column => [column.key, columnOverrides?.[column.key] || {}])),
      onUpdateOverride: (name: string, patch: { emoji?: string | null; color?: string | null }) => onUpdateOverride(find(name).key, patch),
    } : {}),
  };
  return withCustomColumns ? <PanelColumnControls.MasterToolbar native={config} /> : <FiltersColumnsDropdown config={config} />;
}
