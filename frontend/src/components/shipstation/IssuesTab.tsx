import ColorableTable from "../table/ColorableTable";
import BodySkeleton from "../loading/BodySkeleton";
/**
 * IssuesTab — ShipStation Issues Queue
 * Shows ALL rows and ALL 17 columns from the Issues Google Sheet.
 * KPI tiles → filter bar → issue type chips → sortable full table → expandable rows
 */
import { useState, useMemo } from "react";
import {
  RefreshCw, ChevronDown, ChevronRight, AlertTriangle,
  Clock, Globe, MapPin, Search, X, Package,
} from "lucide-react";
import type { ShipStationIssueOrder, ShipStationIssuesSummary, OrderItemsResponse } from "../../types";
import { useGetShipStationIssuesQuery, useRefreshShipStationIssuesMutation, useGetOrderItemsQuery } from "../../store/warehouseApi";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";

// ── Color helpers ──────────────────────────────────────────────

const PRIORITY_STYLE: Record<string, string> = {
  P1: "bg-red-500/20 text-red-300 border border-red-500/40 font-bold",
  P2: "bg-dark-bg3 text-dark-text3 border border-dark-border",
};

const STATUS_STYLE: Record<string, string> = {
  label_created:      "bg-orange-500/15 text-orange-300",
  awaiting_shipment:  "bg-yellow-500/15 text-yellow-300",
  on_hold:            "bg-blue-500/15 text-blue-300",
};

const STATUS_LABEL: Record<string, string> = {
  label_created:      "Label Created",
  awaiting_shipment:  "Awaiting Shipment",
  on_hold:            "On Hold",
};

const ISSUE_COLOR: Record<string, string> = {
  "Shipment Stalled":                              "text-red-400",
  "Inventory-Related Hold — Older Than 7 Days":    "text-red-400",
  "Out of Stock — Older Than 7 Days":              "text-red-400",
  "Label Created but No Movement":                 "text-orange-400",
  "Out of Stock — Last 7 Days":                    "text-orange-400",
  "Inventory-Related Hold — Last 7 Days":          "text-orange-400",
  "Out of Stock — Since Monday":                   "text-orange-400",
  "Pending Label Purchase":                        "text-yellow-400",
  "On Hold":                                       "text-blue-400",
};

function issueColor(t: string): string {
  return ISSUE_COLOR[t] ?? "text-dark-text2";
}

// ── KPI tile ──────────────────────────────────────────────────
function Tile({ label, value, sub, accent }: {
  label: string; value: number | string; sub?: string; accent?: string;
}) {
  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4 flex flex-col gap-1 min-w-[110px]">
      <span className="text-xs text-dark-text3">{label}</span>
      <span className={`text-2xl font-bold ${accent ?? "text-dark-text1"}`}>{value}</span>
      {sub && <span className="text-[10px] text-dark-text3">{sub}</span>}
    </div>
  );
}

// ── Select dropdown ────────────────────────────────────────────
// options can be plain strings OR { value, label } objects (for showing counts)
type SelectOption = string | { value: string; label: string };

function Select({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (v: string) => void;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="bg-dark-bg2 border border-dark-border text-dark-text2 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500/50 max-w-[220px]"
      title={label}
    >
      {options.map((o) => {
        const val = typeof o === "string" ? o : o.value;
        const lbl = typeof o === "string"
          ? (val === "All" ? `${label}: All` : val)
          : o.label;
        return <option key={val} value={val}>{lbl}</option>;
      })}
    </select>
  );
}

// ── Order items with images (fetched from Shopify) ─────────────
// ── Full-screen lightbox ───────────────────────────────────────
function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm cursor-pointer"
      onClick={onClose}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      tabIndex={0}
      role="dialog"
      aria-label="Image preview"
    >
      <button
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        className="absolute top-4 right-4 text-white/70 hover:text-white text-xl w-8 h-8 flex items-center justify-center rounded-full bg-black/40 hover:bg-black/60 transition-colors"
        aria-label="Close"
      >
        ✕
      </button>
      <img
        src={src}
        alt={alt}
        className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg shadow-2xl cursor-default"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
}

