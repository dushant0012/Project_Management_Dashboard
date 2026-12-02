import { Children, Fragment, cloneElement, createContext, isValidElement, useContext, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FiltersColumnsDropdown, PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins } from "../custom-pages/Filters";
import { useStyleHubColumns } from "../stylehub/StyleHubColumnManager";
import { useTableControlsTarget } from "../table/TableControlsWorkspace";

export const AdsTableToolbarTarget = createContext<{ target: HTMLDivElement | null; canConfigure: boolean } | null>(null);

export function AdsTableToolbar({ children }: { children: ReactNode }) {
  const toolbar = useContext(AdsTableToolbarTarget);
  return toolbar?.canConfigure && toolbar.target ? createPortal(children, toolbar.target) : null;
}

type LayoutProps = {
  tableId: string;
  headers: readonly string[];
  toolbarLabel?: string;
};

const AdsTableLayoutContext = createContext<ReturnType<typeof useTableColumnPins>["rowProps"] & { visibleKeys: string[] } | null>(null);

export function AdsTableLayout({ tableId, headers, toolbarLabel, children }: LayoutProps & { children: ReactNode }) {
  const canConfigure = useContext(AdsTableToolbarTarget)?.canConfigure === true;
  const controls = useTableControlsTarget(canConfigure && headers.length > 0 ? tableId : "", toolbarLabel || "Table");
  const columns = useStyleHubColumns(headers.map(label => ({ key: label, label })), `ads.${tableId}.columns`);
  const visibleColumns = canConfigure ? columns.visibleColumns : headers.map(label => ({ key: label, label }));
  const pins = useTableColumnPins(`ads.${tableId}.pins`, tableId, visibleColumns);
  const visibleKeys = pins.rowProps.columnKeys;
  const rowProps = { ...pins.rowProps, columnKeys: [...headers], visibleKeys, pinned: canConfigure ? pins.rowProps.pinned : [] };

  return <>
    {controls.selected && headers.length > 0 && <AdsTableToolbar>
      <div className="flex flex-wrap items-center gap-1.5">
        {controls.standalone && toolbarLabel && <span className="text-xs font-medium text-dark-text2">{toolbarLabel}</span>}
        <PinnedColumnsDropdown {...pins.menuProps} />
        <FiltersColumnsDropdown config={{
          columns: columns.orderedColumns.map(column => column.label),
          visibleColumns: visibleKeys,
          lockedColumns: visibleKeys.length === 1 ? visibleKeys : [],
          onToggleColumn: columns.toggle,
          onShowAll: () => columns.orderedColumns.forEach(column => {
            if (!columns.isVisible(column.key)) columns.toggle(column.key);
          }),
          onReset: columns.reset,
          onReorder: columns.move,
        }} />
      </div>
    </AdsTableToolbar>}
    <AdsTableLayoutContext.Provider value={rowProps}>{children}</AdsTableLayoutContext.Provider>
  </>;
}

export function AdsTableView({ children, className, ...props }: ComponentPropsWithoutRef<"table">) {
  const rowProps = useContext(AdsTableLayoutContext);
  const renderRows = (nodes: ReactNode): ReactNode => Children.map(nodes, node => {
    if (!rowProps || !isValidElement<ComponentPropsWithoutRef<"tr">>(node)) return node;
    if (node.type === Fragment || node.type === "thead" || node.type === "tbody") {
      return cloneElement(node, {}, renderRows(node.props.children));
    }
    if (node.type !== "tr") return node;
    const cells = Children.toArray(node.props.children);
    if (cells.length === rowProps.columnKeys.length) return <PinnedTableRow {...node.props} {...rowProps} />;
    if (cells.length === 1 && isValidElement<{ colSpan?: number }>(cells[0]) && cells[0].props.colSpan === rowProps.columnKeys.length) {
      return cloneElement(node, {}, cloneElement(cells[0], { colSpan: rowProps.visibleKeys.length }));
    }
    return node;
  });

  return <table {...props} className={`border-separate border-spacing-0 ${className || ""}`}>{renderRows(children)}</table>;
}

export default function AdsTable({ tableId, headers, toolbarLabel, ...props }: LayoutProps & ComponentPropsWithoutRef<"table">) {
  return <AdsTableLayout tableId={tableId} headers={headers} toolbarLabel={toolbarLabel}>
    <AdsTableView {...props} />
  </AdsTableLayout>;
}
