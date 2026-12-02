import ColorableTable from "../table/ColorableTable";
import "../ui/PageSkeleton.css";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import React, { useState, useEffect, useMemo } from "react";
import { Search, RefreshCw, X, ShieldAlert, CheckCircle, AlertTriangle, HelpCircle, ExternalLink, Shield } from "lucide-react";
import { api } from "../../lib/api";
import GoogleListingHealthBoard from "./GoogleListingHealthBoard";

interface Issue {
  name: string;
  category: string;
  source: string;
  current: string;
  expected: string;
  fix: string;
  severity: "critical" | "warning";
  priority: string;
  google_issue_code: string | null;
  google_raw_message: string | null;
  variant_skus: string[];
}

interface GroupedProduct {
  sku: string;
  title: string;
  vendor: string;
  health: "critical" | "attention" | "healthy" | "notchecked";
  google: "critical" | "attention" | "healthy" | "notchecked";
  shopify: "critical" | "attention" | "healthy" | "notchecked";
  priority: string;
  issues: Issue[];
  assignee?: { id: number; name: string } | null;
  google_status?: {
    free: string;
    shopping: string;
    display: string;
  };
}

interface GMCChannelStatus {
  label: string;
  status: string;
  items?: Array<Record<string, any>>;
}

interface GMCIssue {
  variantSkus?: string[];
  productIds?: string[];
  code?: string;
  attributeName?: string;
  destination?: string;
  description?: string;
  detail?: string;
  resolution?: string;
  servability?: string;
  documentation?: string;
  applicableCountries?: string[];
}

interface GMCVariantStatus {
  variantSku: string;
  mappingStatus: "mapped" | "unavailable" | "not_found_in_gmc" | string;
  message?: string;
  shopifyProductId?: string;
  shopifyVariantId?: string;
  foundGmcProductIds?: string[];
}

interface GMCStatusResponse {
  channels?: {
    freeListings?: GMCChannelStatus;
    shoppingAds?: GMCChannelStatus;
    displayAds?: GMCChannelStatus;
  };
  issues?: GMCIssue[];
  variants?: GMCVariantStatus[];
  error?: string | null;
}

interface Props {
  auth: any;
  canViewDetails?: boolean;
  canAssign?: boolean;
  canViewAssign?: boolean;
  canViewGmc?: boolean;
  canRefresh?: boolean;
  canViewFix?: boolean;
}


const STATUS_CONFIG = {
  critical: { label: "Critical", color: "#e0524a", bg: "rgba(224,82,74,0.12)" },
  attention: { label: "Needs attention", color: "#e0a83c", bg: "rgba(224,168,60,0.14)" },
  healthy: { label: "Healthy", color: "#4caf7d", bg: "rgba(76,175,125,0.14)" },
  notchecked: { label: "Not checked", color: "#8892a6", bg: "rgba(136,146,166,0.14)" },
};

