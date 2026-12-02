import AdsTable from "./AdsTable";
import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { ListChecks, RefreshCw, Search, Table2 } from "lucide-react";
import { useGetConversionOrdersQuery } from "../../store/adsApi";
import ConversionSheetHealth from "./ConversionSheetHealth";
import { ViewSwitch } from "../task_management/ui";

type SortKey = "order" | "order_value" | "no_of_items" | "conversion_window";
type SortDirection = "asc" | "desc";

const STOREFRONT_BASE = "https://thedressoutlet.com";

function fmtDateTime(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

function parseNumber(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  const normalized = raw.replace(/[$,%\s,]/g, "");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseOrderNumber(value: unknown) {
  const match = String(value ?? "").match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function parseConversionWindow(value: unknown) {
  const raw = String(value ?? "").toLowerCase();
  const match = raw.match(/\d+/);
  if (match) return Number(match[0]);
  if (raw.includes("pending")) return Number.MAX_SAFE_INTEGER;
  return 0;
}

function fmtMoney(value: number) {
  return `$${Math.round(value).toLocaleString()}`;
  }

function pageHref(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "-") return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${STOREFRONT_BASE}${raw.startsWith("/") ? raw : `/${raw}`}`;
}

function PageLink({ value }: { value: unknown }) {
  const text = String(value ?? "").trim() || "-";
  const href = pageHref(text);
  const label = text === "/" ? "Home Page" : text;
  if (!href) return <span className="block truncate">-</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="block truncate text-sky-700 dark:text-sky-300 transition-colors hover:text-sky-800 dark:hover:text-sky-200 hover:underline"
      title={href}
    >
      {label}
    </a>
  );
}

interface ConversionSheetTabProps {
  canRefresh?: boolean;
  start: string;
  end: string;
}

export default function ConversionSheetTab({ start, end, canRefresh = true }: ConversionSheetTabProps) {
  const mountedRef = useRef(true);
  const canRefreshRef = useRef(canRefresh);
  canRefreshRef.current = canRefresh;
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [search, setSearch] = useState("");
  const [auditView, setAuditView] = useState<"health" | "classic">("health");
  const [forceKey, setForceKey] = useState(0);
  useEffect(() => { if (!canRefresh) setForceKey(0); }, [canRefresh]);
  const [sortKey, setSortKey] = useState<SortKey>("order");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const {
    currentData: orderData,
    isFetching,
    isError,
    error,
    refetch,
  } = useGetConversionOrdersQuery({
    start,
    end,
    force: canRefresh && forceKey > 0 ? true : undefined,
  }, {
    refetchOnMountOrArgChange: true,
  });

  const orderRows: Record<string, string>[] = orderData?.rows ?? [];
  const errorMessage = orderData?.error || (isError ? ((error as any)?.data?.detail || "Failed to load conversion orders") : "");

  const filteredOrderRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return orderRows;
    return orderRows.filter((row) =>
      ["order", "first_visit_page", "last_visit_page", "order_value", "no_of_items", "conversion_window"]
        .some((key) => String(row[key] ?? "").toLowerCase().includes(q)),
    );
  }, [orderRows, search]);

  const sortedOrderRows = useMemo(() => {
    const direction = sortDirection === "asc" ? 1 : -1;
    return [...filteredOrderRows].sort((a, b) => {
      let aValue = 0;
      let bValue = 0;
      if (sortKey === "order") {
        aValue = parseOrderNumber(a.order);
        bValue = parseOrderNumber(b.order);
      } else if (sortKey === "conversion_window") {
        aValue = parseConversionWindow(a.conversion_window);
        bValue = parseConversionWindow(b.conversion_window);
      } else {
        aValue = parseNumber(a[sortKey]);
        bValue = parseNumber(b[sortKey]);
      }
      return (aValue - bValue) * direction;
    });
  }, [filteredOrderRows, sortDirection, sortKey]);

  const handleRefresh = () => {
    if (!mountedRef.current || !canRefreshRef.current) return;
    if (forceKey === 0) setForceKey(1);
    else void refetch();
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(key);
    setSortDirection(key === "order" ? "desc" : "asc");
  };

  const SortHeader = ({ label, column, align = "left" }: { label: string; column: SortKey; align?: "left" | "right" }) => (
    <button
      type="button"
      onClick={() => toggleSort(column)}
      className={`inline-flex w-full items-center gap-1.5 ${align === "right" ? "justify-end" : "justify-start"} transition-colors hover:text-indigo-300`}
    >
      <span>{label}</span>
      <span className={`text-[9px] ${sortKey === column ? "text-indigo-400" : "text-dark-text3"}`}>
        {sortKey === column ? (sortDirection === "asc" ? "^" : "v") : "-"}
      </span>
    </button>
  );

  const viewSwitch = (
    null
  );
  const fetchedAt = orderData?.last_updated && !Number.isNaN(new Date(orderData.last_updated).getTime()) ? new Date(orderData.last_updated) : null;

  return (
    <div className="w-full min-w-0 space-y-4">
      {auditView === "health" && (
        <>
          {errorMessage ? (
            <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-5 text-sm text-rose-300">{errorMessage}</div>
          ) : null}
          <ConversionSheetHealth rows={orderRows} fetchedAt={fetchedAt} refreshing={isFetching} onRefresh={handleRefresh} headerActions={viewSwitch} />
        </>
      )}
      <div className="w-full min-w-0 space-y-4" hidden={auditView === "health"}>
      {auditView === "classic" && <div className="flex justify-end">{viewSwitch}</div>}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-300">
            <Table2 size={16} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-dark-text">Live Order Lookup</h3>
            <p className="mt-0.5 text-[11px] text-dark-text3">
              {`${sortedOrderRows.length.toLocaleString()} of ${(orderData?.row_count ?? orderRows.length).toLocaleString()} orders`}
              {orderData?.last_updated ? ` - Updated ${fmtDateTime(orderData.last_updated)}` : ""}
            </p>
          </div>
        </div>

        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-0.5 text-xs">
            <button className="rounded-md bg-indigo-500/10 px-3 py-1 font-semibold text-indigo-300 transition-all">
              Table
            </button>
          </div>
          <div className="relative w-[260px] min-w-0 max-w-full">
            <Search size={14} className="absolute left-3 top-2.5 text-dark-text3" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search orders..."
              className="w-full rounded-lg border border-dark-border bg-dark-bg3 py-1.5 pl-9 pr-3 text-xs text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:border-indigo-500/50"
            />
          </div>
          <button
            disabled={!canRefresh}
            onClick={handleRefresh}
            className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-1.5 text-xs font-semibold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
           aria-busy={isFetching}>
            <RefreshCw size={12} />
             {isFetching ? "Refreshing…" : "Refresh"} </button>
        </div>
      </div>

      {errorMessage ? (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-5 text-sm text-rose-300">
          {errorMessage}
        </div>
      ) : <PageLoadingBoundary compact className="min-w-0 grid-cols-1" loading={!!(isFetching && !orderData)} skeleton={<BodySkeleton name="Conversion Sheet" kind="table" labels={["Order", "1st Visit Page", "Last Visit Page", "Order Value", "No. of Items", "Conversion Window"]} rows={4} />}>{isFetching && !orderData ? null : sortedOrderRows.length === 0 ? (
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-8 text-center text-sm text-dark-text3">
          No conversion orders found for this date range.
        </div>
      ) : (
        <div className="rounded-xl border border-dark-border bg-dark-bg2">
          <div className="max-h-[720px] overflow-auto">
            <ColorableTable id="ConversionSheetTab-1"><AdsTable tableId="ConversionSheetTab-1" headers={["Order", "1st Visit Page", "Last Visit Page", "Order Value", "No. of Items", "Conversion Window"]} className="w-full min-w-[980px] text-left text-xs">
              <thead className="sticky top-0 z-10 bg-dark-bg2">
                <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                  <th className="px-2 py-2.5 font-semibold"><SortHeader label="Order" column="order" /></th>
                  <th className="px-2 py-2.5 font-semibold">1st Visit Page</th>
                  <th className="px-2 py-2.5 font-semibold">Last Visit Page</th>
                  <th className="px-2 py-2.5 text-right font-semibold"><SortHeader label="Order Value" column="order_value" align="right" /></th>
                  <th className="px-2 py-2.5 text-right font-semibold"><SortHeader label="No. of Items" column="no_of_items" align="right" /></th>
                  <th className="px-2 py-2.5 font-semibold"><SortHeader label="Conversion Window" column="conversion_window" /></th>
                </tr>
              </thead>
              <tbody>
                {sortedOrderRows.map((row, rowIdx) => (
                  <tr key={`${row.order || rowIdx}-${rowIdx}`} className="border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 h-10">
                    <td className="whitespace-nowrap px-2 py-2 font-semibold text-indigo-300">{row.order || "-"}</td>
                    <td className="max-w-[360px] px-2 py-2 text-dark-text2">
                      <PageLink value={row.first_visit_page} />
                    </td>
                    <td className="max-w-[360px] px-2 py-2 text-dark-text2">
                      <PageLink value={row.last_visit_page} />
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right font-semibold text-emerald-300">
                      {fmtMoney(parseNumber(row.order_value))}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-dark-text2">{row.no_of_items || "0"}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{row.conversion_window || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </AdsTable></ColorableTable>
          </div>
        </div>
      )}</PageLoadingBoundary>}
      </div>
    </div>
  );
}


