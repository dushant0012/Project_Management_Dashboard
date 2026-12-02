import AdsTable, { AdsTableLayout, AdsTableToolbarTarget, AdsTableView } from "./AdsTable";
import ColorableTable from "../table/ColorableTable";
import { TableControlsWorkspace } from "../table/TableControlsWorkspace";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ExternalLink, Filter, ListChecks, RefreshCw, Search, Table2 } from "lucide-react";
import ConversionsLiveHealth from "./ConversionsLiveHealth";
import { ViewSwitch } from "../task_management/ui";
import { useGetConversionsLiveQuery } from "../../store/adsApi";

type SortDirection = "asc" | "desc";
type ViewMode = "summary" | "table";
type SourceKey = "meta" | "shopify" | "ga4";

type ConversionRow = Record<string, string | number | null | undefined>;

interface ConversionsLiveTabProps {
  canViewSummary?: boolean;
  canViewTable?: boolean;
  canRefresh?: boolean;
  start: string;
  end: string;
}

const PAGE_SIZE = 30;

function fmtDateTime(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

function parseNumber(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  const parsed = Number(raw.replace(/[$,%\s,]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseSortableNumber(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const normalized = raw.replace(/[$,%\s,]/g, "");
  if (!normalized || !/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function fmtMoney(value: unknown) {
  return `$${Math.round(parseNumber(value)).toLocaleString()}`;
}

function fmtNumber(value: unknown) {
  return Math.round(parseNumber(value)).toLocaleString();
}

function fmtDecimal(value: unknown) {
  const n = parseNumber(value);
  return n ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "-";
}

function normalizeHeader(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findHeader(headers: string[], candidates: string[]) {
  const normalizedCandidates = candidates.map(normalizeHeader);
  return headers.find((header) => normalizedCandidates.includes(normalizeHeader(header)));
}

function getSourceSystem(row: ConversionRow) {
  return String(row.source_system ?? row["source system"] ?? row.sourceSystem ?? "").trim().toLowerCase();
}

function getSource(row: ConversionRow) {
  const source = String(row.source ?? "").trim().toLowerCase();
  if (!source || source === "(data not available)" || source === "data not available" || source === "(not set)") return "unattributed";
  return source;
}

function metricValue(row: ConversionRow, key: string) {
  return parseNumber(row[key]);
}

const CARD_CONFIG: Record<SourceKey, { title: string; rowLabel: string; tone: string; accent: string }> = {
  meta: {
    title: "META PAID",
    rowLabel: "Paid Rows",
    tone: "border-blue-500/30 bg-blue-500/10 text-blue-200",
    accent: "text-blue-200",
  },
  shopify: {
    title: "SHOPIFY PAID",
    rowLabel: "Paid Rows",
    tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
    accent: "text-emerald-300",
  },
  ga4: {
    title: "GA4 PAID",
    rowLabel: "Paid Rows",
    tone: "border-amber-500/30 bg-amber-500/10 text-amber-200",
    accent: "text-amber-200",
  },
};

function KpiTile({ label, value, accent = "text-dark-text" }: { label: string; value: string; accent?: string }) {
  return (
    <div className="min-w-0 break-words rounded-lg border border-dark-border bg-dark-bg3/70 px-3 py-3">
      <div className="text-[9px] font-extrabold uppercase tracking-wide text-dark-text3">{label}</div>
      <div className={`mt-1 text-sm font-extrabold ${accent}`}>{value}</div>
    </div>
  );
}

function SourceSplit({ rows }: { rows: ConversionRow[] }) {
  const split = useMemo(() => {
    const bySource = new Map<string, { purchases: number; value: number }>();
    for (const row of rows) {
      const source = getSource(row);
      const current = bySource.get(source) ?? { purchases: 0, value: 0 };
      current.purchases += metricValue(row, "purchases") || metricValue(row, "orders");
      current.value += metricValue(row, "purchase_value");
      bySource.set(source, current);
    }
    const totalValue = Array.from(bySource.values()).reduce((sum, item) => sum + item.value, 0);
    return Array.from(bySource.entries())
      .map(([source, item]) => ({
        source,
        purchases: item.purchases,
        value: item.value,
        pct: totalValue ? Math.round((item.value / totalValue) * 100) : 0,
      }))
      .sort((a, b) => b.value - a.value || b.purchases - a.purchases)
      .slice(0, 6);
  }, [rows]);

  if (!split.length) return null;

  return (
    <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg3/35 p-3">
      <div className="mb-2 text-[9px] font-extrabold uppercase tracking-wide text-dark-text3">Source Split</div>
      <ColorableTable id="ConversionsLiveTab-1" className="overflow-x-auto"><AdsTableView className="w-full text-xs">
        <thead>
          <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
            <th className="py-2.5 text-left font-semibold">Source</th>
            <th className="py-2.5 text-right font-semibold">Purchases</th>
            <th className="py-2.5 text-right font-semibold">Value</th>
            <th className="py-2.5 text-right font-semibold">%</th>
          </tr>
        </thead>
        <tbody>
          {split.map((item) => (
            <tr key={item.source} className="border-b border-dark-border/50 last:border-0 h-10">
              <td className="py-2 text-dark-text2">{item.source}</td>
              <td className="py-2 text-right font-semibold text-indigo-200">{fmtNumber(item.purchases)}</td>
              <td className="py-2 text-right font-semibold text-emerald-300">{fmtMoney(item.value)}</td>
              <td className="py-2 text-right text-dark-text3">{item.pct}%</td>
            </tr>
          ))}
        </tbody>
      </AdsTableView></ColorableTable>
    </div>
  );
}

function SummaryCard({ source, rows, comparisonRows = [] }: { source: SourceKey; rows: ConversionRow[]; comparisonRows?: ConversionRow[] }) {
  const config = CARD_CONFIG[source];
  const totals = useMemo(() => {
    return rows.reduce<{ spend: number; purchases: number; orders: number; purchaseValue: number }>(
      (acc, row) => {
        acc.spend += metricValue(row, "spend");
        acc.purchases += metricValue(row, "purchases");
        acc.orders += metricValue(row, "orders") || metricValue(row, "purchases");
        acc.purchaseValue += metricValue(row, "purchase_value");
        return acc;
      },
      { spend: 0, purchases: 0, orders: 0, purchaseValue: 0 },
    );
  }, [rows]);
  const facebookAttribution = useMemo(() => {
    return ["shopify", "ga4"].map((system) => {
      const matched = comparisonRows.filter((row) => getSourceSystem(row) === system && getSource(row) === "facebook");
      const totals = matched.reduce<{ purchases: number; orders: number; purchaseValue: number }>(
        (acc, row) => {
          acc.purchases += metricValue(row, "purchases");
          acc.orders += metricValue(row, "orders") || metricValue(row, "purchases");
          acc.purchaseValue += metricValue(row, "purchase_value");
          return acc;
        },
        { purchases: 0, orders: 0, purchaseValue: 0 },
      );
      return { system, rows: matched.length, ...totals };
    });
  }, [comparisonRows]);
  const roas = totals.spend ? totals.purchaseValue / totals.spend : 0;
  const cpa = totals.purchases ? totals.spend / totals.purchases : 0;

  return (
    <div className="min-w-0 min-h-[300px] rounded-xl border border-dark-border bg-dark-bg2 p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className={`rounded-lg border px-3 py-1.5 text-xs font-extrabold uppercase tracking-widest ${config.tone}`}>
          {config.title}
        </div>
        <span className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">
          {rows.length.toLocaleString()} {config.rowLabel}
        </span>
      </div>

      {source === "meta" ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <KpiTile label="Spend" value={fmtMoney(totals.spend)} />
            <KpiTile label="Purchases" value={fmtNumber(totals.purchases)} accent="text-indigo-200" />
            <KpiTile label="Orders" value={fmtNumber(totals.orders)} accent="text-indigo-200" />
            <KpiTile label="Purchase Value" value={fmtMoney(totals.purchaseValue)} accent="text-emerald-300" />
            <KpiTile label="ROAS" value={fmtDecimal(roas)} accent="text-emerald-300" />
            <KpiTile label="CPA" value={fmtMoney(cpa)} />
          </div>
          <div className="mt-3 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3">
            <div className="mb-2 text-[9px] font-extrabold uppercase tracking-wide text-blue-200">Facebook Attribution</div>
            <ColorableTable id="ConversionsLiveTab-2" className="overflow-x-auto"><AdsTable tableId="ConversionsLiveTab-2" headers={["Source", "Purchases", "Orders", "Value"]} className="w-full text-xs" toolbarLabel="Facebook attribution">
              <thead>
                <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                  <th className="py-2.5 text-left font-semibold">Source</th>
                  <th className="py-2.5 text-right font-semibold">Purchases</th>
                  <th className="py-2.5 text-right font-semibold">Orders</th>
                  <th className="py-2.5 text-right font-semibold">Value</th>
                </tr>
              </thead>
              <tbody>
                {facebookAttribution.map((item) => (
                  <tr key={item.system} className="border-b border-dark-border/50 last:border-0 h-10">
                    <td className="py-2 capitalize text-dark-text2">{item.system} facebook</td>
                    <td className="py-2 text-right font-semibold text-indigo-200">{fmtNumber(item.purchases)}</td>
                    <td className="py-2 text-right font-semibold text-indigo-200">{fmtNumber(item.orders)}</td>
                    <td className="py-2 text-right font-semibold text-emerald-300">{fmtMoney(item.purchaseValue)}</td>
                  </tr>
                ))}
              </tbody>
            </AdsTable></ColorableTable>
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <KpiTile label="Purchases" value={fmtNumber(totals.purchases)} accent="text-indigo-200" />
            <KpiTile label="Orders" value={fmtNumber(totals.orders)} accent="text-indigo-200" />
            <KpiTile label="Purchase Value" value={fmtMoney(totals.purchaseValue)} accent="text-emerald-300" />
          </div>
          <SourceSplit rows={rows} />
        </>
      )}
    </div>
  );
}

export default function ConversionsLiveTab({ start, end, canViewSummary = true, canViewTable = true, canRefresh = true }: ConversionsLiveTabProps) {
  const toolbarTarget = useContext(AdsTableToolbarTarget)?.target ?? null;
  const canRead = canViewSummary || canViewTable;
  const mountedRef = useRef(true);
  const accessRef = useRef({ canRead, canRefresh });
  accessRef.current = { canRead, canRefresh };
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [forceKey, setForceKey] = useState(0);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [viewMode, setViewMode] = useState<ViewMode>("summary");
  const [page, setPage] = useState(1);
  const [auditView, setAuditView] = useState<"health" | "classic">("health");
  const activeView = viewMode === "summary"
    ? (canViewSummary ? "summary" : canViewTable ? "table" : null)
    : (canViewTable ? "table" : canViewSummary ? "summary" : null);
  useEffect(() => { if (!canRefresh || !canRead) setForceKey(0); }, [canRefresh, canRead]);
  const { currentData: data, isFetching, isError, error, refetch } = useGetConversionsLiveQuery({
    start,
    end,
    force: canRefresh && forceKey > 0 ? true : undefined,
  }, {
    skip: !canRead,
    refetchOnMountOrArgChange: true,
  });

  const headers: string[] = data?.headers ?? [];
  const displayHeaders = useMemo(() => headers.filter((header) => normalizeHeader(header) !== "date"), [headers]);
  const rows: ConversionRow[] = data?.rows ?? [];
  const errorMessage = data?.error || (isError ? ((error as any)?.data?.detail || "Failed to load live conversions") : "");

  const sourceOptions = useMemo(() => {
    const unique = [...new Set(rows.map((row) => String(row.source_system ?? "").trim()).filter(Boolean))];
    return ["all", ...unique.sort()];
  }, [rows]);

  const searchFilteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      headers.some((header) => String(row[header] ?? "").toLowerCase().includes(q)),
    );
  }, [headers, rows, search]);

  const filteredRows = useMemo(() => {
    if (sourceFilter === "all") return searchFilteredRows;
    return searchFilteredRows.filter((row) => getSourceSystem(row) === sourceFilter.toLowerCase());
  }, [searchFilteredRows, sourceFilter]);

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
    const startIndex = (page - 1) * PAGE_SIZE;
    return visibleRows.slice(startIndex, startIndex + PAGE_SIZE);
  }, [visibleRows, page]);

  useEffect(() => { setPage(1); }, [filteredRows]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const summaryRows = useMemo(() => ({
    meta: filteredRows.filter((row) => getSourceSystem(row) === "meta"),
    shopify: filteredRows.filter((row) => getSourceSystem(row) === "shopify"),
    ga4: filteredRows.filter((row) => getSourceSystem(row) === "ga4"),
  }), [filteredRows]);

  const handleSort = (header: string) => {
    if (sortKey === header) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(header);
    setSortDirection("asc");
  };

  const handleRefresh = () => {
    if (!mountedRef.current || !accessRef.current.canRead || !accessRef.current.canRefresh) return;
    // The first forced request is issued by the argument change; later clicks
    // refetch that same authorized query instead of also fetching old args.
    if (forceKey === 0) setForceKey(1);
    else void refetch();
  };

  if (!canRead) return <div className="p-4 text-sm text-dark-text3">No permitted conversions view.</div>;

  const showShopify = sourceFilter === "all" || sourceFilter.toLowerCase() === "shopify";
  const showGa4 = sourceFilter === "all" || sourceFilter.toLowerCase() === "ga4";
  const hasSourceSplit = (showShopify && summaryRows.shopify.length > 0) || (showGa4 && summaryRows.ga4.length > 0);

  const viewSwitch = (
    null
  );
  const lastUpdated = data?.last_updated ? new Date(data.last_updated) : null;

  return (
    <div className="space-y-4">
      {auditView === "health" && (
        <ConversionsLiveHealth rows={rows} headers={headers} canViewTable={canViewTable} fetchedAt={lastUpdated && !Number.isNaN(lastUpdated.getTime()) ? lastUpdated : null}
          refreshing={isFetching} onRefresh={handleRefresh} headerActions={viewSwitch} />
      )}
      <div className="space-y-4" hidden={auditView === "health"}>
      {auditView === "classic" && <div className="flex justify-end">{viewSwitch}</div>}
      <div>
        <h2 className="text-base font-bold text-dark-text">Conversions</h2>
        <p className="mt-0.5 text-[11px] text-dark-text3">Real-time conversions aggregated directly from Meta, Shopify, and Google Analytics 4</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-300">
            <Table2 size={16} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-dark-text">Live Conversions</h3>
            <p className="mt-0.5 text-[11px] text-dark-text3">
              {visibleRows.length.toLocaleString()} of {(data?.row_count ?? rows.length).toLocaleString()} rows
              {data?.last_updated ? ` - Updated ${fmtDateTime(data.last_updated)}` : ""}
            </p>
          </div>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-0.5 text-xs">
            {canViewSummary && <button
              onClick={() => { if (canViewSummary) setViewMode("summary"); }}
              className={`rounded-md px-3 py-1 font-semibold transition-all ${
                activeView === "summary" ? "bg-indigo-500/10 text-indigo-300" : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              Summary
            </button>}
            {canViewTable && <button
              onClick={() => { if (canViewTable) setViewMode("table"); }}
              className={`rounded-md px-3 py-1 font-semibold transition-all ${
                activeView === "table" ? "bg-indigo-500/10 text-indigo-300" : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              Table
            </button>}
          </div>
          <div className="relative flex items-center">
            <Filter size={13} className="pointer-events-none absolute left-3 text-dark-text3" />
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="w-36 cursor-pointer appearance-none rounded-lg border border-dark-border bg-dark-bg3 py-1.5 pl-8 pr-7 text-xs font-semibold text-dark-text outline-none transition-colors hover:border-indigo-500/30 focus:border-indigo-500/50"
            >
              {sourceOptions.map((option) => (
                <option key={option} value={option}>{option === "all" ? "All Sources" : option}</option>
              ))}
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-2.5 text-dark-text3" />
          </div>
          <div className="relative w-full min-w-0 sm:w-[260px]">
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
            disabled={!canRefresh}
            onClick={handleRefresh}
            className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
           aria-busy={isFetching}>
            <RefreshCw size={12} />
             {isFetching ? "Refreshing…" : "Refresh"} </button>
        </div>
      </div>

      <TableControlsWorkspace scope="ads.live-conversions" toolbarTarget={toolbarTarget}>
      {errorMessage ? (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-5 text-sm text-rose-300">{errorMessage}</div>
      ) : <PageLoadingBoundary compact loading={!!(isFetching && !data)} skeleton={<BodySkeleton name="Conversions Live" kind="table" labels={["Source","Purchases","Orders","Value"]} rows={4} />}>{isFetching && !data ? null : headers.length === 0 ? (
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-8 text-center text-sm text-dark-text3">No conversions found for this date range.</div>
      ) : activeView === "summary" ? (
        <AdsTableLayout tableId="ConversionsLiveTab-1" headers={hasSourceSplit ? ["Source", "Purchases", "Value", "%"] : []} toolbarLabel="Source split">
          <div className={`grid grid-cols-1 gap-4 ${sourceFilter === "all" ? "lg:grid-cols-3" : "lg:grid-cols-1"}`}>
            {(sourceFilter === "all" || sourceFilter.toLowerCase() === "meta") && <SummaryCard source="meta" rows={summaryRows.meta} comparisonRows={searchFilteredRows} />}
            {showShopify && <SummaryCard source="shopify" rows={summaryRows.shopify} />}
            {showGa4 && <SummaryCard source="ga4" rows={summaryRows.ga4} />}
          </div>
        </AdsTableLayout>
      ) : (
        <div className="rounded-xl border border-dark-border bg-dark-bg2">
          <div className="max-h-[720px] overflow-auto">
            <ColorableTable id="ConversionsLiveTab-3"><AdsTable tableId="ConversionsLiveTab-3" headers={displayHeaders} className="w-full min-w-max text-left text-xs" toolbarLabel="Conversion events">
              <thead className="sticky top-0 z-10 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                  {displayHeaders.map((header) => (
                    <th
                      key={header}
                      onClick={() => handleSort(header)}
                      className="cursor-pointer select-none whitespace-nowrap px-2 py-2.5 font-semibold transition-colors hover:bg-dark-bg2/70 hover:text-indigo-300"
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
                  <tr key={rowIdx} className="border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 h-10">
                    {displayHeaders.map((header) => (
                      <td key={header} className="max-w-[320px] whitespace-nowrap px-2 py-2 text-dark-text2">
                        <span className="block truncate" title={String(row[header] ?? "")}>{String(row[header] ?? "") || "-"}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </AdsTable></ColorableTable>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-dark-border px-4 py-3">
              <span className="text-[11px] text-dark-text3">Page {page} of {totalPages}</span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="tdo-pager-btn"
                >
                  Prev
                </button>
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
      )}</PageLoadingBoundary>}
      </TableControlsWorkspace>
      </div>
    </div>
  );
}
