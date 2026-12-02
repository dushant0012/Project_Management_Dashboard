import { PopupHeader } from "../../ui/PopupHeader";
import ColorableTable from "../../table/ColorableTable";
import { PageOverlay } from "../../ui/PageOverlay";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, AlertCircle, Coins, Hash, RefreshCw, Search, X } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis } from "recharts";

import { listingQueueApi } from "./api";
import type { ViktorListingQueueUsagePage, ViktorListingQueueUsageStyle, ViktorProviderUsage } from "./types";

interface UsageModalProps {
  open: boolean;
  onClose: () => void;
}

const PERIODS = [
  ["today", "Today"],
  ["last_7_days", "7 days"],
  ["last_30_days", "30 days"],
  ["current_billing_period", "Billing"],
] as const;

const EMPTY_USAGE: ViktorListingQueueUsagePage = {
  summary: {
    styles: 0,
    activities: 0,
    calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    credits: null,
    known_cost_usd: null,
    priced_calls: 0,
    unpriced_calls: 0,
    token_reported_calls: 0,
    completed_calls: 0,
    failed_calls: 0,
    active_calls: 0,
    review_calls: 0,
    average_api_latency_ms: null,
    average_run_latency_ms: null,
  },
  items: [],
  total: 0,
  page: 1,
  per_page: 20,
  total_pages: 1,
};

const wholeNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const formatDuration = (milliseconds: number | null | undefined) => {
  if (milliseconds == null) return "—";
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(1)}s`;
  const minutes = Math.floor(milliseconds / 60_000);
  const seconds = Math.round((milliseconds % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
};

const formatDate = (value: string | null | undefined, includeTime = true) => {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(includeTime ? { hour: "numeric", minute: "2-digit" } : {}),
  }).format(date);
};

const statusClass = (status: string) => {
  if (["completed", "complete", "success", "succeeded"].includes(status)) return "bg-emerald-50 text-emerald-700 ring-emerald-600/15 dark:bg-emerald-950/40 dark:text-emerald-300";
  if (["failed", "timed_out", "cancelled"].includes(status)) return "bg-rose-50 text-rose-700 ring-rose-600/15 dark:bg-rose-950/40 dark:text-rose-300";
  if (["queued", "running"].includes(status)) return "bg-indigo-50 text-indigo-700 ring-indigo-600/15 dark:bg-indigo-950/40 dark:text-indigo-300";
  return "bg-amber-50 text-amber-700 ring-amber-600/15 dark:bg-amber-950/40 dark:text-amber-300";
};

const StatusBadge = ({ status }: { status: string }) => (
  <span className={`inline-flex items-center rounded-full px-2 py-1 text-[9px] font-semibold capitalize ring-1 ring-inset ${statusClass(status)}`}>
    {status.replaceAll("_", " ")}
  </span>
);

const UsageTable = ({ items }: { items: ViktorListingQueueUsageStyle[] }) => (
  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
    <ColorableTable id="listing-queue-UsageModal-1"><table className="w-full min-w-[760px] border-collapse text-left">
      <thead className="bg-dark-bg2">
        <tr className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
          {['Product', 'Activity / call', 'Status', 'Input tokens', 'Output tokens', 'Total latency'].map(label => <th key={label} className="border-b-2 border-dark-border px-2 py-2.5">{label}</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-dark-border/50">
        {items.flatMap(item => item.activities.flatMap(activity => {
          const attempts = activity.attempts?.length ? activity.attempts : [null];
          return attempts.map(attempt => {
            const totalLatency = attempt?.latency_ms == null
              ? null
              : attempt.latency_ms + (attempt.request_latency_ms || 0);
            const status = attempt?.status || activity.status;
            return (
              <tr key={attempt?.id || `activity-${activity.id}`} className="align-middle transition-colors hover:bg-dark-bg3/50 h-10">
                <td className="px-2 py-2">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800"><Hash className="h-3.5 w-3.5" /></span>
                    <div className="min-w-0"><div className="max-w-40 truncate text-[11px] font-semibold text-slate-900 dark:text-white">{item.style || "Style not provided"}</div><div className="max-w-40 truncate text-[8px] text-slate-500" title={`${item.vendor || "Vendor not provided"} · ${item.queue_id}`}>{item.vendor || "Vendor not provided"} · {item.queue_id}</div></div>
                  </div>
                </td>
                <td className="px-2 py-2"><div className="max-w-56 truncate text-[10px] font-semibold text-slate-800 dark:text-slate-100" title={activity.action_label}>{activity.action_label}</div><div className="mt-1 whitespace-nowrap text-[8px] text-slate-400">{attempt ? `Call ${attempt.attempt_number} · ${attempt.operation === 'initial' ? 'Initial' : 'Continuation'}` : 'No call'} · {formatDate(attempt?.started_at || activity.created_at)}</div></td>
                <td className="px-2 py-2"><StatusBadge status={status} />{attempt?.error_message && <div className="mt-1 max-w-36 truncate text-[8px] text-rose-600" title={attempt.error_message}>{attempt.error_message}</div>}</td>
                <td className="whitespace-nowrap px-2 py-2 text-[10px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">{attempt?.usage_reported ? wholeNumber.format(attempt.input_tokens) : 'Not recorded'}</td>
                <td className="whitespace-nowrap px-2 py-2 text-[10px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">{attempt?.usage_reported ? wholeNumber.format(attempt.output_tokens) : 'Not recorded'}</td>
                <td className="whitespace-nowrap px-2 py-2 text-[10px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatDuration(totalLatency)}</td>
              </tr>
            );
          });
        }))}
      </tbody>
    </table></ColorableTable>
  </div>
);

export default function UsageModal({ open, onClose }: UsageModalProps) {
  const [data, setData] = useState<ViktorListingQueueUsagePage>(EMPTY_USAGE);
  const [provider, setProvider] = useState<ViktorProviderUsage | null>(null);
  const [period, setPeriod] = useState<(typeof PERIODS)[number][0]>("last_7_days");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [providerLoading, setProviderLoading] = useState(false);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => setRefreshKey(key => key + 1), []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => setPage(1), [debouncedQuery]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    listingQueueApi.usage(
      { page, per_page: 20, search: debouncedQuery },
      { signal: controller.signal, cache: "no-store" },
    ).then(setData).catch(failure => {
      if (failure?.name !== "AbortError") setError(failure?.message || "Could not load Listing Queue activity.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [debouncedQuery, open, page, refreshKey]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setProviderLoading(true);
    listingQueueApi.providerUsage(period, { signal: controller.signal, cache: "no-store" })
      .then(setProvider)
      .catch(failure => {
        if (failure?.name !== "AbortError") setProvider({
          available: false,
          scope: "workspace",
          period,
          timezone: "America/New_York",
          fetched_at: new Date().toISOString(),
          error: failure?.message || "Could not load Viktor workspace credits.",
          credits: null,
          summary: null,
          daily: null,
        });
      })
      .finally(() => { if (!controller.signal.aborted) setProviderLoading(false); });
    return () => controller.abort();
  }, [open, period, refreshKey]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, open]);

  const pageNumbers = useMemo(() => {
    const start = Math.max(1, Math.min(page - 2, data.total_pages - 4));
    return Array.from({ length: Math.min(5, data.total_pages) }, (_, index) => start + index);
  }, [data.total_pages, page]);

  if (!open) return null;

  const credits = provider?.credits;
  const usage = provider?.summary;
  const daily = provider?.daily?.days || [];
  const breakdown = usage?.breakdown;

  return (
    <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[90] flex justify-end bg-slate-950/45 backdrop-blur-[1px]" onMouseDown={event => { if (event.currentTarget === event.target) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="usage-title" className="flex h-full w-full max-w-3xl flex-col overflow-hidden border-l border-slate-200 bg-slate-50 shadow-2xl dark:border-dark-border dark:bg-dark-bg">
        <PopupHeader crumbs="Viktor" kind={<span className="tm-pillbtn"><Activity size={14} />Usage</span>} title={<h2 id="usage-title" className="tm-ttl">Usage &amp; performance</h2>} subtitle="Viktor workspace credits and Listing Queue run history." review={{ kind: "usage_performance", label: "Usage and performance" }} actions={<>          <div className="hidden rounded-lg bg-slate-100 p-1 dark:bg-dark-bg3 md:flex">
            {PERIODS.map(([value, label]) => <button key={value} type="button" onClick={() => setPeriod(value)} className={`rounded-md px-3 py-1.5 text-[9px] font-semibold transition-colors ${period === value ? "bg-white text-indigo-700 shadow-sm dark:bg-slate-700 dark:text-white" : "text-slate-500 hover:text-slate-800 dark:text-slate-400"}`}>{label}</button>)}
          </div>
          <button type="button" onClick={refresh} disabled={loading || providerLoading} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg3 dark:text-slate-300" aria-busy={loading || providerLoading}><RefreshCw className={`h-3.5 w-3.5 `} /> {loading || providerLoading ? "Refreshing…" : "Refresh"} </button>
          <button type="button" onClick={onClose} aria-label="Close usage" className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-dark-bg3 dark:hover:text-white"><X className="h-4 w-4" /></button>
</>} />

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="w-full space-y-3 px-4 pb-4 pt-3">
            <div className="flex rounded-lg bg-slate-100 p-1 dark:bg-dark-bg3 md:hidden">
              {PERIODS.map(([value, label]) => <button key={value} type="button" onClick={() => setPeriod(value)} className={`flex-1 rounded-md px-2 py-1.5 text-[9px] font-semibold ${period === value ? "bg-white text-indigo-700 shadow-sm dark:bg-slate-700 dark:text-white" : "text-slate-500"}`}>{label}</button>)}
            </div>

            <section aria-labelledby="workspace-usage-title">
              <div className="mb-1.5 flex items-end justify-between gap-3">
                <div><p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-300">Viktor workspace</p><h3 id="workspace-usage-title" className="mt-0.5 text-sm font-semibold text-slate-950 dark:text-white">Credits</h3></div>
                {provider && <span className="text-[9px] text-slate-400">Updated {formatDate(provider.fetched_at)}</span>}
              </div>

              {<PageLoadingBoundary compact loading={!!(providerLoading && !provider)} skeleton={<BodySkeleton name="Usage" kind="fields" labels={["Credits","Usage"]} rows={4} />}>{providerLoading && !provider ? null : provider?.available && credits && usage ? (
                <div className="grid gap-3 lg:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2">
                    <div className="flex items-start justify-between"><div><div className="text-[8px] font-semibold uppercase tracking-[0.12em] text-slate-400">Available balance</div><div className="mt-1 text-2xl font-semibold tracking-tight text-slate-950 dark:text-white">{wholeNumber.format(credits.total_credits)}</div><div className="text-[9px] text-slate-500">workspace credits</div></div><span className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-300"><Coins className="h-3.5 w-3.5" /></span></div>
                    <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-slate-100 pt-2.5 dark:border-dark-border">
                      <div><div className="text-[8px] uppercase tracking-wide text-slate-400">Monthly allocation</div><div className="mt-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">{wholeNumber.format(credits.monthly_credits)}</div></div>
                      <div><div className="text-[8px] uppercase tracking-wide text-slate-400">Daily burn rate</div><div className="mt-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">{credits.burn_rate_credits_per_day.toFixed(1)}</div></div>
                      <div><div className="text-[8px] uppercase tracking-wide text-slate-400">Billing period ends</div><div className="mt-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">{formatDate(credits.billing_period.end_time, false)}</div></div>
                      <div><div className="text-[8px] uppercase tracking-wide text-slate-400">Forecast</div><div className={`mt-1 text-[11px] font-semibold ${credits.is_projected_to_run_out ? "text-rose-600" : "text-emerald-600"}`}>{credits.is_projected_to_run_out ? `Runs out ${formatDate(credits.predicted_runout_at, false)}` : "Balance healthy"}</div></div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1 text-[8px] font-medium text-slate-500 dark:text-slate-400">
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 dark:bg-dark-bg3">Billing {wholeNumber.format(credits.pools.billing_credits)}</span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 dark:bg-dark-bg3">Rollover {wholeNumber.format(credits.pools.rollover_credits)}</span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 dark:bg-dark-bg3">Top-up {wholeNumber.format(credits.pools.top_up_credits)}</span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 dark:bg-dark-bg3">Reward {wholeNumber.format(credits.pools.reward_credits)}</span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2">
                    <div className="flex flex-wrap items-start justify-between gap-2"><div><div className="text-[8px] font-semibold uppercase tracking-[0.12em] text-slate-400">Used this period</div><div className="mt-0.5 text-xl font-semibold text-slate-950 dark:text-white">{wholeNumber.format(usage.total_credits)} <span className="text-[10px] font-medium text-slate-400">credits</span></div></div><div className="flex flex-wrap gap-2 text-[8px] text-slate-500"><span><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-indigo-500" />One-off {wholeNumber.format(breakdown?.one_off_credits || 0)}</span><span><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-sky-400" />Scheduled {wholeNumber.format(breakdown?.scheduled_task_credits || 0)}</span><span><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-violet-400" />Media {wholeNumber.format(breakdown?.media_credits || 0)}</span><span><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-emerald-400" />Spaces {wholeNumber.format(breakdown?.spaces_credits || 0)}</span></div></div>
                    <div className="mt-2 h-24">
                      {daily.length ? <ResponsiveContainer width="100%" height="100%"><AreaChart data={daily} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}><defs><linearGradient id="viktorCreditGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#6366f1" stopOpacity={0.38} /><stop offset="100%" stopColor="#6366f1" stopOpacity={0.02} /></linearGradient></defs><CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" /><XAxis dataKey="date" tickFormatter={value => formatDate(String(value), false)} axisLine={false} tickLine={false} tick={{ fontSize: 8, fill: "#94a3b8" }} minTickGap={24} /><Tooltip contentStyle={{ borderRadius: 10, borderColor: "#e2e8f0", fontSize: 10 }} labelFormatter={value => formatDate(String(value), false)} formatter={value => [`${Number(value).toLocaleString()} credits`, "Total used"]} /><Area type="monotone" dataKey="total_credits" stroke="#4f46e5" strokeWidth={2.5} fill="url(#viktorCreditGradient)" dot={{ r: 2.5, fill: "#fff", stroke: "#4f46e5", strokeWidth: 2 }} activeDot={{ r: 4, fill: "#4f46e5" }} /></AreaChart></ResponsiveContainer> : <div className="flex h-full items-center justify-center text-[10px] text-slate-400">No credit activity in this period.</div>}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/25 dark:text-amber-200"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><div><div className="text-[10px] font-semibold">Workspace credits are unavailable</div><p className="mt-0.5 text-[9px] leading-4">{provider?.error || "Viktor did not return usage data."}</p></div></div>
              )}</PageLoadingBoundary>}
            </section>

            <section aria-labelledby="activity-title">
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div><p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-300">Activity</p><h3 id="activity-title" className="mt-0.5 text-sm font-semibold text-slate-950 dark:text-white">Runs by sheet item</h3></div>
                <label className="relative w-full sm:max-w-sm"><span className="sr-only">Search usage by sheet item</span><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search style, SKU, vendor, queue, or run ID…" className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-9 text-[11px] text-slate-800 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 dark:border-dark-border dark:bg-dark-bg2 dark:text-white" />{query && <button type="button" onClick={() => setQuery("")} aria-label="Clear usage search" className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"><X className="h-3.5 w-3.5" /></button>}</label>
              </div>

              {error && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/25 dark:text-rose-300">{error}</div>}
              {<PageLoadingBoundary compact loading={!!(loading && data.items.length === 0)} skeleton={<BodySkeleton name="Usage" kind="table" labels={["Run","Status","Credits","Duration"]} rows={4} />}>{loading && data.items.length === 0 ? null : <div className={loading ? "opacity-60" : ""}>{data.items.length > 0 ? <UsageTable items={data.items} /> : !error && <div className="rounded-xl border border-dashed border-slate-300 bg-white px-5 py-12 text-center text-xs text-slate-500 dark:border-dark-border dark:bg-dark-bg2">No Viktor activity matches this search.</div>}</div>}</PageLoadingBoundary>}
            </section>
          </div>
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-white px-5 py-2.5 dark:border-dark-border dark:bg-dark-bg2">
          <span className="text-[9px] text-slate-500 dark:text-slate-400">{data.total.toLocaleString()} sheet items · Page {page} of {data.total_pages}</span>
          <div className="flex items-center gap-1"><button type="button" aria-label="Previous usage page" disabled={page <= 1 || loading} onClick={() => setPage(current => Math.max(1, current - 1))} className="tdo-pager-btn">‹</button>{pageNumbers.map(number => <button key={number} type="button" onClick={() => setPage(number)} aria-current={number === page ? "page" : undefined} className={`h-7 min-w-7 rounded-md px-1.5 text-[9px] font-semibold ${number === page ? "bg-indigo-600 text-white" : "border border-slate-200 text-slate-600 dark:border-dark-border dark:text-slate-300"}`}>{number}</button>)}<button type="button" aria-label="Next usage page" disabled={page >= data.total_pages || loading} onClick={() => setPage(current => Math.min(data.total_pages, current + 1))} className="tdo-pager-btn">›</button></div>
        </footer>
      </section>
    </div></PageOverlay>
  );
}
