import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, BarChart2, BarChart3, Eye, EyeOff, RefreshCw, ShoppingBag, UserRound } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ComposedChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type CustomerOrderDetailsResponse } from "../../lib/api";
import { ReachOutsBody, type ReachOutRecordStore } from "./bodies/ReachOutsBodies";
import { readStoredReachOuts, signedInName } from "./reachOutRecordStore";
import { AddableCombo, type ComboOption } from "./AddableCombo";
import { customerDetailCards } from "./bodies/ProfileBodies";
import { CUSTOMER_FIELD_ALIASES, connectedCustomerRecord, connectedFieldValue, normalizedCustomerField, type ConnectedRow } from "./connectedCustomerFields";

type CollectionGa4Point = { date: string; views?: number };
const collectionGa4ChartCache = new Map<string, { savedAt: number; points: CollectionGa4Point[] }>();
const collectionGa4ChartRequests = new Map<string, Promise<CollectionGa4Point[]>>();
const COLLECTION_GA4_CACHE_MS = 5 * 60 * 1000;

function loadCollectionGa4Chart(url: string, days: number) {
  const key = `${url}|${days}`;
  const cached = collectionGa4ChartCache.get(key);
  if (cached && Date.now() - cached.savedAt < COLLECTION_GA4_CACHE_MS) return Promise.resolve(cached.points);
  const pending = collectionGa4ChartRequests.get(key);
  if (pending) return pending;
  const request = api.getCollectionGa4Chart(url, days).then(result => {
    const points = Array.isArray(result.points) ? result.points : [];
    collectionGa4ChartCache.set(key, { savedAt: Date.now(), points });
    return points;
  }).finally(() => { collectionGa4ChartRequests.delete(key); });
  collectionGa4ChartRequests.set(key, request);
  return request;
}

function CollectionAnalyticsSkeleton() {
  return <div className="grid h-40 place-items-center" role="status" aria-live="polite">
    <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-dark-text3"><RefreshCw size={16} className="animate-spin text-indigo-500" />Loading GA4 pageviews…</div>
  </div>;
}

type ConnectedWorkStatus = {
  value: string;
  options: string[];
  removableOptions?: string[];
  canEdit: boolean;
  onChange: (value: string) => Promise<void>;
  onDelete?: (value: string) => Promise<boolean>;
};

