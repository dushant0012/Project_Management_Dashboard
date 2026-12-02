import { ColumnVisibilityMenu } from "../table/ColumnVisibilityMenu";
import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, RefreshCw, Search, Table2 } from "lucide-react";
import { api } from "../../lib/api";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";

type SortDirection = "asc" | "desc";

const PAGE_SIZE = 30;

function parseSortableNumber(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const normalized = raw.replace(/[$,%\s,]/g, "");
  if (!normalized || !/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export default function TicketLogTable({
  days,
  dateFrom,
  dateTo,
  onLastUpdatedChange,
}: {
  days?: number;
  dateFrom?: string;
  dateTo?: string;
  onLastUpdatedChange?: (updatedAt: Date | null) => void;
}) {
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [page, setPage] = useState(1);
  const [forceKey, setForceKey] = useState(0);
  const [colDropdownOpen, setColDropdownOpen] = useState(false);
  const [hiddenCols, setHiddenCols] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("csTicketLog.hiddenCols");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem("csTicketLog.hiddenCols", JSON.stringify(hiddenCols));
  }, [hiddenCols]);
  const [data, setData] = useState<{ headers: string[]; rows: Record<string, string | number>[] } | null>(null);
  const [isFetching, setIsFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchData = async () => {
    setIsFetching(true);
    setError(null);
    try {
      const res = await api.csTicketLogSheet({
        days,
        date_from: dateFrom,
        date_to: dateTo,
      });
      setData(res);
      onLastUpdatedChange?.(new Date());
    } catch (err: any) {
      setError(err?.message || "Failed to load ticket log");
      onLastUpdatedChange?.(null);
    } finally {
      setIsFetching(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [forceKey, days, dateFrom, dateTo]);

  const headers = useMemo(() => (data?.headers || []).filter(h => h.toLowerCase() !== "timestamp"), [data?.headers]);
  const visibleHeaders = useMemo(() => headers.filter(h => !hiddenCols.includes(h)), [headers, hiddenCols]);
  const rows = data?.rows || [];

  const filteredRows = useMemo(() => {
    let filtered = rows;

    // Local Date Filtering
    if (filtered.length > 0) {
      const dateCol = headers.find(h => /date|time|timestamp|opened|created/i.test(h));
      if (dateCol && (days || (dateFrom && dateTo))) {
        const now = new Date();
        const cutoff = days ? new Date(now.getTime() - days * 24 * 60 * 60 * 1000) : null;
        const fromD = dateFrom ? new Date(dateFrom) : null;
        const toD = dateTo ? new Date(dateTo) : null;
        
        filtered = filtered.filter(row => {
          const val = row[dateCol];
          if (!val) return false;
          const d = new Date(String(val));
          if (isNaN(d.getTime())) return true;

          if (cutoff && d < cutoff) return false;
          if (fromD && d < fromD) return false;
          if (toD && d > toD) return false;
          return true;
        });
      }
    }

    const q = search.trim().toLowerCase();
    if (q) {
      filtered = filtered.filter((row) =>
        headers.some((header) => String(row[header] ?? "").toLowerCase().includes(q))
      );
    }
    return filtered;
  }, [headers, rows, search, days, dateFrom, dateTo]);

  const visibleRows = useMemo(() => {
    if (!sortKey) return filteredRows;

    return [...filteredRows].sort((a, b) => {
      const aValue = a[sortKey];
      const bValue = b[sortKey];
      const aNumber = parseSortableNumber(aValue);
      const bNumber = parseSortableNumber(bValue);
      const direction = sortDirection === "asc" ? 1 : -1;

      if (aNumber !== null && bNumber !== null) {
        return (aNumber - bNumber) * direction;
      }

      return String(aValue ?? "").localeCompare(String(bValue ?? ""), undefined, {
        numeric: true,
        sensitivity: "base",
      }) * direction;
    });
  }, [filteredRows, sortDirection, sortKey]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
  const paginatedRows = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return visibleRows.slice(start, start + PAGE_SIZE);
  }, [visibleRows, page]);

  useEffect(() => { setPage(1); }, [filteredRows]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [visibleRows, totalPages]);

  const handleSort = (header: string) => {
    if (sortKey === header) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(header);
    setSortDirection("asc");
  };

  const handleRefresh = () => {
    setForceKey((v) => v + 1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-300">
            <Table2 size={16} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-dark-text">Ticket Log</h3>
            <p className="mt-0.5 text-[11px] text-dark-text3">
              {visibleRows.length.toLocaleString()} of {rows.length.toLocaleString()} rows
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[260px]">
            <Search size={14} className="absolute left-3 top-2.5 text-dark-text3" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ticket log..."
              className="w-full rounded-lg border border-dark-border bg-dark-bg3 py-1.5 pl-9 pr-3 text-xs text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:border-indigo-500/50"
            />
          </div>
          <ColumnVisibilityMenu menu="sop-ticket-log" columns={headers.map(key => ({ key, label: key }))} isVisible={key => !hiddenCols.includes(key)} onToggle={key => setHiddenCols(prev => prev.includes(key) ? prev.filter(h => h !== key) : [...prev, key])} onReset={() => setHiddenCols([])} onShowAll={() => setHiddenCols([])} />
          <a
            href="https://docs.google.com/spreadsheets/d/1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E/edit?gid=1280757628#gid=1280757628"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
          >
            <ExternalLink size={12} />
            Open Sheet
          </a>
          <button
            onClick={handleRefresh}
            className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
           aria-busy={isFetching} disabled={isFetching}>
            <RefreshCw size={12} />
             {isFetching ? "Refreshing…" : "Refresh"} </button>
        </div>
      </div>

      {error && <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/20 bg-rose-500/5 p-5 text-sm text-dark-text2"><span>{error}</span><button type="button" className="btn-secondary" disabled={isFetching} onClick={() => void fetchData()}>Retry</button></div>}
      <PageLoadingBoundary skeletonKey="customer_service:ticket_log" tab="ticket_log" contentOnly scope="page" name="Customer Service ticket log" loading={!data && (isFetching || !error)} error={Boolean(error)} columns={visibleHeaders.map(header => ({ key: header, label: header, kind: "text" as const }))}>
      {error && !data ? (
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-8 text-center text-sm text-dark-text3">
          Ticket log unavailable.
        </div>
      ) : headers.length === 0 ? (
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-8 text-center text-sm text-dark-text3">
          No records found.
        </div>
      ) : (
        <div className="rounded-xl border border-dark-border bg-dark-bg2">
          <div className="max-h-[720px] overflow-auto">
            <ColorableTable id="TicketLogTable-1"><table className="w-full min-w-max border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                  {visibleHeaders.map((header) => (
                    <th
                      key={header}
                      onClick={() => handleSort(header)}
                      className="whitespace-nowrap px-2 py-2.5 font-semibold cursor-pointer select-none transition-colors hover:bg-dark-bg2/70 hover:text-dark-text"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span>{header}</span>
                        <span className={`text-[9px] ${sortKey === header ? "text-indigo-400" : "text-dark-text3"}`}>
                          {sortKey === header ? (sortDirection === "asc" ? "▲" : "▼") : "-"}
                        </span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paginatedRows.map((row, rowIdx) => (
                  <tr key={rowIdx} className="border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 h-10">
                    {visibleHeaders.map((header) => {
                      const rawVal = row[header] ?? "";
                      const val = String(rawVal);
                      const isLink = header.toLowerCase().includes("link") && val.startsWith("http");
                      const isDate = /date|time|timestamp|opened|created/i.test(header);

                      let displayVal = val;
                      if (isDate && val) {
                        const d = new Date(val);
                        if (!isNaN(d.getTime()) && val.match(/^\d{4}-\d{2}-\d{2}/)) {
                          const day = String(d.getDate()).padStart(2, '0');
                          const month = d.toLocaleString('default', { month: 'long' });
                          const year = d.getFullYear();
                          displayVal = `${month}-${day}-${year}`;
                        }
                      }

                      return (
                        <td key={header} className="max-w-[320px] whitespace-nowrap px-2 py-2 text-dark-text2">
                          {isLink ? (
                            <a href={val} target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline">
                              {val}
                            </a>
                          ) : (
                            <span className="block truncate" title={val}>
                              {displayVal || "-"}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-dark-border px-4 py-3">
              <span className="text-[11px] text-dark-text3">
                Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="tdo-pager-btn"
                >
                  Prev
                </button>
                {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
                  const startPage = Math.max(1, Math.min(page - 2, totalPages - 4));
                  const p = startPage + i;
                  if (p > totalPages) return null;
                  return (
                    <button
                      key={p}
                      onClick={() => setPage(p)}
                      className={`rounded-lg px-3 py-1 text-xs font-semibold transition-colors ${
                        p === page
                          ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                          : "text-dark-text2 hover:text-indigo-300 border border-transparent"
                      }`}
                    >
                      {p}
                    </button>
                  );
                })}
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="tdo-pager-btn"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      </PageLoadingBoundary>
    </div>
  );
}