function OrderItemsBlock({ orderNumber }: { orderNumber: string }) {
  const { data, isFetching, error } = useGetOrderItemsQuery(orderNumber);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  if (isFetching) {
    return <PageLoadingBoundary compact loading={!!(isFetching)} skeleton={(
      <BodySkeleton name="Issues" kind="list" avatar rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (error || !data || data.items.length === 0) {
    return <PageLoadingBoundary compact loading={!!(isFetching)} skeleton={(
      <BodySkeleton name="Issues" kind="list" avatar rows={4} />
    )}>{(
      <div className="text-dark-text3 text-[11px] italic">
        Could not load order items from Shopify
      </div>
    )}</PageLoadingBoundary>;
  }

  const withImg = data.items.filter(i => i.image_url).length;
  const withoutImg = data.items.length - withImg;

  return <PageLoadingBoundary compact loading={!!(isFetching)} skeleton={(
      <BodySkeleton name="Issues" kind="list" avatar rows={4} />
    )}>{(
    <div>
      <span className="text-dark-text3 font-medium block mb-1.5">
        Order Items ({data.product_count} products · {data.total_units} units)
      </span>
      <span className="text-[10px] text-dark-text3 block mb-2">
        {withImg} of {data.items.length} have images
        {withoutImg > 0 && (
          <span className="text-amber-400"> · {withoutImg} missing</span>
        )}
      </span>
      {/* Horizontal scroll gallery */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {data.items.map((item, i) => (
          <div
            key={`${item.product_id}-${item.variant_id ?? i}`}
            className="flex-shrink-0 w-28"
          >
            <div className="bg-dark-bg2/60 rounded-lg p-1.5 border border-dark-border/40">
              {item.image_url ? (
                <div className="group relative">
                  <img
                    src={item.image_url}
                    alt={item.title}
                    onClick={() => setLightboxUrl(item.image_url!)}
                    className="w-full h-20 object-cover rounded border border-dark-border/50 cursor-pointer transition-transform duration-200 group-hover:scale-[2] group-hover:z-20 group-hover:shadow-xl"
                  />
                  <div className="absolute inset-0 rounded border-2 border-indigo-400/0 group-hover:border-indigo-400/60 transition-all pointer-events-none" />
                </div>
              ) : (
                <div className="w-full h-20 rounded border border-dark-border/50 flex items-center justify-center bg-dark-bg3">
                  <Package size={18} className="text-dark-text3" />
                </div>
              )}
              <p className="text-dark-text1 text-[10px] font-medium leading-tight truncate mt-1 max-w-full" title={item.title}>
                {item.title}
              </p>
              <p className="text-dark-text3 text-[9px] mt-0.5 truncate">
                SKU: {item.sku || "—"}
              </p>
              <p className="text-dark-text3 text-[9px]">
                Qty: {item.quantity}
              </p>
            </div>
          </div>
        ))}
      </div>

      {lightboxUrl && (
        <Lightbox
          src={lightboxUrl}
          alt="Product image"
          onClose={() => setLightboxUrl(null)}
        />
      )}
    </div>
  )}</PageLoadingBoundary>;
}

// ── Expandable row detail ──────────────────────────────────────
function OrderDetail({ order }: { order: ShipStationIssueOrder }) {
  return (
    <tr className="bg-dark-bg3/40">
      <td colSpan={10} className="px-6 py-3 font-normal">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {/* Order Items (Shopify enriched) */}
          <div>
            <OrderItemsBlock orderNumber={order.order_number} />
          </div>
          {/* AI Diagnosis */}
          <div className="flex flex-col gap-3">
            {order.ai_diagnosis && (
              <div>
                <span className="text-dark-text3 font-medium block mb-1">AI Root Cause Diagnosis</span>
                <p className="text-dark-text2 leading-relaxed">{order.ai_diagnosis}</p>
              </div>
            )}
            {/* Suggested Action */}
            {order.suggested_action && (
              <div>
                <span className="text-dark-text3 font-medium block mb-1">Suggested Action</span>
                <p className="text-emerald-300 leading-relaxed font-medium">{order.suggested_action}</p>
              </div>
            )}
          </div>
          {/* Metadata row */}
          <div className="flex flex-wrap gap-4 md:col-span-2">
            {order.shipping_audit && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Shipping Audit</span>
                <span className={`${order.shipping_audit === "OK" ? "text-emerald-400" : "text-amber-400"}`}>
                  {order.shipping_audit}
                </span>
              </div>
            )}
            {order.shipping_service && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Service</span>
                <span className="text-dark-text2">{order.shipping_service}</span>
              </div>
            )}
            {order.customer_paid && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Customer Paid</span>
                <span className="text-dark-text2">{order.customer_paid}</span>
              </div>
            )}
            {order.actual_cost && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Actual Cost</span>
                <span className="text-dark-text2">{order.actual_cost}</span>
              </div>
            )}
            {order.order_tags && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Order Tags</span>
                <span className="text-dark-text2">{order.order_tags}</span>
              </div>
            )}
            {order.channel && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Channel</span>
                <span className="text-dark-text2">{order.channel}</span>
              </div>
            )}
            {order.timestamp && (
              <div>
                <span className="text-dark-text3 block mb-0.5">Snapshot</span>
                <span className="text-dark-text3">{order.timestamp}</span>
              </div>
            )}
          </div>
        </div>
      </td>
    </tr>
  );
}