export function ConnectedReachoutsTab({ row, recordKey, canEdit, pageId, sourceKey, rowId, allowedAssignees, workStatus }: { row: ConnectedRow; recordKey: string; canEdit: boolean; pageId: string; sourceKey: string; rowId: string; allowedAssignees: Array<{ id: number; name: string }>; workStatus?: ConnectedWorkStatus }) {
  const customer = useMemo(() => connectedCustomerRecord(row), [row]);
  const customerId = Number(connectedFieldValue(row, ["customerid", "customer_id"]));
  const hasCustomerId = Number.isInteger(customerId) && customerId > 0;
  const recordStore = useMemo<ReachOutRecordStore>(() => ({
    load: async () => {
      const response = await api.customPages.getRowContent(pageId, sourceKey, rowId);
      return readStoredReachOuts(response.items["connected-reachouts"]?.value?.entries, recordKey);
    },
    save: entries => api.customPages.saveRowContent(pageId, {
      source_key: sourceKey,
      row_id: rowId,
      content_id: "connected-reachouts",
      content_kind: "reachouts",
      value: { entries },
    }).then(() => undefined),
  }), [pageId, recordKey, rowId, sourceKey]);
  const [statusDraft, setStatusDraft] = useState(workStatus?.value || "");
  const [addedStatuses, setAddedStatuses] = useState<string[]>([]);
  const [statusSaving, setStatusSaving] = useState(false);
  const [statusError, setStatusError] = useState("");
  useEffect(() => { setStatusDraft(workStatus?.value || ""); setStatusError(""); }, [workStatus?.value]);
  const statusOptions = useMemo<ComboOption[]>(() => {
    if (!workStatus) return [];
    const values = Array.from(new Set([workStatus.value, ...workStatus.options, ...addedStatuses].map(value => String(value || "").trim()).filter(Boolean)));
    const removable = new Set([...(workStatus.removableOptions || []), ...addedStatuses].map(value => value.toLocaleLowerCase()));
    return values.map(value => ({ value, label: value, removable: removable.has(value.toLocaleLowerCase()) }));
  }, [addedStatuses, workStatus?.options, workStatus?.removableOptions, workStatus?.value]);
  const saveWorkStatus = async (next: string) => {
    if (!workStatus?.canEdit || statusSaving || next === workStatus.value) return;
    const previous = workStatus.value;
    setStatusDraft(next); setStatusSaving(true); setStatusError("");
    try { await workStatus.onChange(next); }
    catch (reason: any) {
      setStatusDraft(previous);
      if (!workStatus.options.some(option => option.toLocaleLowerCase() === next.toLocaleLowerCase())) setAddedStatuses(current => current.filter(option => option.toLocaleLowerCase() !== next.toLocaleLowerCase()));
      setStatusError(reason?.message || "Could not update the work status.");
    }
    finally { setStatusSaving(false); }
  };
  return (
    <div className="min-h-[520px] space-y-4">
      <ReachOutsBody
        customerId={hasCustomerId ? customerId : undefined}
        customerKey={recordKey}
        currentUserName={signedInName()}
        canEdit={canEdit}
        preferredChannels={connectedFieldValue(row, ["communicationpreference", "preferredchannels", "contactpreference"])}
        recordStore={hasCustomerId ? undefined : recordStore}
        allowedAssignees={allowedAssignees}
        formFieldAfterAssignee={workStatus ? <div className="w-[120px]">
          <div className="mb-1 flex min-h-[15px] items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3">
            <span>Work status</span>
            {statusSaving && <RefreshCw size={10} className="shrink-0 animate-spin text-indigo-500" aria-label="Saving work status" />}
          </div>
          <AddableCombo id="ro-work-status" value={statusDraft} options={statusOptions} disabled={!workStatus.canEdit || statusSaving} placeholder="Select status" searchPlaceholder="Search or add status..." createLabel={value => `Add "${value}"`} triggerClass="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] font-semibold text-slate-800 outline-none transition-colors duration-150 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text" portal portalWidth={216} showNativeTitles={false} preferCreateOnEnter onChange={value => void saveWorkStatus(value)} onDelete={workStatus.onDelete ? async option => {
            setStatusError("");
            try {
              const removed = await workStatus.onDelete?.(option.value) || false;
              if (removed) setAddedStatuses(current => current.filter(value => value.toLocaleLowerCase() !== option.value.toLocaleLowerCase()));
              return removed;
            } catch (reason: any) {
              setStatusError(reason?.message || "Could not delete the work status.");
              return false;
            }
          } : undefined} onCreate={async value => {
            const status = value.trim().replace(/\s+/g, " ");
            if (!status || status.length > 60) { setStatusError("Work status must be between 1 and 60 characters."); return null; }
            setAddedStatuses(current => current.some(option => option.toLocaleLowerCase() === status.toLocaleLowerCase()) ? current : [...current, status]);
            return status;
          }} />
          {statusError && <p role="alert" className="mt-1 text-[9px] font-semibold text-red-600 dark:text-red-300">{statusError}</p>}
        </div> : undefined}
      />
      {!customer.hasCustomerData && (
        <p className="mt-3 text-[10px] text-dark-text3">This outreach history is attached to this custom-page record.</p>
      )}
    </div>
  );
}

const CUSTOMER_FIELD_PATTERN = /customer|client|buyer|contact|email|phone|mobile|company|business|address|city|state|province|country/i;

