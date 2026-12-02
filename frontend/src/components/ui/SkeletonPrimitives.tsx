import { type CSSProperties, type ReactNode } from "react";
import { Search } from "lucide-react";
import { SkeletonCell, type SkeletonColumn } from "./PageSkeleton";
import { CONNECTION_SHEETS_ENABLED } from "../../lib/connectionSheets";

interface ShapeProps {
  width?: CSSProperties["width"];
  height?: CSSProperties["height"];
  className?: string;
  style?: CSSProperties;
}

// The header pill used by ProductsPage; supplied columns retain their own widths.
const HEADER_PILL = "inline-flex max-w-full items-center justify-center gap-1 whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-100/85";

export function SkBlock({ width, height = 12, className = "", style }: ShapeProps) {
  return <span aria-hidden="true" className={`tdo-skeleton-block ${className}`} style={{ width, height, ...style }} />;
}

export function SkTitle({ width = 180, height = 22, subtitleWidth, className = "", style }: ShapeProps & { subtitleWidth?: CSSProperties["width"] }) {
  return <div className={`flex min-w-0 flex-col gap-2 ${className}`} style={style}><SkBlock width={width} height={height} />{subtitleWidth && <SkBlock width={subtitleWidth} height={10} />}</div>;
}

export function SkButton({ width = 88, height = 32, ...props }: ShapeProps) {
  return <SkBlock width={width} height={height} {...props} />;
}

export function SkInput({ width = 260, height = 34, className = "", style }: ShapeProps) {
  return <div className={`tdo-skeleton-search ${className}`} style={{ width, height, ...style }}><Search size={13} /><SkBlock width="60%" height={8} /></div>;
}

export function SkTabs({ widths, labels, className = "", style }: { widths?: number[]; labels?: string[]; className?: string; style?: CSSProperties }) {
  const visibleLabels = labels?.filter(label => CONNECTION_SHEETS_ENABLED || label !== "Connection Sheet");
  return <div className={`flex flex-wrap items-center gap-2 ${className}`} style={style}>{(visibleLabels || widths || []).map((value, index) => <span key={index} className="tdo-skeleton-heading" style={{ minWidth: typeof value === "number" ? value : undefined }}>{typeof value === "string" ? value : <SkBlock width="75%" height={9} />}</span>)}</div>;
}

export function SkKpiTile({ width, height = 100, labelWidth = "52%", valueWidth = "38%", className = "", style }: ShapeProps & { labelWidth?: CSSProperties["width"]; valueWidth?: CSSProperties["width"] }) {
  const compact = typeof height === "number" && height < 85;
  const valueHeight = typeof height === "number" ? Math.min(25, Math.max(14, height / 4)) : 25;
  return <div className={`tdo-skeleton-panel ${className}`} style={{ width, height, padding: compact ? 8 : 12, gap: compact ? 4 : 8, justifyContent: "space-between", ...style }}><SkBlock width={labelWidth} height={10} /><SkBlock width={valueWidth} height={valueHeight} /><SkBlock width="65%" height={7} /></div>;
}

export function SkTable({ columns, rows = 12, rowHeight = 44, headerHeight = 44, headerPills = false, checkbox = false, checkboxWidth = 44, className = "", style }: { columns: SkeletonColumn[]; rows?: number; rowHeight?: number; headerHeight?: number; headerPills?: boolean; checkbox?: boolean; checkboxWidth?: number; className?: string; style?: CSSProperties }) {
  const allPixelWidths = columns.every(column => typeof column.width !== "string");
  const width = allPixelWidths ? columns.reduce((total, column) => total + (Number(column.width) || 180), checkbox ? checkboxWidth : 0) : undefined;
  return <div className={`tdo-skeleton-table-wrap ${className}`} style={style}>
    <table className="tdo-skeleton-table" style={{ minWidth: width }}>
      <colgroup>{checkbox && <col style={{ width: checkboxWidth }} />}{columns.map(column => <col key={column.key} style={{ width: column.width || 180 }} />)}</colgroup>
      <thead><tr>{checkbox && <th style={{ height: headerHeight }}><span className="tdo-skeleton-checkbox" /></th>}{columns.map(column => <th key={column.key} style={{ height: headerHeight }}><span className={headerPills ? HEADER_PILL : "text-xs font-semibold text-dark-text2"} title={column.label}>{column.label || <SkBlock width={70} height={9} />}</span></th>)}</tr></thead>
      <tbody>{Array.from({ length: rows }, (_, row) => <tr key={row} className="tdo-skeleton-row" style={{ height: rowHeight, "--skeleton-row": Math.min(row, 11) } as CSSProperties}>{checkbox && <td><span className="tdo-skeleton-checkbox" /></td>}{columns.map(column => <td key={column.key}><SkeletonCell kind={column.kind} seed={`${row}:${column.key}`} tinted={column.tinted} /></td>)}</tr>)}</tbody>
    </table>
  </div>;
}

export function SkCardGrid({ count = 6, columns = 3, cardHeight = 180, children, className = "", style }: { count?: number; columns?: number; cardHeight?: number; children?: ReactNode; className?: string; style?: CSSProperties }) {
  const compact = cardHeight < 140;
  return <div className={`tdo-sk-card-grid ${className}`} style={{ "--sk-grid-columns": columns, ...style } as CSSProperties}>{children || Array.from({ length: count }, (_, index) => <div key={index} className="tdo-skeleton-panel tdo-skeleton-row" style={{
    ...(compact ? { height: cardHeight, boxSizing: "border-box", padding: cardHeight < 64 ? 6 : 10, gap: 6, justifyContent: "center" } : { minHeight: cardHeight }),
    "--skeleton-row": Math.min(index, 11),
  } as CSSProperties & Record<"--skeleton-row", number>}>{compact ? <><SkBlock width="52%" height={8} /><SkBlock width="76%" height={cardHeight < 64 ? 12 : 18} /></> : <><SkBlock width="65%" height={15} /><SkBlock height={Math.max(32, cardHeight - 90)} /><SkeletonCell seed={index} /></>}</div>)}</div>;
}

export function SkChart({ height = 220, width = "100%", type = "line", className = "", style }: ShapeProps & { type?: "line" | "bar" }) {
  return <div className={`tdo-sk-chart ${className}`} style={{ height, width, ...style }}><SkBlock width={110} height={10} /><div className="tdo-sk-chart-plot">{type === "bar" ? [42, 65, 52, 78, 60, 88, 72, 58].map((value, index) => <SkBlock key={index} height={`${value}%`} className="flex-1" />) : <div className="flex w-full flex-col justify-between self-stretch py-4">{[0, 1, 2, 3].map(index => <SkBlock key={index} height={1} className="!border-0" />)}</div>}</div><div className="flex justify-between">{[0, 1, 2, 3, 4].map(index => <SkBlock key={index} width={28} height={5} />)}</div></div>;
}

export function SkSplitPanel({ sidebarWidth = 280, sidebar, children, className = "", style }: { sidebarWidth?: CSSProperties["width"]; sidebar: ReactNode; children: ReactNode; className?: string; style?: CSSProperties }) {
  return <div className={`tdo-sk-split ${className}`} style={{ "--sk-sidebar-width": typeof sidebarWidth === "number" ? `${sidebarWidth}px` : sidebarWidth, ...style } as CSSProperties}><div className="min-w-0 border-r border-dark-border">{sidebar}</div><div className="min-w-0">{children}</div></div>;
}
