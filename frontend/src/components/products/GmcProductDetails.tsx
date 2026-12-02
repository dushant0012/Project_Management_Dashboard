import ColorableTable from "../table/ColorableTable";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, Layers3, Package, RefreshCw, XCircle } from "lucide-react";
import { request } from "../../lib/api";
import type { Product } from "../../types";
import GmcIssueCard, { channelName, smallButton, tableHeading, type GmcIssue } from "./GmcIssueCard";
import GmcAllOffers, { type GmcOffer } from "./GmcAllOffers";
import type { GmcSyncStatus } from "./gmcSyncPolling";
import GmcCountrySelect, { gmcCountryLabel } from "./GmcCountrySelect";

type Channel = { name: string; approved: number; disapproved: number; pending: number; unknown: number; offers: number };
type Details = { manual_sync?: boolean; scan?: { complete: boolean; limit: number; scanned_offers: number }; product_id: string; fetched_at: string; sync?: { source: string; interval_hours: number; status: string; last_synced_at: string | null; next_sync_at: string | null; stale: boolean; last_error: string | null }; summary: Partial<Product>; issues: GmcIssue[]; offers: GmcOffer[]; channels: Channel[]; coverage: { requested_offers: number; matched_offers: number; requested_variants: number; matched_variants: number; feed_labels: string[]; unchecked_offers?: string[]; missing_offers: string[]; without_shopping_status: number } };
type Tab = "issues" | "channels" | "offers";