export function ConnectedCustomerInfoTab({ row }: { row: ConnectedRow }) {
  const customer = useMemo(() => connectedCustomerRecord(row), [row]);
  const model = {
    customer_name: customer.name,
    customer_email: customer.email,
    customer_phone: customer.phone,
    customer_company: customer.company,
    customer_address: customer.address,
  };
  const cards = customerDetailCards(model, { city: customer.city, state: customer.state, phone: customer.phone });
  const used = new Set<string>(Object.values(CUSTOMER_FIELD_ALIASES).flat());
  const additional = Object.entries(row).filter(([header, value]) =>
    !header.startsWith("_") && CUSTOMER_FIELD_PATTERN.test(header) && !used.has(normalizedCustomerField(header)) && String(value || "").trim(),
  );

  if (!customer.hasCustomerData && !additional.length) {
    return (
      <div className="grid min-h-[360px] place-items-center rounded-md border border-dashed border-dark-border bg-dark-bg/40 p-8 text-center">
        <div><UserRound size={24} className="mx-auto text-dark-text3" /><p className="mt-3 text-sm font-semibold text-dark-text2">No customer data is connected</p><p className="mt-1 max-w-sm text-[11px] leading-5 text-dark-text3">Connect or add customer name, email, phone, company, or address columns and they will appear here automatically.</p></div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-md border border-dark-border bg-dark-bg2 p-4">
        <div className="mb-4 flex items-center gap-2 border-b border-dark-border pb-3"><UserRound size={14} className="text-indigo-400" /><div><h3 className="text-[11px] font-bold uppercase tracking-wider text-indigo-400">Customer Details</h3><p className="mt-0.5 text-[9px] text-dark-text3">Connected customer fields</p></div></div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map(card => <div key={card.label} className={`rounded-xl border p-2.5 ${card.skin} ${card.multiline ? "sm:col-span-2" : ""}`}><div className={`mb-1.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider ${card.ink}`}><card.Icon size={11} />{card.label}</div><div className="break-words text-[12px] font-semibold leading-relaxed text-slate-800 dark:text-dark-text">{card.value || <span className="font-normal text-slate-400 dark:text-dark-text3">Not set</span>}</div></div>)}
          {customer.country && <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 dark:border-rose-500/25 dark:bg-rose-500/[0.08]"><div className="mb-1.5 text-[9px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">Country</div><div className="text-[12px] font-semibold text-slate-800 dark:text-dark-text">{customer.country}</div></div>}
        </div>
      </div>
      {additional.length > 0 && <div className="rounded-md border border-dark-border bg-dark-bg2 p-4"><h3 className="mb-3 text-[10px] font-bold uppercase tracking-wider text-cyan-400">Additional Customer Information</h3><div className="grid gap-2 sm:grid-cols-2">{additional.map(([header, value]) => <div key={header} className="rounded-md border border-dark-border bg-dark-bg px-3 py-2"><div className="text-[9px] font-semibold uppercase tracking-wide text-dark-text3">{header}</div><div className="mt-1 break-words text-xs font-semibold text-dark-text">{value}</div></div>)}</div></div>}
    </div>
  );
}

const money = (value: number | null, currency = "USD") => {
  if (value === null) return "USD pending";
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD", maximumFractionDigits: 0 }).format(value || 0); }
  catch { return `$${Number(value || 0).toLocaleString()}`; }
};

type ConnectedChartPoint = { label: string; value: number; display?: string; orders?: number; units?: number };

function ConnectedAnalyticsChart({ points, valueLabel = "Value", currency }: { points: ConnectedChartPoint[]; valueLabel?: string; currency?: string }) {
  const gradientId = `connected-analytics-${useId().replace(/:/g, "")}`;
  const chartData = useMemo(() => {
    let cumulative = 0;
    return points.map(point => ({ ...point, cumulative: (cumulative += point.value) }));
  }, [points]);
  return <div className="min-w-0 rounded-md border border-dark-border bg-dark-bg p-3">
    <ResponsiveContainer width="100%" height={280}>
      <ComposedChart data={chartData} margin={{ top: 24, right: 16, left: 4, bottom: 4 }}>
        <defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#10b981" stopOpacity={0.3} /><stop offset="100%" stopColor="#10b981" stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgb(var(--chart-grid))" />
        <XAxis dataKey="label" minTickGap={18} interval={chartData.length > 12 ? Math.ceil(chartData.length / 8) - 1 : 0} tick={{ fontSize: 10 }} tickLine={false} axisLine={false} stroke="rgb(var(--text-muted))" />
        <YAxis width={currency ? 66 : 46} allowDecimals={false} tickFormatter={value => currency ? money(Number(value), currency) : Number(value).toLocaleString()} tick={{ fontSize: 10 }} tickLine={false} axisLine={false} stroke="rgb(var(--text-muted))" />
        <Tooltip cursor={{ stroke: "rgb(var(--chart-grid))" }} content={({ active, payload }) => {
          if (!active || !payload?.length) return null;
          const point = payload[0].payload as ConnectedChartPoint & { cumulative: number };
          return <div className="rounded-md border border-dark-border/80 bg-dark-bg2/90 p-2 text-[10px] shadow-2xl shadow-black/40 backdrop-blur-xl"><div className="font-bold text-dark-text">{point.label}</div><div className="mt-1 text-emerald-400">Total to date: {currency ? money(point.cumulative, currency) : point.cumulative.toLocaleString()}</div><div className="text-dark-text2">{valueLabel}: {point.display || (currency ? money(point.value, currency) : point.value.toLocaleString())}</div>{point.orders !== undefined && <div className="text-dark-text3">{point.orders} order{point.orders === 1 ? "" : "s"} · {point.units || 0} item{point.units === 1 ? "" : "s"}</div>}</div>;
        }} />
        <Area type="monotone" dataKey="cumulative" stroke="#10b981" strokeWidth={2} fill={`url(#${gradientId})`} dot={({ key, cx, cy, payload }: any) => Number(payload?.value || 0) > 0 ? <circle key={key} cx={cx} cy={cy} r={4} fill="#10b981" stroke="rgb(var(--bg2))" strokeWidth={2} /> : <g key={key} />} activeDot={{ r: 6 }} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  </div>;
}

function customerOrderChart(details: CustomerOrderDetailsResponse): ConnectedChartPoint[] {
  const dated = details.orders.map(order => ({ order, date: new Date(order.created_at) })).filter(item => !Number.isNaN(item.date.getTime())).sort((a, b) => a.date.getTime() - b.date.getTime());
  const months = new Set(dated.map(item => `${item.date.getUTCFullYear()}-${String(item.date.getUTCMonth() + 1).padStart(2, "0")}`));
  const groupByYear = months.size > 24;
  const buckets = new Map<string, ConnectedChartPoint>();
  dated.forEach(({ order, date }) => {
    const key = groupByYear ? String(date.getUTCFullYear()) : `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const label = groupByYear ? key : date.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
    const current = buckets.get(key) || { label, value: 0, orders: 0, units: 0 };
    current.value += Number(order.net_total || 0);
    current.orders = (current.orders || 0) + 1;
    current.units = (current.units || 0) + Number(order.units_count || 0);
    buckets.set(key, current);
  });
  return Array.from(buckets.values());
}

function GenericConnectedAnalytics({ row }: { row: ConnectedRow }) {
  const metrics = Object.entries(row).map(([label, raw]) => ({ label, raw, value: Number(String(raw).replace(/[$,%\s,]/g, "")) })).filter(item => item.raw !== "" && Number.isFinite(item.value) && !/^_/.test(item.label)).slice(0, 12);
  const points = metrics.map(metric => ({ label: metric.label, value: metric.value, display: String(metric.raw) }));
  return <div className="rounded-md border border-dark-border bg-dark-bg2 p-4"><div className="mb-4 flex items-center gap-2 border-b border-dark-border pb-3"><BarChart3 size={14} className="text-emerald-400" /><div><h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Connected Analytics</h3><p className="mt-0.5 text-[9px] text-dark-text3">Charted from numeric values supplied by this record</p></div></div>{points.length ? <ConnectedAnalyticsChart points={points} /> : <div className="grid min-h-[260px] place-items-center text-center"><div><BarChart3 size={24} className="mx-auto text-dark-text3" /><p className="mt-3 text-sm font-semibold text-dark-text2">No analytics data is connected</p><p className="mt-1 text-[11px] text-dark-text3">Numeric connected columns will appear here automatically.</p></div></div>}</div>;
}

/** GA4 collection traffic, scoped to the selected custom-page record. */
export function ConnectedCollectionAnalyticsTab({ row }: { row: ConnectedRow }) {
  const url = String(row["Collection URL"] || row.collection_url || row.URL || row.url || "").trim();
  const [days, setDays] = useState<30 | 60 | 90 | 365>(30);
  const [points, setPoints] = useState<CollectionGa4Point[]>([]);
  const [loading, setLoading] = useState(Boolean(url));
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    if (!url) { setPoints([]); setLoading(false); return; }
    let cancelled = false;
    const cacheKey = `${url}|${days}`;
    const cached = collectionGa4ChartCache.get(cacheKey);
    setPoints(cached?.points || []);
    setLoading(!(cached && Date.now() - cached.savedAt < COLLECTION_GA4_CACHE_MS)); setError("");
    loadCollectionGa4Chart(url, days).then(nextPoints => {
      if (!cancelled) setPoints(nextPoints);
    }).catch(reason => {
      if (!cancelled) { setPoints([]); setError(reason instanceof Error ? reason.message : "Could not load GA4 views"); }
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [days, url]);

  const total = useMemo(() => points.reduce((sum, point) => sum + Number(point.views || 0), 0), [points]);
  if (!url) return <div className="grid min-h-[240px] place-items-center rounded-xl border border-dashed border-dark-border bg-dark-bg2 p-6 text-center text-xs text-dark-text3">This record has no Collection URL for GA4 matching.</div>;
  return <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2/50 dark:shadow-none">
    <div className="mb-3.5 flex items-center justify-between border-b border-slate-200 pb-3 dark:border-dark-border/40">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-900 dark:text-dark-text"><BarChart2 size={11} />GA4 Pageviews ({days === 365 ? "1 Year" : `${days} days`})</div>
      <div className="flex items-center gap-1">{([30, 60, 90, 365] as const).map(window => <button key={window} type="button" onClick={() => setDays(window)} className={`h-6 rounded-md border px-2.5 text-[10px] font-bold transition-all ${days === window ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" : "border-slate-200 bg-slate-50 text-slate-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3"}`}>{window === 365 ? "1y" : `${window}d`}</button>)}</div>
    </div>
    <div className="mb-3 flex items-center justify-between text-[10px]"><span className="text-slate-500 dark:text-dark-text3">Views: <span className="font-bold text-indigo-600 dark:text-indigo-400">{total.toLocaleString()}</span></span><button type="button" onClick={() => setVisible(value => !value)} className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400">{visible ? <><EyeOff size={10} />Hide Graph</> : <><Eye size={10} />Show Graph</>}</button></div>
    {visible && (loading && !points.length ? <CollectionAnalyticsSkeleton /> : error && !points.length ? <div className="grid h-40 place-items-center text-xs text-red-400">{error}</div> : <div className="relative h-40 w-full min-w-0"><ResponsiveContainer width="100%" height="100%"><AreaChart data={points}><defs><linearGradient id="collectionGa4Views" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} /><stop offset="100%" stopColor="#6366f1" stopOpacity={0} /></linearGradient></defs><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" /><XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} tickFormatter={(value: string) => value.slice(5)} /><YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={30} /><Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 10 }} /><Area type="monotone" dataKey="views" stroke="#6366f1" fill="url(#collectionGa4Views)" strokeWidth={2} name="Pageviews" /></AreaChart></ResponsiveContainer>{loading && <div className="absolute right-1 top-1 rounded bg-white/80 p-1 text-indigo-500 dark:bg-dark-bg2/80"><RefreshCw size={11} className="animate-spin" /></div>}</div>)}
  </section>;
}

export function ConnectedAnalyticsTab({ row }: { row: ConnectedRow }) {
  const customer = useMemo(() => connectedCustomerRecord(row), [row]);
  const rawCustomerId = Number(connectedFieldValue(row, ["customerid", "customer_id"]));
  const customerId = Number.isSafeInteger(rawCustomerId) && rawCustomerId > 0 ? rawCustomerId : null;
  const revision = connectedFieldValue(row, ["synced_at", "metrics_as_of"]);
  const [details, setDetails] = useState<CustomerOrderDetailsResponse | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">(customer.name && !details ? "loading" : "idle");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    setDetails(null);
    if (!customer.name) return;
    let cancelled = false;
    setState("loading");
    // Connected records without an ID retain the server's unique-name lookup;
    // ambiguous names fail visibly instead of combining different customers.
    // The server owns caching; each open revalidates the current selection.
    api.customerMaster.orderDetails(customer.name, customerId ? [customerId] : [])
      .then(result => { if (!cancelled) { setDetails(result); setState("idle"); } })
      .catch(() => { if (!cancelled) setState("error"); });
    return () => { cancelled = true; };
  }, [customer.name, customerId, revision, retry]);

  if (!customer.name) return <GenericConnectedAnalytics row={row} />;
  if (state === "loading" && !details) return <div className="grid min-h-[360px] place-items-center rounded-md border border-dark-border bg-dark-bg2"><div className="text-center"><RefreshCw size={22} className="mx-auto animate-spin text-emerald-400" /><p className="mt-3 text-xs font-semibold text-dark-text2">Loading customer analytics…</p></div></div>;
  if (state === "error" && !details) return <div className="grid min-h-[360px] place-items-center rounded-md border border-amber-500/30 bg-amber-500/[0.06] p-6 text-center"><div><AlertTriangle size={24} className="mx-auto text-amber-400" /><p className="mt-3 text-sm font-semibold text-amber-300">Could not read this customer’s orders</p><p className="mt-1 text-[11px] text-dark-text3">Analytics are not replaced with misleading zero values.</p><button type="button" onClick={() => setRetry(value => value + 1)} className="btn-secondary mt-4"><RefreshCw size={12} />Try again</button></div></div>;
  if (!details) return <GenericConnectedAnalytics row={row} />;

  const summary = details.summary;
  const chartPoints = customerOrderChart(details);
  const recentOrders = details.orders.slice(0, 12);
  return <div className="space-y-4"><div className="rounded-md border border-dark-border bg-dark-bg2 p-4"><div className="mb-4 flex items-center gap-2 border-b border-dark-border pb-3"><BarChart3 size={14} className="text-emerald-400" /><div><h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Customer Analytics</h3><p className="mt-0.5 text-[9px] text-dark-text3">Spend over time from the same Customer Master order history</p></div></div>{summary.has_unconverted_orders ? <p className="py-6 text-xs text-amber-400">Spend chart awaits USD conversion for some orders.</p> : chartPoints.length ? <ConnectedAnalyticsChart points={chartPoints} valueLabel="Net spend" currency={summary.currency} /> : <div className="grid min-h-[260px] place-items-center text-xs text-dark-text3">No dated order history is available to chart.</div>}<div className="hidden">{[
    ["Net Paid", money(summary.net_paid, summary.currency)], ["Orders", summary.orders_count.toLocaleString()], ["Units", summary.units_count.toLocaleString()], ["Average Order", money(summary.avg_order_value, summary.currency)], ["Styles", summary.distinct_styles.toLocaleString()], ["Return Rate", `${Number(summary.return_rate || 0).toFixed(1)}%`], ["Top Color", summary.top_color || "—"], ["Top Size", summary.top_size || "—"],
  ].map(([label, value]) => <div key={label} className="rounded-md border border-dark-border bg-dark-bg p-3"><div className="text-[9px] font-semibold uppercase tracking-wide text-dark-text3">{label}</div><div className="mt-2 text-lg font-bold text-dark-text">{value}</div></div>)}</div></div><div className="rounded-md border border-dark-border bg-dark-bg2 p-4"><div className="mb-3 flex items-center gap-2"><ShoppingBag size={13} className="text-indigo-400" /><h3 className="text-[10px] font-bold uppercase tracking-wider text-indigo-400">Order Details</h3></div>{recentOrders.length ? <div className="overflow-x-auto"><ColorableTable id="ConnectedCustomerTabs-1"><table className="w-full text-left text-xs"><thead><tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3"><th className="px-2 py-2.5">Order</th><th className="px-2 py-2.5">Date</th><th className="px-2 py-2.5">Store</th><th className="px-2 py-2.5 text-right">Units</th><th className="px-2 py-2.5 text-right">Net total</th></tr></thead><tbody>{recentOrders.map(order => <tr key={`${order.store}-${order.order_name}`} className="border-b border-dark-border/50 h-10"><td className="px-2 py-2 font-mono font-semibold text-dark-text">{order.order_name}</td><td className="px-2 py-2 text-dark-text2">{String(order.created_at || "").slice(0, 10) || "—"}</td><td className="px-2 py-2 text-dark-text2">{order.store || "—"}</td><td className="px-2 py-2 text-right text-dark-text2">{order.units_count}</td><td className="px-2 py-2 text-right font-semibold text-emerald-400">{money(order.needs_fx ? null : order.net_total, order.currency)}</td></tr>)}</tbody></table></ColorableTable></div> : <p className="py-8 text-center text-xs text-dark-text3">No order history is available.</p>}</div></div>;
}
