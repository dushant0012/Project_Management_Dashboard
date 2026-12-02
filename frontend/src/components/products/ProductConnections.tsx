import { useEffect, useState } from "react";
import { ClipboardList, Database, ExternalLink, Package, RefreshCw, Search, Shield, ShoppingBag } from "lucide-react";
import { api } from "../../lib/api";
import ConnectedStoresCard from "./ConnectedStoresCard";
import { BULK_TAG_SHEET_URL } from "../../pages/products/constants";

export type BulkTagReadEvidence = {
  checkedAt: string;
  groups: Array<{ range: string; count: number; received: boolean; fallback: boolean }>;
};

type Diagnostics = Awaited<ReturnType<typeof api.getProductConnectionDiagnostics>>;
const dateLabel = (value: string) => {
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString(undefined, { timeZoneName: "short" });
};

export default function ProductConnections({ bulkTags, onRefreshTags }: { bulkTags: BulkTagReadEvidence | null; onRefreshTags: () => void }) {
  const [data, setData] = useState<Diagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    api.getProductConnectionDiagnostics().then(value => { if (active) setData(value); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refresh]);
  const received = bulkTags?.groups.filter(group => group.received).length ?? 0;
  const refreshSources = () => { setRefresh(value => value + 1); onRefreshTags(); };
  const byId = new Map(data?.sources.map(source => [source.id, source]));
  const badge = (label: string, available: boolean) => <div className={`flex items-center gap-1 border text-[9px] px-2 py-0.5 rounded-full font-bold ${available ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" : "bg-amber-500/10 text-amber-400 border-amber-500/20"}`}>
    <span className={`w-1.5 h-1.5 rounded-full ${available ? "bg-emerald-400" : "bg-amber-400"}`} />{label}
  </div>;
  const statusBadge = (ids: string[]) => {
    const sources = ids.map(id => byId.get(id));
    if (loading) return badge("Checking", false);
    if (error || sources.some(source => !source)) return badge("Not verified", false);
    const available = sources.filter(source => source?.status === "saved_data").length;
    const label = available === ids.length ? "Saved data available" : available ? "Partial data" : sources.some(source => source?.status === "not_verified") ? "Live read not verified" : sources.some(source => source?.status === "unavailable") ? "Evidence unavailable" : "No saved data";
    return badge(label, available === ids.length);
  };
  const lastSynced = (ids: string[]) => <div className="mt-2 space-y-1 text-[10px] text-dark-text3" title="Latest saved data update, separate from when connection evidence was checked.">
    {ids.map(id => {
      const source = byId.get(id);
      return <p key={id}>Last data sync{ids.length > 1 ? ` (${source?.name ?? id.toUpperCase()})` : ""}: <span className="font-semibold text-dark-text2">{source?.last_saved_at ? dateLabel(source.last_saved_at) : loading ? "Checking..." : "Not recorded"}</span></p>;
    })}
  </div>;
  const sourceDetails = (ids: string[]) => lastSynced(ids);
  const sheetBadge = () => badge(!bulkTags ? "Checking" : received === bulkTags.groups.length && !bulkTags.groups.some(group => group.fallback) ? "Data received" : received ? "Partial / fallback" : "Read failed / fallback", !!bulkTags && received === bulkTags.groups.length && !bulkTags.groups.some(group => group.fallback));
  const sheetDetails = () => <p className="mb-2 text-[10px] text-dark-text3">Last successful sheet read: <span className="font-semibold text-dark-text2">{bulkTags && received > 0 ? dateLabel(bulkTags.checkedAt) : !bulkTags ? "Checking..." : "Not recorded"}</span></p>;
  return (
                  <div className="space-y-4">
                    <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
                      <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
                      <div>
                        <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
                        <p className="text-[11px] text-dark-text3 mt-0.5">
                          This page pulls real-time and cached data from the following third-party integrations and platforms. Saved data does not verify live API access.
                        </p>
                      </div>
                      <button type="button" disabled={loading || !bulkTags} onClick={refreshSources} className="btn-secondary ml-auto shrink-0 text-[10px]" aria-label="Refresh connection evidence"><RefreshCw size={12} className={loading ? "animate-spin" : ""} />Refresh</button>
                    </div>
                    {error && <p role="alert" className="text-[11px] text-red-500">Could not refresh connection evidence. Status is not verified. <button type="button" onClick={refreshSources} className="underline">Retry</button></p>}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="lg:col-span-2"><ConnectedStoresCard /></div>
                      {/* Local SQLite Database */}
                      <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                              <Database size={15} className="text-indigo-400" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-dark-text">SQLite Database (data.db)</h4>
                              <p className="text-[9px] text-dark-text3">Local SQL database storage</p>
                            </div>
                          </div>
                          {statusBadge(["database"])}
                        </div>
                        <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                          Connects directly to the local database to query tracked product metadata, return rates, 90-day units sold, and suggested inventory tagging.
                        </p>
                        {sourceDetails(["database"])}

                      </div>

                      {/* Products Bulk Tags Sheet */}
                      <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
                              <ClipboardList size={15} className="text-violet-300" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-dark-text">Products Bulk Tags Sheet</h4>
                              <p className="text-[9px] text-dark-text3">All Tags curated menu source</p>
                            </div>
                          </div>
                          {sheetBadge()}
                        </div>
                        <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                          Loads the curated All Tags groups used by Bulk Push: Top from A1:A23, Best from C1:C17, Pin from E1:E17, No from F1:F17, and Collection Tag from K2:K16.
                        </p>
                        {sheetDetails()}
                        <a href={BULK_TAG_SHEET_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[10px] font-bold text-violet-300 hover:text-violet-200">
                          Open sheet <ExternalLink size={11} />
                        </a>
                      </div>
                      {/* Shopify REST & GraphQL */}
                      <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                              <ShoppingBag size={15} className="text-emerald-400" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-dark-text">Shopify API</h4>
                              <p className="text-[9px] text-dark-text3">Admin REST &amp; GraphQL Engine</p>
                            </div>
                          </div>
                          {statusBadge(["tdo", "wdo", "kos", "im"])}
                        </div>
                        <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                          Queries real-time storefront multi-store inventory counts, size variations, variant active pricing, and syncs status across all 4 Shopify domains.
                        </p>
                        {sourceDetails(["tdo", "wdo", "kos", "im"])}

                      </div>

                      {/* Faire API */}
                      <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                              <Package size={15} className="text-amber-300" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-dark-text">Faire API</h4>
                              <p className="text-[9px] text-dark-text3">Marketplace product data</p>
                            </div>
                          </div>
                          {statusBadge(["faire", "faire_im"])}
                        </div>
                        <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                          Reads Faire marketplace product matches, variant availability, 30-day sold counts, and pushes approved Faire price updates separately from Shopify.
                        </p>
                        {sourceDetails(["faire", "faire_im"])}

                      </div>

                      {/* Redo API */}
                      <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-teal-500/10 flex items-center justify-center">
                              <RefreshCw size={15} className="text-teal-300" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-dark-text">Redo API</h4>
                              <p className="text-[9px] text-dark-text3">Returns protection &amp; operations</p>
                            </div>
                          </div>
                          {statusBadge(["redo"])}
                        </div>
                        <p className="text-[10px] text-dark-text3 mb-3 leading-relaxed">
                          Pulls Redo return records, return status, refund/exchange context, store-level return metrics, and return workflow data.
                        </p>
                        {sourceDetails(["redo"])}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[9px]">
                          <div className="rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5">
                            <span className="block uppercase text-dark-text3">Base URL</span>
                            <span className="font-semibold text-dark-text">REDO_BASE_URL</span>
                          </div>
                          <div className="rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5">
                            <span className="block uppercase text-dark-text3">Auth</span>
                            <span className="font-semibold text-dark-text">REDO_API</span>
                          </div>
                          <div className="rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5">
                            <span className="block uppercase text-dark-text3">Store</span>
                            <span className="font-semibold text-dark-text">REDO_STORE_ID</span>
                          </div>
                        </div>
                      </div>
                      {/* Google Analytics 4 */}
                      <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                        <div className="flex items-center justify-between mb-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                              <Search size={15} className="text-indigo-400" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-dark-text">Google Analytics 4</h4>
                              <p className="text-[9px] text-dark-text3">Product Detail traffic stats</p>
                            </div>
                          </div>
                          {statusBadge(["ga4"])}
                        </div>
                        <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                          Pulls organic and paid product pageviews, aggregate click stats, and conversion milestones over 30d, 60d, 90d, and 12m periods.
                        </p>
                        {sourceDetails(["ga4"])}

                      </div>
                    </div>
                  </div>
  );
}