export default function GoogleListingHealthTab({ auth, canViewDetails = true, canAssign = true, canViewAssign = true, canViewGmc = true, canRefresh = true, canViewFix = true }: Props) {
  const [products, setProducts] = useState<GroupedProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [selectedProduct, setSelectedProduct] = useState<GroupedProduct | null>(null);
  const [lastRefresh, setLastRefresh] = useState<string>("");
  const [period, setPeriod] = useState<string>("Weekly Audit");

  const [people, setPeople] = useState<Array<{ id: number; name: string }>>([]);
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);

  useEffect(() => {
    if (!canViewDetails) setSelectedProduct(null);
  }, [canViewDetails]);

  const triggerToast = (message: string, type: "success" | "error" = "success") => {
    setToast({ message, type });
    // Clear toast after 3 seconds
    const timer = setTimeout(() => {
      setToast(curr => curr?.message === message ? null : curr);
    }, 3000);
    return () => clearTimeout(timer);
  };

  const loadUsers = async () => {
    if (!canViewAssign || !canViewDetails) return;
    try {
      const res = await api.listingHealth.getUsers();
      if (res) {
        setPeople(res);
      }
    } catch (e) {
      console.error("Failed to load users:", e);
    }
  };

  const loadData = async (force: boolean = false) => {
    if (force && !canRefresh) return;
    setLoading(true);
    setError("");
    try {
      const res = await api.listingHealth.getListingHealth(force);
      if (res) {
        setProducts(res.products || []);
        setPeriod(res.period || "Weekly Audit");
        setLastRefresh(new Date().toLocaleTimeString());
      }
    } catch (e: any) {
      console.error(e);
      setError("Unable to load product issues.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData(false);
  }, []);

  useEffect(() => {
    if (canViewAssign && canViewDetails) void loadUsers();
    else setPeople([]);
  }, [canViewAssign, canViewDetails]);

  // Save assignee helper
  const handleAssign = async (
    sku: string,
    userId: number | null,
    productTitle: string,
    vendor: string,
    issues: any[],
    health: string
  ) => {
    if (!canAssign || !canViewAssign || !canViewDetails) return;
    try {
      const res = await api.listingHealth.assignIssue({
        parentSku: sku,
        userId,
        productTitle,
        vendor,
        issues,
        health
      });
      
      // Update local product state immediately
      setProducts(prevProducts =>
        prevProducts.map(p => {
          if (p.sku === sku) {
            return {
              ...p,
              assignee: res ? { id: res.id, name: res.name } : null
            };
          }
          return p;
        })
      );
      
      // Also update selectedProduct if open
      setSelectedProduct(prevSelected => {
        if (prevSelected && prevSelected.sku === sku) {
          return {
            ...prevSelected,
            assignee: res ? { id: res.id, name: res.name } : null
          };
        }
        return prevSelected;
      });
      
      const assignedName = res ? res.name : "Unassigned";
      triggerToast(userId === null ? "Issue set to Unassigned" : `Assigned to ${assignedName}`, "success");
    } catch (e: any) {
      console.error(e);
      triggerToast("Failed to assign issue. Please try again.", "error");
    }
  };

  // Derive counts
  const counts = useMemo(() => {
    const c = { critical: 0, attention: 0, healthy: 0, notchecked: 0 };
    products.forEach((p) => {
      if (p.health === "critical") c.critical++;
      else if (p.health === "attention") c.attention++;
      else if (p.health === "healthy") c.healthy++;
      else c.notchecked++;
    });
    return c;
  }, [products]);

  // Search and status filtering
  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      // 1. Status Filter
      if (filter !== "all" && p.health !== filter) return false;

      // 2. Search
      if (search.trim()) {
        const q = search.toLowerCase();
        const skuMatch = p.sku.toLowerCase().includes(q);
        const titleMatch = p.title.toLowerCase().includes(q);
        const vendorMatch = p.vendor.toLowerCase().includes(q);
        if (!skuMatch && !titleMatch && !vendorMatch) return false;
      }
      return true;
    });
  }, [products, filter, search]);

  return (
    <PageLoadingBoundary skeletonKey="product_errors" name="Listing Health" tab="listing_health" contentOnly loading={loading && !lastRefresh} error={!!error && !lastRefresh}>
    <div className="space-y-5 select-none relative" id="listing-health-dashboard-root">
      {/* Toast Notification */}
      {toast && (
        <div 
          className={`fixed top-4 right-4 z-[100000] px-4 py-3 rounded-lg shadow-xl flex items-center gap-2 border text-xs font-semibold ${
            toast.type === "success" 
              ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400" 
              : "bg-red-500/10 border-red-500/20 text-red-400"
          }`}
          id="lh-toast-notification"
        >
          <span>{toast.message}</span>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-center gap-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <ShieldAlert size={14} aria-hidden /><span className="flex-1">{error}</span>
          <button type="button" onClick={() => loadData(false)} className="btn-secondary border border-dark-border px-3 py-1">Retry</button>
        </div>
      )}
      <GoogleListingHealthBoard products={filteredProducts} total={products.length} search={search} onSearch={setSearch} onOpen={setSelectedProduct}
        fetchedAt={lastRefresh || null} refreshing={loading} onRefresh={() => { if (canRefresh) void loadData(true); }} />

      {/* Modal Popup Details */}
      {canViewDetails && selectedProduct && (
        <DetailsModal
          product={selectedProduct}
          canAssign={canAssign}
          canViewAssign={canViewAssign}
          canViewGmc={canViewGmc}
          canViewFix={canViewFix}
          onClose={() => setSelectedProduct(null)}
          people={people}
          onAssign={handleAssign}
        />
      )}
    </div>
    </PageLoadingBoundary>
  );
}

