import { Children, Fragment, cloneElement, isValidElement, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { OrdersToolbar } from "../orders/OrdersToolbar";
import { FilterToolbar, PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins } from "../custom-pages/Filters";
import { createPortal } from "react-dom";
import { useTableControlsTarget, type TableToolbarControls } from "./TableControlsWorkspace";

type Props = ComponentPropsWithoutRef<"table"> & {
  pinScope: string;
  columns: { key: string; label: string }[];
  toolbarLabel?: string;
  toolbarTableId?: string;
  leadingKeys?: string[];
};

export function PinnableTable(props: Props) {
  return <ScopedPinnableTable key={props.pinScope} {...props} />;
}

function ScopedPinnableTable({ pinScope, columns, toolbarLabel, toolbarTableId, leadingKeys = [], children, className, ...props }: Props) {
  const pins = useTableColumnPins(`table:${pinScope}:pins`, pinScope, columns.filter(column => !leadingKeys.includes(column.key)));
  const columnKeys = columns.map(column => column.key);
  const renderRows = (nodes: ReactNode): ReactNode => Children.map(nodes, node => {
    if (!isValidElement<ComponentPropsWithoutRef<"tr">>(node)) return node;
    if (node.type === Fragment || node.type === "thead" || node.type === "tbody" || node.type === "tfoot") {
      return cloneElement(node, {}, renderRows(node.props.children));
    }
    if (node.type !== "tr") return node;
    const cells = Children.toArray(node.props.children);
    if (cells.length < columns.length || cells.some(cell => isValidElement<{ colSpan?: number }>(cell) && (cell.props.colSpan ?? 1) > 1)) return node;
    return <PinnedTableRow {...node.props} {...pins.rowProps} columnKeys={columnKeys} leadingKeys={leadingKeys} />;
  });

  const controls = useTableControlsTarget(pins.menuProps.columns.length || toolbarTableId ? pinScope : "", toolbarLabel || "Table");
  const toolbarControls: TableToolbarControls = {
    pinned: pins.menuProps.columns.length > 0 ? <PinnedColumnsDropdown {...pins.menuProps} /> : undefined,
    csvExport: toolbarTableId ? { tableIds: [toolbarTableId], filename: `${toolbarTableId}.csv` } : undefined,
  };
  const toolbar = controls.renderToolbar ? controls.renderToolbar(toolbarControls) :
    <FilterToolbar {...toolbarControls} meta={toolbarLabel && <span className="text-xs text-dark-text2">{toolbarLabel}</span>} />;
  return <>
    {(toolbarControls.pinned || toolbarControls.csvExport) && (
      !controls.standalone ? controls.selected && controls.target && createPortal(toolbar, controls.target) : <OrdersToolbar>{toolbar}</OrdersToolbar>
    )}
    <table {...props} className={`border-separate border-spacing-0 ${className || ""}`}>{renderRows(children)}</table>
  </>;
}
