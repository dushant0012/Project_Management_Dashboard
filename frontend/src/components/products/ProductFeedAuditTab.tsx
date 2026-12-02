import ColorableTable from "../table/ColorableTable";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowUpDown,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
} from "lucide-react";

import { api } from "../../lib/api";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { PRODUCT_TABLE_HEADER_PILL, ProductTablePagination } from "../ProductTableChrome";
import { PRODUCT_FEED_AUDIT_COLUMNS, type ProductFeedAuditColumnKey, type ProductFeedAuditColumnLayout } from "./productFeedAuditColumns";
import PageSkeleton from "../ui/PageSkeleton";
import { SkTable } from "../ui/SkeletonPrimitives";

type AuditRow = Awaited<ReturnType<typeof api.getProductFeedAudit>>["rows"][number];
type AuditData = Awaited<ReturnType<typeof api.getProductFeedAudit>>;
type SortKey = "priority" | "audit_completion" | "result_error_found" | "audit_date";
type ColumnKey = ProductFeedAuditColumnKey;

const PAGE_SIZE = 50;
const COLUMNS = PRODUCT_FEED_AUDIT_COLUMNS;

const priorityOrder: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const NO_TOOLTIP_COLUMNS = new Set<ColumnKey>(["id", "main_category", "subcategory", "error_what_to_check", "priority", "audit_date"]);
const priorityClasses: Record<string, string> = {
  critical: "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-200",
  high: "border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-200",
  medium: "border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-200",
  low: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200",
};

type Props = {
  canRun: boolean;
  columnLayout: ProductFeedAuditColumnLayout;
};

function resultPrefix(value: string) {
  const normalized = value.trim().toUpperCase();
  return ["NOT CHECKED", "WARNING", "ERROR", "PASS"].find(prefix => normalized.startsWith(prefix)) || "NOT CHECKED";
}

function PriorityChip({ value }: { value: string }) {
  const className = priorityClasses[value.trim().toLowerCase()] || "border-dark-border bg-dark-bg3 text-dark-text2";
  return (
    <span className={`inline-flex rounded-md border px-2.5 py-1 text-[10px] font-bold uppercase ${className}`}>
      {value || "Unknown"}
    </span>
  );
}

function SourceCell({ value }: { value: string }) {
  const url = value.match(/https?:\/\/\S+/)?.[0];
  if (!url) return <span className="text-dark-text3">—</span>;
  return <a href={url} target="_blank" rel="noreferrer" className="line-clamp-2 break-all text-center text-blue-600 underline hover:text-blue-500">{url}</a>;
}

function AuditDate({ value }: { value: string }) {
  if (!value) return <span className="text-dark-text3">—</span>;
  const parsed = new Date(value);
  const label = Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString();
  return <span className="text-dark-text2">{label}</span>;
}

