import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ExternalLink, Filter, RefreshCw, Search, Table2 } from "lucide-react";
import { useGetConversionsLiveQuery } from "../../store/adsApi";

type SortDirection = "asc" | "desc";
type ViewMode = "summary" | "table";
type SourceKey = "meta" | "shopify" | "ga4";

function fmtDateTime(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

function parseSortableNumber(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const normalized = raw.replace(/[$,%\s,]/g, "");
  if (!normalized || !/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeHeader(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findHeader(headers: string[], candidates: string[]) {
  const normalizedCandidates = candidates.map(normalizeHeader);
  return headers.find((header) => normalizedCandidates.includes(normalizeHeader(header)));
}

interface ConversionSheetTabProps {
  start: string;
  end: string;
}

const PAGE_SIZE = 30;

export default function ConversionSheetTab({ start, end }: ConversionSheetTabProps) {
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [forceKey, setForceKey] = useState(0);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [viewMode, setViewMode] = useState<ViewMode>("summary");
  const [page, setPage] = useState(1);
  const [summarySortDir, setSummarySortDir] = useState<"asc" | "desc">("desc");
  const { data, isFetching, isError, error, refetch } = useGetConversionsLiveQuery({
    start,
    end,
    force: forceKey > 0 ? true : undefined,
  });

  const headers: string[] = data?.headers ?? [];
  const rows: Record<string, string>[] = data?.rows ?? [];
  const errorMessage = data?.error || (isError ? ((error as any)?.data?.detail || "Failed to load live conversions") : "");

  const sourceOptions = useMemo(() => {
    const sourceHeader = findHeader(headers, ["source_system", "source system", "sourceSystem"]);
    if (!sourceHeader) return ["all"];
    const unique = [...new Set(rows.map(r => r[sourceHeader]).filter(Boolean))] as string[];
    return ["all", ...unique.sort()];
  }, [headers, rows]);

  const filteredRows = useMemo(() => {
    const sourceHeader = findHeader(headers, ["source_system", "source system", "sourceSystem"]);
    let filtered = rows;
    if (sourceFilter !== "all" && sourceHeader) {
      filtered = filtered.filter(row => String(row[sourceHeader] ?? "").toLowerCase() === sourceFilter.toLowerCase());
    }
    const q = search.trim().toLowerCase();
    if (q) {
      filtered = filtered.filter((row) =>
        headers.some((header) => String(row[header] ?? "").toLowerCase().includes(q)),
      );
    }
    return filtered;
  }, [headers, rows, search, sourceFilter]);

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

  const summaryCards = useMemo(() => {
    const sourceHeader = findHeader(headers, ["source_system", "source system", "sourceSystem"]);
    const dateHeader = findHeader(headers, ["date"]);
    const displayHeaders = headers.filter((header) => header !== sourceHeader);
    const getRows = (source: SourceKey) => {
      const rows = filteredRows.filter((row) => String(sourceHeader ? row[sourceHeader] : "").trim().toLowerCase() === source);
      if (!dateHeader) return rows;
      return [...rows].sort((a, b) => {
        const dir = summarySortDir === "asc" ? 1 : -1;
        return String(a[dateHeader] ?? "").localeCompare(String(b[dateHeader] ?? "")) * dir;
      });
    };

    return [
      {
        key: "meta",
        title: "Meta",
        tone: "text-blue-300 border-blue-500/20 bg-blue-500/10",
        rows: getRows("meta"),
        headers: displayHeaders,
      },
      {
        key: "shopify",
        title: "Shopify",
        tone: "text-emerald-300 border-emerald-500/20 bg-emerald-500/10",
        rows: getRows("shopify"),
        headers: displayHeaders,
      },
      {
        key: "ga4",
        title: "GA4",
        tone: "text-amber-300 border-amber-500/20 bg-amber-500/10",
        rows: getRows("ga4"),
        headers: displayHeaders,
      },
    ];
  }, [filteredRows, headers, summarySortDir]);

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
    refetch();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-300">
            <Table2 size={16} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-dark-text">Live Conversions</h3>
            <p className="mt-0.5 text-[11px] text-dark-text3">
              {visibleRows.length.toLocaleString()} of {(data?.row_count ?? rows.length).toLocaleString()} rows
              {data?.last_updated ? ` · Updated ${fmtDateTime(data.last_updated)}` : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-0.5 text-xs">
            <button
              onClick={() => setViewMode("summary")}
              className={`rounded-md px-3 py-1 font-semibold transition-all ${
                viewMode === "summary" ? "bg-indigo-500/10 text-indigo-300" : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              Summary
            </button>
            <button
              onClick={() => setViewMode("table")}
              className={`rounded-md px-3 py-1 font-semibold transition-all ${
                viewMode === "table" ? "bg-indigo-500/10 text-indigo-300" : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              Table
            </button>
          </div>
          <div className="relative flex items-center">
            <Filter size={13} className="absolute left-3 text-dark-text3 pointer-events-none" />
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="w-36 appearance-none rounded-lg border border-dark-border bg-dark-bg3 py-1.5 pl-8 pr-7 text-xs font-semibold text-dark-text outline-none transition-colors cursor-pointer focus:border-indigo-500/50 hover:border-indigo-500/30"
            >
              {sourceOptions.map(opt => (
                <option key={opt} value={opt}>
                  {opt === "all" ? "All Sources" : opt}
                </option>
              ))}
            </select>
            <ChevronDown size={12} className="absolute right-2.5 text-dark-text3 pointer-events-none" />
          </div>
          <div className="relative min-w-[260px]">
            <Search size={14} className="absolute left-3 top-2.5 text-dark-text3" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search sheet rows..."
              className="w-full rounded-lg border border-dark-border bg-dark-bg3 py-1.5 pl-9 pr-3 text-xs text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:border-indigo-500/50"
            />
          </div>
          {data?.source_url && (
            <a
              href={data.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
            >
              <ExternalLink size={12} />
              Sheet
            </a>
          )}
          <button
            onClick={handleRefresh}
            className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
          >
            <RefreshCw size={12} className={isFetching ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>
      </div>

      {errorMessage ? (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-5 text-sm text-rose-300">
          {errorMessage}
        </div>
      ) : isFetching && !data ? (
        <div className="flex h-60 flex-col items-center justify-center rounded-xl border border-dark-border bg-dark-bg2 text-dark-text3">
          <RefreshCw className="mb-3 h-7 w-7 animate-spin text-indigo-400" />
          <span className="text-xs font-semibold">Loading live conversions...</span>
        </div>
      ) : headers.length === 0 ? (
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-8 text-center text-sm text-dark-text3">
          No conversions found for this date range.
        </div>
      ) : viewMode === "summary" ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {summaryCards.map((card) => (
            <div key={card.key} className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
              <div className="mb-4 flex items-center justify-between gap-3">
                <div className={`rounded-lg border px-3 py-1.5 text-xs font-extrabold uppercase tracking-widest ${card.tone}`}>
                  {card.title}
                </div>
                <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                  {card.rows.length} Rows
                </span>
              </div>
              {card.rows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-dark-border/60 bg-dark-bg3/20 px-4 py-8 text-center text-xs text-dark-text3">
                  No rows found for {card.title}.
                </div>
              ) : (
                <div className="max-h-[440px] overflow-auto rounded-xl border border-dark-border/40 bg-dark-bg3/20">
                  <table className="w-full min-w-max border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 z-10 bg-dark-bg3">
                      <tr className="border-b border-dark-border/40 text-[9px] uppercase tracking-wide text-dark-text3">
                        {card.headers.map((header) => {
                          const isDate = findHeader([header], ["date"]) === header;
                          return (
                            <th
                              key={header}
                              onClick={isDate ? () => setSummarySortDir(d => d === "asc" ? "desc" : "asc") : undefined}
                              className={`whitespace-nowrap px-3 py-2 font-extrabold ${isDate ? "cursor-pointer select-none hover:text-indigo-300 transition-colors" : ""}`}
                            >
                              <span className="inline-flex items-center gap-1">
                                <span>{header}</span>
                                {isDate && (
                                  <span className="text-[8px] text-indigo-400">
                                    {summarySortDir === "asc" ? "^" : "v"}
                                  </span>
                                )}
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {card.rows.map((row, rowIdx) => (
                        <tr key={rowIdx} className="border-b border-dark-border/20 transition-colors hover:bg-dark-bg2/60">
                          {card.headers.map((header) => (
                            <td key={header} className="max-w-[220px] whitespace-nowrap px-3 py-2 text-dark-text2">
                              <span className="block truncate" title={String(row[header] ?? "")}>
                                {String(row[header] ?? "") || "-"}
                              </span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dark-border bg-dark-bg2">
          <div className="max-h-[720px] overflow-auto">
            <table className="w-full min-w-max border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-dark-bg3">
                <tr className="border-b border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                  {headers.map((header) => (
                    <th
                      key={header}
                      onClick={() => handleSort(header)}
                      className="whitespace-nowrap px-3 py-2 font-extrabold cursor-pointer select-none transition-colors hover:bg-dark-bg2/70 hover:text-indigo-300"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span>{header}</span>
                        <span className={`text-[9px] ${sortKey === header ? "text-indigo-400" : "text-dark-text3"}`}>
                          {sortKey === header ? (sortDirection === "asc" ? "^" : "v") : "-"}
                        </span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paginatedRows.map((row, rowIdx) => (
                  <tr key={rowIdx} className="border-b border-dark-border/30 transition-colors hover:bg-dark-bg3/40">
                    {headers.map((header) => (
                      <td key={header} className="max-w-[320px] whitespace-nowrap px-3 py-2.5 text-dark-text2">
                        <span className="block truncate" title={String(row[header] ?? "")}>
                          {String(row[header] ?? "") || "-"}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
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
                  className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300 disabled:opacity-40 disabled:cursor-not-allowed"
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
                  className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