// ── Main component ─────────────────────────────────────────────
interface Props {
  canEdit: boolean;
}

export default function IssuesTab({ canEdit }: Props) {
  const { data, isFetching, error, refetch } = useGetShipStationIssuesQuery();
  const [refresh, { isLoading: refreshing }] = useRefreshShipStationIssuesMutation();

  // ── Filters ─────────────────────────────────────────────────
  const [search,      setSearch]      = useState("");
  const [fPriority,   setFPriority]   = useState("All");
  const [fStore,      setFStore]      = useState("All");
  const [fStatus,     setFStatus]     = useState("All");
  const [fIssueType,  setFIssueType]  = useState("All");
  const [fDest,       setFDest]       = useState("All");
  const [fChannel,    setFChannel]    = useState("All");
  const [sortCol,     setSortCol]     = useState<keyof ShipStationIssueOrder>("priority");
  const [sortDir,     setSortDir]     = useState<"asc" | "desc">("asc");
  const [expanded,    setExpanded]    = useState<Set<string>>(new Set());

  const orders: ShipStationIssueOrder[] = data?.orders ?? [];
  const summary: ShipStationIssuesSummary | undefined = data?.summary;

  // Plain options (used for Status / Destination / Channel where counts aren't shown)
  const statusOptions  = useMemo(() => ["All", ...Array.from(new Set(orders.map(o => o.status))).filter(Boolean).sort()], [orders]);
  const destOptions    = useMemo(() => ["All", ...Array.from(new Set(orders.map(o => o.destination))).filter(Boolean).sort()], [orders]);
  const channelOptions = useMemo(() => ["All", ...Array.from(new Set(orders.map(o => o.channel))).filter(Boolean).sort()], [orders]);

  // Options with counts — Issue Type and Store dropdowns
  const issueOptionsWithCount = useMemo<SelectOption[]>(() => [
    { value: "All", label: `Issue Type: All (${orders.length})` },
    ...Object.entries(summary?.by_issue_type ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([type, count]) => ({ value: type, label: `${type} (${count})` })),
  ], [summary, orders.length]);

  const storeOptionsWithCount = useMemo<SelectOption[]>(() => [
    { value: "All", label: `Store: All` },
    ...Object.entries(summary?.by_store ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([store, count]) => ({ value: store, label: `${store} (${count})` })),
  ], [summary]);

  // Filtered + sorted rows
  const filtered = useMemo(() => {
    let rows = orders;
    const q = search.toLowerCase().trim();
    if (q) rows = rows.filter(o =>
      o.order_number.toLowerCase().includes(q) ||
      o.issue_type.toLowerCase().includes(q) ||
      o.store.toLowerCase().includes(q) ||
      o.order_items.toLowerCase().includes(q) ||
      o.ai_diagnosis.toLowerCase().includes(q) ||
      o.shipping_audit.toLowerCase().includes(q)
    );
    if (fPriority  !== "All") rows = rows.filter(o => o.priority   === fPriority);
    if (fStore     !== "All") rows = rows.filter(o => o.store      === fStore);
    if (fStatus    !== "All") rows = rows.filter(o => o.status     === fStatus);
    if (fIssueType !== "All") rows = rows.filter(o => o.issue_type === fIssueType);
    if (fDest      !== "All") rows = rows.filter(o => o.destination === fDest);
    if (fChannel   !== "All") rows = rows.filter(o => o.channel    === fChannel);

    // Sort
    rows = [...rows].sort((a, b) => {
      const av = (a[sortCol] ?? "").toString();
      const bv = (b[sortCol] ?? "").toString();
      return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
    });
    return rows;
  }, [orders, search, fPriority, fStore, fStatus, fIssueType, fDest, fChannel, sortCol, sortDir]);

  function toggleSort(col: keyof ShipStationIssueOrder) {
    if (sortCol === col) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortCol(col); setSortDir("asc"); }
  }

  function toggleExpand(key: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  function clearFilters() {
    setSearch(""); setFPriority("All"); setFStore("All");
    setFStatus("All"); setFIssueType("All"); setFDest("All"); setFChannel("All");
  }

  function SortIcon({ col }: { col: keyof ShipStationIssueOrder }) {
    if (sortCol !== col) return <span className="ml-0.5 text-dark-text3 opacity-40">↕</span>;
    return <span className="ml-0.5 text-indigo-400">{sortDir === "asc" ? "↑" : "↓"}</span>;
  }

  const hasActiveFilter = search || fPriority !== "All" || fStore !== "All" ||
    fStatus !== "All" || fIssueType !== "All" || fDest !== "All" || fChannel !== "All";

  return (
    <PageLoadingBoundary skeletonKey="shipstation_issues" scope="page" name="ShipStation issues" variant="table" loading={isFetching && !data} error={Boolean(error)} columns={[{ key: "priority", label: "Priority", kind: "dropdown" }, { key: "store", label: "Store", kind: "text" }, { key: "order_number", label: "Order", kind: "sku" }, { key: "status", label: "Status", kind: "dropdown" }, { key: "issue_type", label: "Issue Type", kind: "text" }, { key: "destination", label: "Destination", kind: "text" }, { key: "time_pending", label: "Time Pending", kind: "text" }, { key: "shipping_audit", label: "Shipping Audit", kind: "text" }, { key: "suggested_action", label: "Suggested Action", kind: "text" }]}>
    <div className="space-y-4 mt-1">
      {error && <div role="alert" className="flex items-center justify-between gap-3 text-sm text-dark-text2"><span>Failed to load the issues queue. Check that the Google Sheets service account has access to the sheet.</span><button type="button" disabled={isFetching} onClick={() => void refetch()} className="btn-secondary shrink-0 text-xs">Retry</button></div>}

      {/* ── Header row ─────────────────────────────────────── */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-sm font-semibold text-dark-text1">Issue Tracker</h2>
          {summary?.last_updated && (
            <p className="text-[10px] text-dark-text3 mt-0.5">
              Sheet snapshot: {summary.last_updated}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {isFetching && <RefreshCw size={12} className="text-dark-text3" />}
          {canEdit && (
            <button
              onClick={() => refresh()}
              disabled={refreshing}
              className="text-xs flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-500/10 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/20 disabled:opacity-50 transition-colors"
             aria-busy={refreshing}>
              <RefreshCw size={11} />
              {refreshing ? "Refreshing..." : "Refresh from Sheet"}
            </button>
          )}
        </div>
      </div>

      {/* ── KPI tiles ──────────────────────────────────────── */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          <Tile label="Total Issues"       value={summary.total}                              />
          <Tile label="P1 Critical"        value={summary.p1}    accent="text-red-400"        />
          <Tile label="P2 Important"       value={summary.p2}    accent="text-dark-text2"     />
          <Tile label="Label Created"      value={summary.by_status["label_created"]      ?? 0} sub="no movement / stalled" />
          <Tile label="Awaiting Shipment"  value={summary.by_status["awaiting_shipment"]  ?? 0} sub="pending label purchase" />
          <Tile label="On Hold"            value={summary.by_status["on_hold"]            ?? 0} sub="inventory / manual" />
          <Tile label="Domestic"           value={summary.by_destination["Domestic"]       ?? 0} />
          <Tile label="International"      value={summary.by_destination["International"]  ?? 0} accent="text-blue-300" />
        </div>
      )}

      {/* ── Filter bar ─────────────────────────────────────── */}
      <div className="flex flex-wrap gap-2 items-center">
        {/* Search */}
        <div className="relative">
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search order #, issue, SKU…"
            className="bg-dark-bg2 border border-dark-border text-dark-text2 text-xs rounded-lg pl-7 pr-3 py-1.5 w-56 focus:outline-none focus:border-indigo-500/50"
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text2">
              <X size={11} />
            </button>
          )}
        </div>

        <Select label="Priority"    value={fPriority}  options={["All", "P1", "P2"]}  onChange={setFPriority} />
        <Select label="Issue Type"  value={fIssueType} options={issueOptionsWithCount} onChange={setFIssueType} />
        <Select label="Store"       value={fStore}     options={storeOptionsWithCount} onChange={setFStore} />
        <Select label="Status"      value={fStatus}    options={statusOptions}         onChange={setFStatus} />
        <Select label="Destination" value={fDest}      options={destOptions}           onChange={setFDest} />
        <Select label="Channel"     value={fChannel}   options={channelOptions}        onChange={setFChannel} />

        {hasActiveFilter && (
          <button
            onClick={clearFilters}
            className="text-xs text-dark-text3 hover:text-red-400 flex items-center gap-1 px-2 py-1.5"
          >
            <X size={11} /> Clear
          </button>
        )}

        <span className="ml-auto text-xs text-dark-text3">
          {filtered.length} of {orders.length} orders
        </span>
      </div>

      {/* ── Table ──────────────────────────────────────────── */}
      <div className="overflow-x-auto rounded-xl border border-dark-border">
        <ColorableTable id="IssuesTab-1"><table className="w-full text-xs">
          <thead>
            <tr className="bg-dark-bg2 border-b-2 border-dark-border text-dark-text3 uppercase tracking-wide">
              <th className="w-6 px-2 py-2.5" />
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2 whitespace-nowrap" onClick={() => toggleSort("priority")}>
                Priority <SortIcon col="priority" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2" onClick={() => toggleSort("store")}>
                Store <SortIcon col="store" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2 whitespace-nowrap" onClick={() => toggleSort("order_number")}>
                Order # <SortIcon col="order_number" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2" onClick={() => toggleSort("status")}>
                Status <SortIcon col="status" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2 whitespace-nowrap" onClick={() => toggleSort("issue_type")}>
                Issue Type <SortIcon col="issue_type" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2" onClick={() => toggleSort("destination")}>
                Dest <SortIcon col="destination" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2 whitespace-nowrap" onClick={() => toggleSort("time_pending")}>
                Pending <SortIcon col="time_pending" />
              </th>
              <th className="px-2 py-2.5 text-left cursor-pointer hover:text-dark-text2 whitespace-nowrap" onClick={() => toggleSort("shipping_audit")}>
                Audit <SortIcon col="shipping_audit" />
              </th>
              <th className="px-2 py-2.5 text-left">Suggested Action</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-8 text-center text-dark-text3 text-sm">
                  No orders match the current filters.
                </td>
              </tr>
            )}
            {filtered.map((order, idx) => {
              const key = `${order.order_number}-${idx}`;
              const isOpen = expanded.has(key);
              return (
                <>
                  <tr
                    key={key}
                    className={`border-b border-dark-border/50 hover:bg-dark-bg3/50 cursor-pointer transition-colors ${
                      isOpen ? "bg-dark-bg3/40" : idx % 2 === 0 ? "bg-dark-bg2" : "bg-dark-bg2/60"
                    } h-10`}
                    onClick={() => toggleExpand(key)}
                  >
                    {/* Expand icon */}
                    <td className="px-2 py-2 text-dark-text3">
                      {isOpen
                        ? <ChevronDown size={13} className="text-indigo-400" />
                        : <ChevronRight size={13} />}
                    </td>

                    {/* Priority */}
                    <td className="px-2 py-2">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] ${PRIORITY_STYLE[order.priority] ?? "text-dark-text3"}`}>
                        {order.priority || "—"}
                      </span>
                    </td>

                    {/* Store */}
                    <td className="px-2 py-2 font-medium text-dark-text1 whitespace-nowrap">
                      {order.store || "—"}
                    </td>

                    {/* Order # */}
                    <td className="px-2 py-2 font-mono text-dark-text2 whitespace-nowrap">
                      #{order.order_number}
                    </td>

                    {/* Status */}
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] ${STATUS_STYLE[order.status] ?? "text-dark-text3"}`}>
                        {STATUS_LABEL[order.status] ?? order.status}
                      </span>
                    </td>

                    {/* Issue Type */}
                    <td className={`px-2 py-2 font-medium whitespace-nowrap ${issueColor(order.issue_type)}`}>
                      {order.issue_type || "—"}
                    </td>

                    {/* Destination */}
                    <td className="px-2 py-2 text-dark-text3 whitespace-nowrap">
                      {order.destination === "International"
                        ? <span className="flex items-center gap-1"><Globe size={11} /> Intl</span>
                        : <span className="flex items-center gap-1"><MapPin size={11} /> Dom</span>
                      }
                    </td>

                    {/* Time Pending */}
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span className={`flex items-center gap-1 ${
                        parseInt(order.time_pending) >= 30
                          ? "text-red-400 font-bold"
                          : parseInt(order.time_pending) >= 7
                            ? "text-orange-400"
                            : "text-dark-text2"
                      }`}>
                        <Clock size={11} />
                        {order.time_pending || "—"}
                      </span>
                    </td>

                    {/* Shipping Audit */}
                    <td className="px-2 py-2 max-w-[180px]">
                      <span className={`text-[11px] ${
                        order.shipping_audit === "OK"
                          ? "text-emerald-400"
                          : order.shipping_audit
                            ? "text-amber-400"
                            : "text-dark-text3"
                      }`}>
                        {order.shipping_audit || "—"}
                      </span>
                    </td>

                    {/* Suggested Action (truncated) */}
                    <td className="px-2 py-2 max-w-[200px]">
                      <span className="text-dark-text3 line-clamp-1 text-[11px]">
                        {order.suggested_action || "—"}
                      </span>
                    </td>
                  </tr>

                  {/* Expanded detail row */}
                  {isOpen && <OrderDetail key={`${key}-detail`} order={order} />}
                </>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>

      {/* Footer count */}
      <p className="text-[10px] text-dark-text3 text-right">
        Showing {filtered.length} orders · {orders.length} total in sheet
      </p>
    </div>
    </PageLoadingBoundary>
  );
}