export default function ProductFeedAuditTab({ canRun, columnLayout }: Props) {
  const shownColumns = columnLayout.visibleColumns;
  const [data, setData] = useState<AuditData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [priority, setPriority] = useState("all");
  const [result, setResult] = useState("all");
  const [action, setAction] = useState<"start" | "terminate" | "">("");
  const [terminateOpen, setTerminateOpen] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [hoveredCell, setHoveredCell] = useState<{ value: string; left: number; top: number; above: boolean; arrow: number } | null>(null);
  const tooltipCloseTimer = useRef<number | null>(null);

  const load = useCallback(async (refresh = false, quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      setData(await api.getProductFeedAudit(refresh));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load Product Audit");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = data?.run;
  const runActive = run?.status === "starting" || run?.status === "running" || run?.status === "stopping";
  useEffect(() => {
    if (action) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true, true);
    }, runActive ? 5000 : 30000);
    return () => window.clearInterval(timer);
  }, [action, load, run?.id, runActive]);

  const startAudit = async () => {
    setAction("start");
    setError("");
    try {
      await api.startProductFeedAudit();
      await load(true, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start Viktor");
    } finally {
      setAction("");
    }
  };

  const terminateAudit = async () => {
    if (!run) return;
    setAction("terminate");
    setError("");
    try {
      await api.terminateProductFeedAudit(run.id);
      setTerminateOpen(false);
      await load(true, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to terminate Viktor");
    } finally {
      setAction("");
    }
  };

  const priorities = useMemo(
    () => Array.from(new Set((data?.rows || []).map(row => row.priority).filter(Boolean))),
    [data],
  );
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (data?.rows || []).filter(row => {
      if (priority !== "all" && row.priority !== priority) return false;
      if (result !== "all" && resultPrefix(row.result_error_found || "NOT CHECKED") !== result) return false;
      return !query || COLUMNS.some(column => String(row[column.key] || "").toLowerCase().includes(query));
    });
  }, [data, priority, result, search]);
  const sortedRows = useMemo(() => {
    if (!sortKey) return filteredRows;
    return [...filteredRows].sort((left, right) => {
      const a = String(left[sortKey] || "").toLowerCase();
      const b = String(right[sortKey] || "").toLowerCase();
      const comparison = sortKey === "priority"
        ? (priorityOrder[a] ?? 99) - (priorityOrder[b] ?? 99)
        : a.localeCompare(b, undefined, { numeric: true });
      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [filteredRows, sortDirection, sortKey]);
  const totalPages = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const rows = sortedRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useEffect(() => { setPage(1); }, [priority, result, search, sortDirection, sortKey]);

  useEffect(() => () => {
    if (tooltipCloseTimer.current !== null) window.clearTimeout(tooltipCloseTimer.current);
  }, []);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDirection(direction => direction === "asc" ? "desc" : "asc");
    else {
      setSortKey(key);
      setSortDirection("asc");
    }
  };

  const showCellTooltip = (value: string, element: HTMLTableCellElement, pointerX?: number) => {
    if (tooltipCloseTimer.current !== null) window.clearTimeout(tooltipCloseTimer.current);
    const box = element.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    const anchorX = pointerX ?? box.left + box.width / 2;
    const below = window.innerHeight - box.bottom - 16;
    const above = below < 180 && box.top - 16 > below;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, anchorX - width / 2));
    setHoveredCell({
      value,
      left,
      top: above ? box.top - 8 : box.bottom + 8,
      above,
      arrow: Math.min(width - 16, Math.max(16, anchorX - left)),
    });
  };

  const keepCellTooltipOpen = () => {
    if (tooltipCloseTimer.current !== null) window.clearTimeout(tooltipCloseTimer.current);
  };

  const closeCellTooltipSoon = () => {
    keepCellTooltipOpen();
    tooltipCloseTimer.current = window.setTimeout(() => setHoveredCell(null), 120);
  };

  const renderCell = (row: AuditRow, key: ColumnKey) => {
    const value = String(row[key] || "");
    switch (key) {
      case "priority": return <PriorityChip value={value} />;
      case "audit_completion":
      case "result_error_found":
      case "access_needed_remaining_verification":
        return <span className="line-clamp-2 text-center leading-relaxed text-dark-text2">{value || "—"}</span>;
      case "evidence_scope":
        return <span className={`line-clamp-2 text-center leading-relaxed ${value ? "text-dark-text2" : "text-dark-text3"}`}>{value || "No evidence yet"}</span>;
      case "recommended_fix_next_action":
        return <span className={`line-clamp-2 text-center leading-relaxed ${value ? "text-dark-text2" : "text-dark-text3"}`}>{value || "No action added"}</span>;
      case "source_report": return <SourceCell value={value} />;
      case "audit_date": return <AuditDate value={value} />;
      case "id":
        return <span className="font-bold text-indigo-700 dark:text-indigo-300">{value || "—"}</span>;
      case "main_category":
        return <span className="font-semibold text-dark-text">{value || "—"}</span>;
      default:
        return <span className="line-clamp-2 text-center leading-relaxed text-dark-text2">{value || "—"}</span>;
    }
  };

  if (loading && !data) {
    return (
      <PageSkeleton name="Product Audit" className="!h-auto !min-h-0">
        <SkTable
          rows={8}
          rowHeight={60}
          columns={shownColumns.map(column => ({
            key: column.key,
            label: column.label,
            kind: column.key === "source_report" ? "link" : "text",
            width: column.width,
          }))}
        />
      </PageSkeleton>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg2 px-4 py-2.5 shadow-sm">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-dark-text">Product Audit</h2>
            {data?.source_url && (
              <a href={data.source_url} target="_blank" rel="noreferrer" className="text-indigo-500 hover:text-indigo-400" title="Open Google Sheet">
                <ExternalLink size={13} />
              </a>
            )}
          </div>
          <p className="mt-0.5 text-[10px] text-dark-text3">Viktor follows columns A:H, writes results to J:P, and displays those Sheet rows here.</p>
          {run && (
              <p className="mt-0.5 truncate text-[10px] text-dark-text3" aria-live="polite" title={run.error || undefined}>
                Viktor: <span className="font-semibold capitalize text-indigo-500">{run.status}</span>
                {run.initial_pending > 0 && <> · processed {run.processed_count}/{run.initial_pending}</>}
                {run.provider_status && <> · provider {run.provider_status}</>}
                {run.error && <span className="text-red-500"> · {run.error}</span>}
              </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 text-[10px] text-dark-text3">
          <div className="mr-1 flex items-center gap-2 border-r border-dark-border pr-3">
            <span>{data?.summary.total || 0} checks</span>
            <span>{data?.summary.ERROR || 0} errors</span>
            <span>{data?.summary.WARNING || 0} warnings</span>
            <span>{data?.summary.pending || 0} pending</span>
          </div>
          {canRun && (
            <button
              type="button"
              onClick={() => void startAudit()}
              disabled={runActive || action !== "" || (data?.summary.pending || 0) === 0}
              className="btn-primary inline-flex h-8 items-center gap-2 px-3 text-xs"
              title={(data?.summary.pending || 0) === 0 ? "Every audit rule is completed" : undefined}
            >
              {action === "start" || runActive ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
              {(data?.summary.pending || 0) === 0 ? "Audit Complete" : runActive ? "Viktor Running" : run ? "Continue Viktor" : "Start Viktor"}
            </button>
          )}
          {canRun && runActive && (
            <button
              type="button"
              onClick={() => setTerminateOpen(true)}
              disabled={action !== "" || run?.status === "stopping"}
              className="btn-secondary inline-flex h-8 items-center gap-2 border-red-500/30 px-3 text-xs text-red-500"
            >
              {action === "terminate" ? <Loader2 size={12} className="animate-spin" /> : <Square size={11} />}
              Terminate
            </button>
          )}
          <button type="button" onClick={() => void load(true)} disabled={loading} className="btn-secondary inline-flex h-8 items-center gap-2 px-3 text-xs">
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            Refresh Sheet
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-3 text-xs text-red-500">
          <AlertTriangle size={14} /> {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="relative w-full sm:w-[420px]">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search audit rules and results…" className="input h-10 w-full pl-9 text-xs" />
        </label>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <select value={priority} onChange={event => setPriority(event.target.value)} className="input h-10 text-xs">
            <option value="all">All priorities</option>
            {priorities.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          <select value={result} onChange={event => setResult(event.target.value)} className="input h-10 text-xs">
            <option value="all">All results</option>
            <option value="PASS">PASS</option>
            <option value="WARNING">WARNING</option>
            <option value="ERROR">ERROR</option>
            <option value="NOT CHECKED">NOT CHECKED</option>
          </select>
          <span className="whitespace-nowrap text-[11px] text-dark-text3">Showing {sortedRows.length}</span>
        </div>
      </div>

      <div className="card flex max-h-[calc(100vh-230px)] flex-col overflow-hidden p-0">
        <div className="flex-1 overflow-auto">
          <ColorableTable id="ProductFeedAuditTab-1"><table
            className="min-w-full table-fixed border-collapse text-center text-xs"
            style={{ width: shownColumns.reduce((total, column) => total + column.width, 0) }}
          >
            <colgroup>{shownColumns.map(column => <col key={column.key} style={{ width: column.width }} />)}</colgroup>
            <thead className="sticky top-0 z-30 bg-dark-bg2">
              <tr>
                {shownColumns.map(column => (
                  <th key={column.key} className="border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center align-middle font-semibold">
                    {column.sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(column.key as SortKey)}
                        className={`${PRODUCT_TABLE_HEADER_PILL} cursor-pointer hover:bg-indigo-500/20`}
                        aria-label={`Sort by ${column.label}`}
                      >
                        {column.label}
                        <ArrowUpDown size={11} className={sortKey === column.key ? "text-indigo-600 dark:text-indigo-300" : "opacity-55"} />
                      </button>
                    ) : (
                      <span className={PRODUCT_TABLE_HEADER_PILL}>{column.label}</span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50 text-dark-text2">
              {rows.map(row => (
                <tr
                  key={row.id}
                  className="h-[60px] transition-colors hover:bg-dark-bg3/50"
                >
                  {shownColumns.map(column => {
                    const tooltipValue = String(row[column.key] || "").trim();
                    const showTooltip = !NO_TOOLTIP_COLUMNS.has(column.key) && tooltipValue !== "";
                    return (
                      <td
                        key={column.key}
                        tabIndex={showTooltip ? 0 : undefined}
                        onMouseEnter={showTooltip ? event => showCellTooltip(tooltipValue, event.currentTarget, event.clientX) : undefined}
                        onMouseLeave={showTooltip ? closeCellTooltipSoon : undefined}
                        onFocus={showTooltip ? event => showCellTooltip(tooltipValue, event.currentTarget) : undefined}
                        onBlur={showTooltip ? closeCellTooltipSoon : undefined}
                        className="px-2 py-2 text-center align-middle outline-none"
                      >
                        {renderCell(row, column.key)}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={shownColumns.length} className="px-4 py-12 text-center text-dark-text3">No audit rows match these filters.</td></tr>
              )}
            </tbody>
          </table></ColorableTable>
          {hoveredCell && typeof document !== "undefined" && createPortal(
            <div
              role="dialog"
              aria-label="Full audit cell text"
              onMouseEnter={keepCellTooltipOpen}
              onMouseLeave={closeCellTooltipSoon}
              onFocus={keepCellTooltipOpen}
              onBlur={closeCellTooltipSoon}
              className={`fixed z-[12000] w-[min(320px,calc(100vw-16px))] overflow-visible rounded-xl border border-slate-500 bg-white shadow-xl dark:border-dark-border2 dark:bg-dark-bg2 ${hoveredCell.above ? "-translate-y-full" : ""}`}
              style={{ left: hoveredCell.left, top: hoveredCell.top }}
            >
              <span
                aria-hidden="true"
                className={`absolute h-3 w-3 rotate-45 bg-white dark:bg-dark-bg2 ${hoveredCell.above ? "-bottom-1.5 border-b border-r border-slate-500 dark:border-dark-border2" : "-top-1.5 border-l border-t border-slate-500 dark:border-dark-border2"}`}
                style={{ left: hoveredCell.arrow - 6 }}
              />
              <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-xl p-3 text-left text-[11px] leading-relaxed text-slate-700 dark:text-dark-text">
                {hoveredCell.value}
              </div>
            </div>,
            document.body,
          )}
        </div>
        <ProductTablePagination
          page={currentPage}
          totalPages={totalPages}
          pageSize={PAGE_SIZE}
          totalCount={sortedRows.length}
          noun="audit rules"
          onPageChange={setPage}
        />
      </div>
      <ConfirmDialog
        open={terminateOpen}
        title="Terminate this Viktor audit run?"
        detail="Completed Google Sheet rows will be kept. Continue Viktor can resume the remaining rules later."
        confirmLabel="Terminate"
        cancelLabel="Keep running"
        busy={action === "terminate"}
        busyLabel="Terminating..."
        confirmVariant="solid"
        size="md"
        onConfirm={() => void terminateAudit()}
        onCancel={() => { if (action !== "terminate") setTerminateOpen(false); }}
      />
    </div>
  );
}