/* Modal Inner Subcomponent */
interface ModalProps {
  product: GroupedProduct;
  canAssign: boolean;
  canViewAssign: boolean;
  canViewGmc: boolean;
  canViewFix: boolean;
  onClose: () => void;
  people: Array<{ id: number; name: string }>;
  onAssign: (
    sku: string,
    userId: number | null,
    productTitle: string,
    vendor: string,
    issues: any[],
    health: string
  ) => void;
}

function DetailsModal({ product, onClose, people, onAssign, canAssign, canViewAssign, canViewGmc, canViewFix }: ModalProps) {
  const [requestedTab, setActiveTab] = useState<"fix" | "google" | "assign">("fix");
  const allowedTabs = (["fix", "google", "assign"] as const).filter(tab => tab === "fix" ? canViewFix : tab === "google" ? canViewGmc : canViewAssign);
  const activeTab = allowedTabs.includes(requestedTab) ? requestedTab : allowedTabs[0];
  const [gmcStatus, setGmcStatus] = useState<GMCStatusResponse | null>(null);
  const [gmcLoading, setGmcLoading] = useState(false);
  const [gmcError, setGmcError] = useState("");

  useEffect(() => {
    if (!canViewGmc) setGmcStatus(null);
  }, [canViewGmc]);

  // Handle escape key listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const assignee = product.assignee?.name || "Unassigned";

  // Sort critical first, then warnings
  const sortedIssues = useMemo(() => {
    return [...product.issues].sort((a, b) => {
      const aVal = a.severity === "critical" ? 0 : 1;
      const bVal = b.severity === "critical" ? 0 : 1;
      return aVal - bVal;
    });
  }, [product.issues]);

  const affectedVariantSkus = useMemo(() => {
    const seen = new Set<string>();
    const skus: string[] = [];
    product.issues.forEach((issue) => {
      issue.variant_skus.forEach((sku) => {
        const trimmed = sku.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          skus.push(trimmed);
        }
      });
    });
    return skus;
  }, [product.issues]);

  const loadGmcStatus = async () => {
    if (!canViewGmc || gmcLoading) return;
    setGmcLoading(true);
    setGmcError("");
    try {
      const response = await api.listingHealth.getGmcStatus(product.sku, affectedVariantSkus);
      setGmcStatus(response || { error: "Empty response" });
      setGmcError(response?.error || "");
    } catch (e: any) {
      console.error(e);
      setGmcError("Unable to load live Google Merchant Center status.");
      setGmcStatus({ error: "Failed to fetch status" });
    } finally {
      setGmcLoading(false);
    }
  };

  useEffect(() => {
    if (canViewGmc && activeTab === "google" && !gmcStatus && !gmcLoading) {
      loadGmcStatus();
    }
  }, [activeTab, gmcStatus, gmcLoading, canViewGmc]);

  const totalIssuesCount = product.issues.reduce((acc, i) => acc + i.variant_skus.length, 0);

  const checkedCount = gmcStatus?.variants?.filter(v => v.mappingStatus === "mapped" || v.mappingStatus === "not_found_in_gmc").length || 0;
  const totalVariantsCount = gmcStatus?.variants?.length || 0;
  const unmappedCount = gmcStatus?.variants?.filter(v => v.mappingStatus === "unavailable").length || 0;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-[rgba(15,23,42,0.34)] dark:bg-[rgba(0,0,0,0.78)] backdrop-blur-md z-[9999] flex items-center justify-center p-4 transition-all"
      id="lh-modal-overlay"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-dark-bg2 border border-dark-border rounded-2xl w-full max-w-4xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
        id="lh-modal-content"
      >
        {/* Modal Header */}
        <div className="bg-slate-950 dark:bg-slate-900 border-b border-dark-border p-5 relative select-none">
          <button
            onClick={onClose}
            className="absolute top-4 right-4 text-dark-text3 hover:text-dark-text w-6 h-6 flex items-center justify-center rounded-full hover:bg-dark-bg3 transition-colors text-lg"
            id="lh-modal-close-btn"
          >
            ×
          </button>
          <div className="text-[10px] tracking-wider text-emerald-400 font-bold uppercase mb-1">
            {product.sku} • {product.vendor}
          </div>
          <h3 className="text-base font-bold text-dark-text pr-8">{product.title}</h3>
          
          <div className="flex flex-wrap gap-2.5 items-center mt-3">
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider"
              style={{
                color: STATUS_CONFIG[product.health].color,
                backgroundColor: STATUS_CONFIG[product.health].bg
              }}
            >
              Health: {STATUS_CONFIG[product.health].label}
            </span>
            <span className="text-[11px] text-dark-text3">
              Priority: <strong className="text-dark-text2">{product.priority}</strong>
            </span>
            <span className="text-[11px] text-dark-text3">
              Issues: <strong className="text-dark-text2">{totalIssuesCount} total</strong>
            </span>
            <span className="text-[11px] text-dark-text3 ml-auto">
              Assigned: <strong className="text-emerald-400">{assignee}</strong>
            </span>
          </div>
        </div>

        {/* Modal Tabs navigation */}
        <div className="flex border-b border-dark-border bg-dark-bg3/20">
          {[
            { id: "fix", label: "What to fix" },
            { id: "google", label: "Google status" },
            { id: "assign", label: "Assign" }
          ].filter(tab => tab.id === "google" ? canViewGmc : tab.id === "assign" ? canViewAssign : canViewFix).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`flex-1 py-3 text-xs font-semibold border-b-2 text-center transition-all ${
                activeTab === tab.id
                  ? "border-emerald-500 text-emerald-400 bg-emerald-500/5"
                  : "border-transparent text-dark-text3 hover:text-dark-text2"
              }`}
              id={`lh-modal-tab-${tab.id}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Modal Body (Scrollable) */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4 max-h-[72vh]">
          {!activeTab && <p className="text-xs text-dark-text3">No detail tabs are available with your current access.</p>}
          {/* TAB 1: What to fix */}
          {activeTab === "fix" && (
            <div className="space-y-4">
              {product.issues.length === 0 ? (
                <div className="text-center py-10 text-xs text-dark-text3">
                  No open issues. This listing is healthy.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {sortedIssues.map((issue, idx) => (
                    <IssueCard key={idx} issue={issue} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Google status */}
          {canViewGmc && activeTab === "google" && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-bold text-dark-text">Live Google Merchant Center</h4>
                  <p className="text-[10px] text-dark-text3 mt-0.5">
                    {affectedVariantSkus.length} exact affected variants checked by SKU.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadGmcStatus}
                  disabled={gmcLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold bg-dark-bg3 border border-dark-border text-dark-text2 hover:bg-dark-bg2 transition-all text-[11px]"
                 aria-busy={gmcLoading}>
                  <RefreshCw size={12} />
                   {gmcLoading ? "Working…" : "Retry"} </button>
              </div>

              <div className="bg-indigo-500/10 border border-indigo-500/20 rounded-xl p-3.5 text-xs text-indigo-300 leading-relaxed select-none">
                💡 <span className="font-semibold text-indigo-200">Notice:</span> Google Merchant Center integration is currently in progress. Live Google status and diagnostics will appear here once the integration is connected.
              </div>

              {gmcError && (
                <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl p-3">
                  {gmcError}
                </div>
              )}

              {gmcStatus && totalVariantsCount > 0 && (
                <div className="text-[11px] text-dark-text3 space-y-1 bg-dark-bg3/10 p-3 rounded-xl border border-dark-border/40 select-none">
                  <div>
                    <span className="font-bold text-dark-text2">{checkedCount} of {totalVariantsCount}</span> variants checked live.
                  </div>
                  {unmappedCount > 0 && (
                    <div className="text-amber-400/90 font-semibold">
                      ⚠ {unmappedCount} variant{unmappedCount === 1 ? "" : "s"} could not be checked because Shopify/GMC mapping was unavailable.
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  gmcStatus?.channels?.freeListings || { label: "Free Listings", status: "Unavailable" },
                  gmcStatus?.channels?.shoppingAds || { label: "Shopping Ads", status: "Unavailable" },
                  gmcStatus?.channels?.displayAds || { label: "Display Ads", status: "Unavailable" }
                ].map((channel) => (
                  <GoogleChannelCard key={channel.label} channel={channel} loading={gmcLoading && !gmcStatus} />
                ))}
              </div>

              <div>
                <h4 className="text-xs font-bold text-dark-text mb-2.5">Variant Mapping</h4>
                {gmcLoading && !gmcStatus ? (
                  <div className="tdo-skeleton-surface grid grid-cols-1 sm:grid-cols-2 gap-3" role="status" aria-live="polite" aria-busy="true" aria-label="Loading content" >
                    {[...Array(4)].map((_, idx) => (
                      <div key={idx} className="bg-dark-bg3/30 border border-dark-border/80 rounded-xl p-3 space-y-2">
                        <div className="h-3.5 bg-dark-bg3/65 rounded w-1/3" />
                        <div className="h-2.5 bg-dark-bg3/35 rounded w-2/3" />
                      </div>
                    ))}
                  </div>
                ) : !gmcStatus?.variants?.length ? (
                  <p className="text-xs text-dark-text3 italic">No affected variant SKUs available for GMC lookup.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {gmcStatus.variants.map((variant) => (
                      <div key={variant.variantSku} className="bg-dark-bg3/30 border border-dark-border/80 rounded-xl p-3 text-[10px] flex flex-col justify-between min-h-[60px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-dark-text2">{variant.variantSku}</span>
                          <span className={`px-1.5 py-0.5 rounded font-bold uppercase text-[9px] ${
                            variant.mappingStatus === "mapped"
                              ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                              : "bg-slate-500/10 text-dark-text3 border border-dark-border"
                          }`}>
                            {variant.mappingStatus === "mapped" ? "Mapped" : "Unable to check"}
                          </span>
                        </div>
                        <div className="mt-1 text-dark-text3 leading-relaxed">
                          {variant.mappingStatus === "mapped"
                            ? (variant.message || `Shopify variant ${variant.shopifyVariantId || "Not provided by GMC"}`)
                            : "We couldn't match this variant to its Shopify product/variant record, so live Google Merchant Center data could not be retrieved."
                          }
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="text-xs font-bold text-dark-text mb-2.5">Raw Google Messages</h4>
                {gmcLoading && !gmcStatus ? (
                  <div className="tdo-skeleton-surface space-y-2" role="status" aria-live="polite" aria-busy="true" aria-label="Loading content" >
                    {[...Array(2)].map((_, idx) => (
                      <div key={idx} className="bg-dark-bg3/40 border border-dark-border/80 rounded-xl p-3.5 space-y-2">
                        <div className="h-3 bg-dark-bg3/60 rounded w-1/3" />
                        <div className="h-6 bg-slate-950 p-2.5 rounded-lg border border-dark-border tdo-skeleton-surface w-full"  role="status" aria-live="polite" aria-busy="true" aria-label="Loading content" />
                      </div>
                    ))}
                  </div>
                ) : unmappedCount === totalVariantsCount && totalVariantsCount > 0 ? (
                  <p className="text-xs text-dark-text3 italic">Live GMC data unavailable for this variant.</p>
                ) : !gmcStatus?.issues?.length ? (
                  <p className="text-xs text-dark-text3 italic">No current Google item-level issues.</p>
                ) : (
                  <div className="space-y-2">
                    {gmcStatus.issues.map((issue, idx) => (
                      <GoogleIssueCard key={idx} issue={issue} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: Assign */}
          {canViewAssign && activeTab === "assign" && (
            <div className="space-y-5 select-none">
              <div>
                <h4 className="text-xs font-bold text-dark-text mb-2.5">Assigned to</h4>
                <div className="flex flex-wrap gap-2">
                  {[...people, { id: null, name: "Unassigned" }].map((p) => {
                    const isSelected = p.id === (product.assignee?.id ?? null);
                    return (
                      <button
                        key={p.id ?? "unassigned"}
                        type="button"
                        disabled={!canAssign}
                        onClick={() => canAssign && onAssign(product.sku, p.id, product.title, product.vendor, product.issues, product.health)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                          isSelected
                            ? "bg-emerald-500 border-emerald-500 text-white shadow-sm font-bold"
                            : "bg-dark-bg3/60 border-dark-border text-dark-text2 hover:bg-dark-bg3"
                        }`}
                        id={`lh-assignee-${p.name}`}
                      >
                        {p.name}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[10px] text-dark-text3 mt-3.5 italic bg-indigo-500/5 border border-indigo-500/10 p-2.5 rounded-lg">
                  * Note: Assignment is synchronized with the database and linked to the Work Orders system.
                </p>
              </div>

              <div>
                <h4 className="text-xs font-bold text-dark-text mb-2.5">Issue Ownership</h4>
                <div className="border border-dark-border/80 rounded-xl overflow-hidden">
                  <ColorableTable id="GoogleListingHealthTab-2"><table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-dark-bg2 border-b-2 border-dark-border text-[10px] text-dark-text3 uppercase font-semibold">
                        <th className="px-2 py-2.5">Issue Name</th>
                        <th className="px-2 py-2.5 text-right w-[110px]">Source</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-dark-border/50 text-dark-text2">
                      {product.issues.map((issue, idx) => (
                        <tr key={idx} className="hover:bg-dark-bg3/50 transition-colors h-10">
                          <td className="px-2 py-2">{issue.name}</td>
                          <td className="px-2 py-2 text-right text-dark-text3 font-semibold">{issue.source}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table></ColorableTable>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="bg-slate-950 dark:bg-slate-900 border-t border-dark-border px-5 py-3.5 flex justify-between items-center select-none text-[11px] text-dark-text3">
          <span>Assigned to: <strong className="text-emerald-400">{assignee}</strong></span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg font-bold bg-dark-bg3 border border-dark-border text-dark-text2 hover:bg-dark-bg2 transition-all"
            id="lh-modal-footer-close"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function formatGmcStatus(status: string) {
  if (!status) return "Unavailable";
  const s = status.toLowerCase();
  if (s === "unavailable") return "Unavailable";
  if (s === "unable to check live gmc status") return "Unable to check live GMC status";
  if (s === "not returned by gmc") return "Not returned by GMC";
  if (s === "mixed") return "Mixed";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function GoogleChannelCard({ channel, loading }: { channel: GMCChannelStatus; loading: boolean }) {
  const status = loading ? "Loading..." : formatGmcStatus(channel.status);
  const lowered = status.toLowerCase();
  const color =
    lowered === "approved" ? "text-emerald-400" :
    lowered === "disapproved" ? "text-red-400" :
    lowered === "pending" || lowered === "limited" ? "text-amber-400" :
    lowered === "mixed" ? "text-amber-400/80" :
    "text-dark-text3";

  return (
    <div className="bg-dark-bg3/30 border border-dark-border/80 rounded-xl p-3">
      <div className="text-[10px] text-dark-text3 font-semibold mb-1 uppercase tracking-wider">{channel.label}</div>
      <div className={`text-xs font-bold ${color}`}>{status}</div>
      {!!channel.items?.length && (
        <div className="mt-2 text-[9px] text-dark-text3">
          {channel.items.length} live destination rows
        </div>
      )}
    </div>
  );
}

function GoogleIssueCard({ issue }: { issue: GMCIssue }) {
  const message = issue.description || issue.detail || "Not provided by GMC";
  return (
    <div className="bg-dark-bg3/40 border border-dark-border/80 rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dark-border/60 pb-2">
        <span className="text-xs font-bold text-emerald-400 font-mono">
          {issue.code || "Not provided by GMC"}
        </span>
        {issue.destination && (
          <span className="px-2 py-0.5 rounded bg-dark-bg3 text-[9px] text-dark-text3 font-bold uppercase tracking-wider">
            {issue.destination}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-[10.5px] text-dark-text3">
        {issue.attributeName && (
          <div>
            Attribute: <strong className="text-dark-text2 font-mono">{issue.attributeName}</strong>
          </div>
        )}
        {issue.servability && (
          <div>
            Servability:{" "}
            <strong className={`font-bold ${
              issue.servability.toLowerCase() === "demoted" || issue.servability.toLowerCase() === "disapproved" 
                ? "text-red-400" 
                : "text-amber-400"
            }`}>
              {issue.servability}
            </strong>
          </div>
        )}
        {issue.resolution && (
          <div>
            Resolution: <strong className="text-dark-text2">{issue.resolution}</strong>
          </div>
        )}
        {issue.applicableCountries && issue.applicableCountries.length > 0 && (
          <div>
            Countries: <strong className="text-dark-text2 font-mono">{issue.applicableCountries.join(", ")}</strong>
          </div>
        )}
      </div>

      <div className="text-[11.5px] text-dark-text2 bg-slate-950/40 p-2.5 rounded-lg border border-dark-border/60 leading-relaxed font-mono">
        {issue.code || "Not provided by GMC"} - {message}
      </div>

      {issue.detail && issue.detail !== issue.description && (
        <div className="text-[11px] text-dark-text3 font-mono bg-slate-950 p-2.5 rounded-lg border border-dark-border leading-relaxed max-h-[80px] overflow-y-auto">
          <div className="text-[9px] text-dark-text3 uppercase font-bold tracking-wider mb-1 font-sans">GMC Detail</div>
          {issue.detail}
        </div>
      )}

      {!!issue.variantSkus?.length && (
        <div className="text-[10px] text-dark-text3 pt-2 border-t border-dark-border/40">
          <span className="font-semibold text-dark-text2">{issue.variantSkus.length} variants affected: </span>
          <div className="flex flex-wrap gap-1 mt-1.5">
            {issue.variantSkus.map((sku) => (
              <span key={sku} className="px-1.5 py-0.5 rounded bg-dark-bg3 border border-dark-border/60 text-[9px] font-mono font-semibold text-dark-text2">
                {sku}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* Issue Card Subcomponent */
function IssueCard({ issue }: { issue: Issue }) {
  const isCrit = issue.severity === "critical";
  return (
    <div className="bg-dark-bg3/20 border border-dark-border/80 rounded-xl p-3.5 space-y-2">
      <div className="flex justify-between items-start gap-2">
        <h5 className="text-xs font-bold text-dark-text2">{issue.name}</h5>
        <span
          className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
            isCrit ? "bg-red-500/10 text-red-400 border border-red-500/20" : "bg-amber-500/10 text-amber-400 border border-amber-500/20"
          }`}
        >
          {isCrit ? "Fix first" : "Warning"}
        </span>
      </div>

      <div className="text-[10px] text-dark-text3">
        Category: <strong className="text-dark-text2">{issue.category}</strong> • Source: <strong className="text-dark-text2">{issue.source}</strong>
      </div>

      <div className="text-[10px] text-dark-text3">
        Priority: <strong className="text-dark-text2">{issue.priority || "N/A"}</strong>
      </div>

      <div className="grid grid-cols-2 gap-4 bg-slate-50 dark:bg-slate-950/40 p-2.5 rounded-lg border border-slate-200 dark:border-dark-border/60 text-xs">
        <div className="text-red-400 font-semibold">
          Current: <span className="text-dark-text2 font-bold block mt-0.5">{issue.current}</span>
        </div>
        <div className="text-emerald-400 font-semibold">
          Expected: <span className="text-dark-text2 font-bold block mt-0.5">{issue.expected}</span>
        </div>
      </div>

      {issue.fix && (
        <p className="text-xs leading-relaxed text-dark-text3 bg-emerald-500/5 border border-emerald-500/10 p-2.5 rounded-lg">
          <strong className="text-emerald-400">How to fix:</strong> {issue.fix}
        </p>
      )}

      {/* Affected variants count & SKUs */}
      <div className="pt-2.5 border-t border-dark-border/40 space-y-1.5">
        <div className="text-[10px] font-semibold text-dark-text2">
          {issue.variant_skus.length} variant{issue.variant_skus.length === 1 ? "" : "s"} affected:
        </div>
        <div className="flex flex-wrap gap-1.5">
          {issue.variant_skus.map((sku) => (
            <span
              key={sku}
              className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium font-mono bg-dark-bg3 border border-dark-border/60 text-dark-text2 select-all hover:border-emerald-500/40 transition-colors"
            >
              {sku}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