export default function GmcProductDetails({ product, syncStatus, country = "all", onCountryChange, onSynced }: { product: Product; syncStatus?: GmcSyncStatus | null; country?: string; onCountryChange?: (country: string) => void; onSynced?: () => void }) {
  const productId = String(product.tdo_product_id || "");
  const [data, setData] = useState<Details | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showAllIssues, setShowAllIssues] = useState(false);
  const [tab, setTab] = useState<Tab>("issues");
  const generation = useRef(0);
  const fetching = useRef(false);
  const latestData = useRef(data);
  latestData.current = data;
  const id = useId();

  const load = useCallback(async (sync = false) => {
    if (fetching.current) return;
    const current = ++generation.current;
    if (!productId) { setError("This product has no TDO product mapping for a GMC lookup."); return; }
    fetching.current = true;
    setLoading(true);
    setError("");
    try {
      const result = await request<Details>(`/products/gmc-product-details/${encodeURIComponent(productId)}${sync ? "/sync" : ""}?country=${encodeURIComponent(country)}`, sync ? { method: "POST", timeoutMs: 120000 } : undefined);
      if (current === generation.current) {
        setData(result);
        if (sync) onSynced?.();
      }
    } catch (err) {
      if (current === generation.current) setError(err instanceof Error ? err.message : "GMC details could not be loaded.");
    } finally {
      if (current === generation.current) {
        fetching.current = false;
        setLoading(false);
      }
    }
  }, [productId, country]);
  useEffect(() => {
    setData(null);
    setShowAllIssues(false);
    setTab("issues");
  }, [productId]);
  useEffect(() => {
    setData(null);
    void load();
    return () => { generation.current += 1; fetching.current = false; };
  }, [load]);

  useEffect(() => {
    if (syncStatus?.last_synced_at && syncStatus.last_synced_at !== latestData.current?.sync?.last_synced_at) {
      void load();
    }
  }, [syncStatus, load]);

  const summary = data?.summary || product;
  const currentSync = syncStatus || data?.sync;
  const freshManualSync = data?.manual_sync && Date.now() - Date.parse(data.fetched_at) < 12 * 60 * 60 * 1000;
  const visibleIssues = data ? (showAllIssues ? data.issues : data.issues.slice(0, 3)) : [];
  const affectedVariants = data ? new Set(data.issues.flatMap(issue => issue.occurrences.map(row => row.variant_id))).size : 0;
  const tabs = [
    { key: "issues" as const, label: "Issues", count: data?.issues.length || 0, icon: AlertTriangle },
    { key: "channels" as const, label: "Channels", count: data?.channels.length || 0, icon: Layers3 },
    { key: "offers" as const, label: "All offers", count: data?.offers.length || 0, icon: Package },
  ];

  return <div className="isolate min-h-0 overflow-y-auto px-5 pb-4 text-dark-text2 sm:px-6">
    <div className="py-4">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <div className="space-y-1 text-xs text-dark-text3"><span className="inline-flex items-center gap-1.5"><Clock3 size={13} />{data ? `Last synced ${new Date(data.fetched_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "Saved GMC data"}</span><p className="text-[11px]" title={currentSync?.next_sync_at ? `Next sync: ${new Date(currentSync.next_sync_at).toLocaleString()}` : undefined}>Saved in database · Auto-sync every 12 hours{currentSync?.status === "running" ? " · Sync in progress" : ""}</p></div>
      <div className="flex gap-2">
        {onCountryChange && <GmcCountrySelect value={country} onChange={onCountryChange} />}
        <button type="button" onClick={() => void load(true)} title="Fetch current status from Google Merchant Center" disabled={loading || !productId} className={smallButton}><RefreshCw size={13} className={loading ? "animate-spin" : ""} />{loading ? "Syncing…" : "Sync"}</button>
      </div>
    </div>
    {error && <div role="alert" className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">{error}{data && " Previously loaded details remain below."}</div>}
    {!freshManualSync && currentSync && (currentSync.last_error || currentSync.stale) && <p role="status" className="mb-4 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">{currentSync.last_error || "Showing the last saved snapshot while the next background sync is due."}</p>}
    {loading && <p role="status" className="mb-4 text-xs text-dark-text3">Loading issue, variant and country details…</p>}

    <section aria-label="Shopping ads status" className="rounded-xl border border-dark-border bg-dark-bg3/50 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Shopping ads · offers</h3>{data && <p className="text-[11px] text-dark-text3">{data.coverage.matched_variants} variants in GMC · {affectedVariants} with issues</p>}</div>
      <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap">
        {([
          ["Approved", summary.gmc_shopping_approved_count, CheckCircle2, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"],
          ["Disapproved", summary.gmc_shopping_disapproved_count, XCircle, "bg-red-500/10 text-red-700 dark:text-red-300"],
          ["Pending", summary.gmc_shopping_pending_count, Clock3, "bg-sky-500/10 text-sky-700 dark:text-sky-300"],
          ["Unknown", summary.gmc_shopping_unknown_count, AlertTriangle, "bg-dark-bg3 text-dark-text3"],
        ] as const).filter(([label, count]) => label === "Approved" || label === "Disapproved" || Number(count) > 0).map(([label, count, Icon, color]) => <div key={label} title={`${count || 0} ${label.toLowerCase()} Shopping ads offers`} className="flex min-w-0 items-center gap-3 rounded-lg border border-dark-border bg-dark-bg2 px-4 py-3 sm:min-w-[170px]"><span className={`rounded-lg p-2 ${color}`}><Icon size={18} /></span><div><div className="text-xl font-bold leading-tight tabular-nums text-dark-text">{count || 0}</div><div className="mt-1 text-[11px] text-dark-text3">{label} offers</div></div></div>)}
      </div>
    </section>
    </div>

    {data && <>
      <div role="tablist" aria-label="GMC product information" className="sticky top-0 z-20 -mx-5 mb-4 flex gap-1 border-b border-dark-border bg-dark-bg2 px-5 pt-2 sm:-mx-6 sm:px-6">
        {tabs.map(({ key, label, count, icon: Icon }, index) => <button key={key} id={`${id}-${key}`} type="button" role="tab" tabIndex={tab === key ? 0 : -1} aria-selected={tab === key} aria-controls={`${id}-panel`} onClick={() => setTab(key)} onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          setTab(tabs[next].key);
          document.getElementById(`${id}-${tabs[next].key}`)?.focus();
        }} className={`flex items-center gap-2 border-b-2 px-3 py-3 text-xs font-semibold transition-colors sm:px-4 ${tab === key ? "border-indigo-500 text-indigo-600 dark:text-indigo-300" : "border-transparent text-dark-text3 hover:text-dark-text"}`}><Icon size={14} className="hidden sm:block" />{label}<span className={`rounded-md px-1.5 py-0.5 text-[10px] tabular-nums ${tab === key ? "bg-indigo-500/10" : "bg-dark-bg3"}`}>{count}</span></button>)}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} tabIndex={0}>
        {tab === "issues" && <section>
          <p className="mb-4 text-xs leading-relaxed text-dark-text3">Showing {gmcCountryLabel(country)}. Status counts are Shopping ads offers; issues include all channels and warnings for the selected country.</p>
          {!data.issues.length && <div className="flex items-center gap-3 rounded-xl border border-dark-border bg-dark-bg3/40 p-5 text-sm">{data.offers.length ? <CheckCircle2 size={20} className="text-emerald-600" /> : <Package size={20} />}{data.offers.length ? `No issues returned for the checked ${gmcCountryLabel(country)} offers.` : `No saved GMC offers for ${gmcCountryLabel(country)}.`}</div>}
          <div className="space-y-3">{visibleIssues.map((issue, index) => <GmcIssueCard key={`${productId}:${issue.code}:${index}`} issue={issue} />)}</div>
          {data.issues.length > 3 && <button type="button" onClick={() => setShowAllIssues(value => !value)} aria-expanded={showAllIssues} className={`${smallButton} mt-4`}>{showAllIssues ? "Show fewer issues" : `Show all ${data.issues.length} issues`}</button>}
        </section>}
        {tab === "channels" && <section>
          <p className="mb-4 text-xs text-dark-text3">Offer status by channel. The same offer may appear in several channels and have different statuses by country.</p>
          <div className="overflow-x-auto rounded-xl border border-dark-border"><ColorableTable id="products-GmcProductDetails-1"><table className="w-full text-left text-xs"><thead className="bg-dark-bg2"><tr>{["Channel", "Offers", "Approved", "Disapproved", "Pending", "Unknown"].map(label => <th key={label} className={tableHeading}>{label}</th>)}</tr></thead><tbody>{data.channels.map(channel => <tr key={channel.name} className="border-t border-dark-border/50 hover:bg-dark-bg3/50 h-10"><td className="px-2 py-2 font-medium text-dark-text">{channelName(channel.name)}</td>{(["offers", "approved", "disapproved", "pending", "unknown"] as const).map(key => <td key={key} className={`px-2 py-2 tabular-nums ${channel[key] && key === "disapproved" ? "font-semibold text-red-700 dark:text-red-300" : channel[key] && key === "approved" ? "font-semibold text-emerald-700 dark:text-emerald-300" : "text-dark-text3"}`}>{channel[key]}</td>)}</tr>)}</tbody></table></ColorableTable></div>
        </section>}
        {tab === "offers" && <GmcAllOffers key={`${productId}:${country}`} offers={data.offers} />}
      </div>
      <details className="mt-5 border-t border-dark-border pt-4 text-xs text-dark-text3">
        <summary className="cursor-pointer font-medium">Check coverage · {data.coverage.matched_offers} offers returned</summary>
        <div className="mt-3 space-y-2 rounded-lg bg-dark-bg3/60 p-4 leading-relaxed">
          <p>{data.coverage.matched_offers} of {data.coverage.requested_offers} requested offers returned · {data.coverage.matched_variants} matched variants · {data.issues.reduce((total, issue) => total + issue.count, 0)} issue reports.</p>
          <p>Checked {data.coverage.requested_variants} saved TDO variants across feed labels {data.coverage.feed_labels.join(", ")}.</p>
          <p>{data.coverage.without_shopping_status} returned offers have no Shopping ads status. An offer can have different statuses in different countries.</p>
          {!!data.coverage.unchecked_offers?.length && <p>{data.coverage.unchecked_offers.length} expected offer combinations were not checked in this capped scan. They are not treated as missing or approved.</p>}
          <p>Reports count the same issue separately for each offer and channel; they are not unique product counts.</p>
          {data.coverage.missing_offers.length > 0 && <details className="border-t border-dark-border pt-2"><summary className="cursor-pointer font-medium">Requested offers not returned ({data.coverage.missing_offers.length})</summary><p className="my-2">These feed-label and variant combinations were not found. They are not counted as approved or disapproved.</p><div className="max-h-40 overflow-auto break-all font-mono text-[10px]">{data.coverage.missing_offers.map(offerId => <div key={offerId} className="py-1">{offerId}</div>)}</div></details>}
        </div>
      </details>
    </>}
  </div>;
}
