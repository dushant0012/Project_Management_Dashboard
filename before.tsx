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


function toNumber(value: unknown) {
  return parseSortableNumber(value) ?? 0;
}

function fmtMoney(value: number) {
  return `$${value.toLocaleString(undefined, { maximumFractionDigits: value >= 100 ? 0 : 2 })}`;
}

function fmtWhole(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

function fmtDecimal(value: number) {
  return Number.isFinite(value) ? value.toFixed(2) : "-";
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
const NON_META_METRIC_HEADERS = new Set(["spend", "roas", "cpa"]);

function summaryHeadersForSource(
  headers: string[],
  source: SourceKey,
) {
  const hasMediumHeader = headers.some((header) => normalizeHeader(header) === "medium");
  const headersWithMedium = headers.flatMap((header) => (
    normalizeHeader(header) === "source" && !hasMediumHeader
      ? [header, "medium"]
      : [header]
  ));

  return headersWithMedium.filter((header) => {
    const normalized = normalizeHeader(header);

    // The Date column is intentionally hidden only in the Summary cards.
    // Its API field and all date-range filtering remain in place for the
    // dashboard-level date filter and the summary's internal ordering.
    if (normalized === "date") return false;

    if (normalized === "sourcesystem") return false;
    if ((source === "shopify" || source === "ga4") && NON_META_METRIC_HEADERS.has(normalized)) {
      return false;
    }
    return true;
  });
}

export default function ConversionSheetTab({ start, end }: ConversionSheetTabProps) {
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [mediumFilter, setMediumFilter] = useState("all");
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


  const paidKpis = useMemo(() => {
    const sourceHeader = findHeader(headers, ["source_system", "source system", "sourceSystem"]);
    const attributionSourceHeader = findHeader(headers, ["source"]);
    const mediumHeader = findHeader(headers, ["medium"]);
    const spendHeader = findHeader(headers, ["spend", "amount spent", "amount_spent"]);
    const purchasesHeader = findHeader(headers, ["purchases", "purchase", "conversions", "conversions purchases"]);
    const ordersHeader = findHeader(headers, ["orders", "order", "orders_count", "order_count", "shopify orders"]);
    const valueHeader = findHeader(headers, ["purchase_value", "purchase value", "purchasevalue", "conversion value", "conversion_value", "revenue", "total revenue", "sales"]);

    const rowsFor = (source: SourceKey) => rows.filter((row) => {
      const sourceValue = String(sourceHeader ? row[sourceHeader] : "").trim().toLowerCase();
      const mediumValue = String(mediumHeader ? row[mediumHeader] : "").trim().toLowerCase();
      return sourceValue === source && mediumValue === "paid";
    });

    const build = (source: SourceKey) => {
      const paidRows = rowsFor(source);
      const spend = spendHeader ? paidRows.reduce((sum, row) => sum + toNumber(row[spendHeader]), 0) : 0;
      const purchases = purchasesHeader ? paidRows.reduce((sum, row) => sum + toNumber(row[purchasesHeader]), 0) : 0;
      const orders = ordersHeader ? paidRows.reduce((sum, row) => sum + toNumber(row[ordersHeader]), 0) : 0;
      const purchaseValue = valueHeader ? paidRows.reduce((sum, row) => sum + toNumber(row[valueHeader]), 0) : 0;
      const conversionCount = purchases || orders;
      const sourceBreakdown = [...paidRows.reduce((map, row) => {
        const sourceName = String(attributionSourceHeader ? row[attributionSourceHeader] : "Unknown").trim() || "Unknown";
        const existing = map.get(sourceName) || { source: sourceName, purchases: 0, orders: 0, purchaseValue: 0, rows: 0 };
        existing.rows += 1;
        existing.purchases += purchasesHeader ? toNumber(row[purchasesHeader]) : 0;
        existing.orders += ordersHeader ? toNumber(row[ordersHeader]) : 0;
        existing.purchaseValue += valueHeader ? toNumber(row[valueHeader]) : 0;
        map.set(sourceName, existing);
        return map;
      }, new Map<string, { source: string; purchases: number; orders: number; purchaseValue: number; rows: number }>()).values()]
        .sort((a, b) => ((b.purchases || b.orders) - (a.purchases || a.orders)) || b.purchaseValue - a.purchaseValue)
        .slice(0, 6);
      return {
        source,
        rows: paidRows.length,
        spend,
        purchases,
        orders,
        purchaseValue,
        roas: spend > 0 ? purchaseValue / spend : null,
        cpa: spend > 0 && conversionCount > 0 ? spend / conversionCount : null,
        sourceBreakdown,
      };
    };

    return {
      meta: build("meta"),
      shopify: build("shopify"),
      ga4: build("ga4"),
    };
  }, [headers, rows]);

  const sourceOptions = useMemo(() => {
    const sourceHeader = findHeader(headers, ["source_system", "source system", "sourceSystem"]);
    if (!sourceHeader) return ["all"];
    const unique = [...new Set(rows.map(r => r[sourceHeader]).filter(Boolean))] as string[];
    return ["all", ...unique.sort()];
  }, [headers, rows]);

  const filteredRows = useMemo(() => {
    const sourceHeader = findHeader(headers, ["source_system", "source system", "sourceSystem"]);
    const mediumHeader = findHeader(headers, ["medium"]);
    let filtered = rows;
    if (sourceFilter !== "all" && sourceHeader) {
      filtered = filtered.filter(row => String(row[sourceHeader] ?? "").toLowerCase() === sourceFilter.toLowerCase());
    }
    if (mediumFilter !== "all" && mediumHeader) {
      filtered = filtered.filter(row => String(row[mediumHeader] ?? "").toLowerCase() === mediumFilter);
    }
    const q = search.trim().toLowerCase();
    if (q) {
      filtered = filtered.filter((row) =>
        headers.some((header) => String(row[header] ?? "").toLowerCase().includes(q)),
      );
    }
    return filtered;
  }, [headers, rows, search, sourceFilter, mediumFilter]);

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
        headers: summaryHeadersForSource(headers, "meta"),
      },
      {
        key: "shopify",
        title: "Shopify",
        tone: "text-emerald-300 border-emerald-500/20 bg-emerald-500/10",
        rows: getRows("shopify"),
        headers: summaryHeadersForSource(headers, "shopify"),
      },
      {
        key: "ga4",
        title: "GA4",
        tone: "text-amber-300 border-amber-500/20 bg-amber-500/10",
        rows: getRows("ga4"),
        headers: summaryHeadersForSource(headers, "ga4"),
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
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
            {[
              {
                title: "Meta Paid",
                tone: "border-blue-500/25 bg-blue-500/10 text-blue-200",
                kpi: paidKpis.meta,
                fields: [
                  ["Spend", fmtMoney(paidKpis.meta.spend)],
                  ["Purchases", fmtWhole(paidKpis.meta.purchases)],
                  ["Orders", fmtWhole(paidKpis.meta.orders)],
                  ["Purchase Value", fmtMoney(paidKpis.meta.purchaseValue)],
                  ["ROAS", paidKpis.meta.roas == null ? "-" : fmtDecimal(paidKpis.meta.roas)],
                  ["CPA", paidKpis.meta.cpa == null ? "-" : fmtMoney(paidKpis.meta.cpa)],
                ],
              },
              {
                title: "Shopify Paid",
                tone: "border-emerald-500/25 bg-emerald-500/10 text-emerald-200",
                kpi: paidKpis.shopify,
                showSources: true,
                fields: [
                  ["Purchases", fmtWhole(paidKpis.shopify.purchases)],
                  ["Orders", fmtWhole(paidKpis.shopify.orders)],
                  ["Purchase Value", fmtMoney(paidKpis.shopify.purchaseValue)],
                ],
              },
              {
                title: "GA4 Paid",
                tone: "border-amber-500/25 bg-amber-500/10 text-amber-200",
                kpi: paidKpis.ga4,
                showSources: true,
                fields: [
                  ["Purchases", fmtWhole(paidKpis.ga4.purchases)],
                  ["Orders", fmtWhole(paidKpis.ga4.orders)],
                  ["Purchase Value", fmtMoney(paidKpis.ga4.purchaseValue)],
                ],
              },
            ].map((card) => (
              <div key={card.title} className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div className={`rounded-lg border px-3 py-1.5 text-xs font-extrabold uppercase tracking-widest ${card.tone}`}>
                    {card.title}
                  </div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                    {card.kpi.rows} Paid Rows
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 2xl:grid-cols-3">
                  {card.fields.map(([label, value]) => (
                    <div key={label} className="rounded-lg border border-dark-border/70 bg-dark-bg3 px-3 py-2">
                      <div className="text-[9px] font-bold uppercase tracking-wide text-dark-text3">{label}</div>
                      <div className="mt-1 truncate text-sm font-extrabold text-dark-text" title={value}>{value}</div>
                    </div>
                  ))}
                </div>
                {card.showSources && (
                  <div className="mt-3 rounded-lg border border-dark-border/70 bg-dark-bg3/70 p-3">
                    <div className="mb-2 text-[9px] font-extrabold uppercase tracking-wide text-dark-text3">Source Split</div>
                    {card.kpi.sourceBreakdown.length === 0 ? (
                      <div className="text-[11px] text-dark-text3">No paid sources found.</div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-2 border-b border-dark-border/60 pb-1 text-[9px] font-extrabold uppercase tracking-wide text-dark-text3">
                          <div>Source</div>
                          <div className="text-right">Purchases</div>
                          <div className="min-w-[64px] text-right">Value</div>
                          <div className="w-10 text-right">%</div>
                        </div>
                        {card.kpi.sourceBreakdown.map(item => {
                          const count = item.purchases || item.orders;
                          const total = card.kpi.purchases || card.kpi.orders || 1;
                          const pct = Math.round((count / total) * 100);
                          return (
                            <div key={item.source} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-2 text-[11px]">
                              <div className="min-w-0 truncate font-semibold text-dark-text2" title={item.source}>{item.source}</div>
                              <div className="tabular-nums text-dark-text">{fmtWhole(count)}</div>
                              <div className="min-w-[64px] text-right tabular-nums text-emerald-300" title={fmtMoney(item.purchaseValue)}>{fmtMoney(item.purchaseValue)}</div>
                              <div className="w-10 text-right tabular-nums text-dark-text3">{pct}%</div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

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
