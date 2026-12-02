import { SkBlock } from "./ui/SkeletonPrimitives";
import BodySkeleton from "./loading/BodySkeleton";
import { useState, useEffect, useCallback, useMemo } from "react";
import { api } from "../lib/api";
import type { Product, Variant, AnalyticsPoint } from "../types";
import {
  X, RefreshCw, ClipboardList,
  Image as ImageIcon, BarChart2, Eye, EyeOff,
} from "lucide-react";
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";
import ProductWorkOrderModal from "./workorders/ProductWorkOrderModal";
import WorkOrderKanban from "./workorders/WorkOrderKanban";
import ProductVariantsTable from "./products/ProductVariantsTable";
import { PageLoadError } from "./ui/PageLoader";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";

interface Props {
  styleNumber: string;
  products: Product[];
  onClose: () => void;
  onRefresh: () => void;
  note: string;
  noteDraft: string;
  canEditNotes: boolean;
  savingNote: boolean;
  onNoteDraftChange: (note: string) => void;
  onSaveNote: () => void;
  onSelectWorkOrder?: (id: number) => void;
  embedded?: boolean;
  canViewWork?: boolean;
  canEditWork?: boolean;
  canSyncVariants?: boolean;
}

interface CardData {
  first_image_url: string;
  image_count: number;
  retail_price: number | null;
  total_stock: number;
  tdo_active: boolean;
  colors: { name: string; inventory: number; variants: number }[];
  size_grid: { headers: string[]; inventory: number[] };
  variants: Variant[];
  images: { image_id: string; src: string; alt: string; position: number }[];
  store_name?: string;
  store_product_id?: number | string | null;
  store_status?: string;
  store_price?: number | null;
  store_compare_at?: number | null;
  all_store_statuses?: Record<string, string>;
  all_store_product_ids?: Record<string, number | string | null>;
  admin_link?: string;
  most_sold_color?: string;
  most_sold_size?: string;
  [key: string]: any;
}

const STORES = ["tdo", "wdo", "kos", "im"] as const;
const DRAWER_SOURCES = [...STORES, "faire", "faire_im"] as const;
type StoreName = (typeof STORES)[number];
type DrawerSource = (typeof DRAWER_SOURCES)[number];

const STORE_LABELS: Record<DrawerSource, string> = {
  tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM", faire: "Faire", faire_im: "Faire IM",
};

const SOURCE_COLORS: Record<DrawerSource, { bg: string; text: string; border: string; dot: string }> = {
  tdo: { bg: "rgba(99,102,241,0.2)", text: "#818cf8", border: "rgba(99,102,241,0.4)", dot: "#818cf8" },
  wdo: { bg: "rgba(16,185,129,0.2)", text: "#34d399", border: "rgba(16,185,129,0.4)", dot: "#34d399" },
  kos: { bg: "rgba(245,158,11,0.2)", text: "#fbbf24", border: "rgba(245,158,11,0.4)", dot: "#fbbf24" },
  im: { bg: "rgba(217,70,239,0.2)", text: "#e879f9", border: "rgba(217,70,239,0.4)", dot: "#e879f9" },
  faire: { bg: "rgba(14,165,233,0.18)", text: "#38bdf8", border: "rgba(14,165,233,0.4)", dot: "#38bdf8" },
  faire_im: { bg: "rgba(6,182,212,0.16)", text: "#67e8f9", border: "rgba(6,182,212,0.38)", dot: "#67e8f9" },
};

type PerfWindow = "30d" | "60d" | "90d";
type SkuSoldWindow = "30d" | "60d" | "90d" | "12m";

const SKU_SOLD_DAYS: Record<SkuSoldWindow, number> = {
  "30d": 30,
  "60d": 60,
  "90d": 90,
  "12m": 365,
};

export default function ProductDrawer({
  styleNumber, products, onClose, onRefresh,
  note, noteDraft, canEditNotes, savingNote, onNoteDraftChange, onSaveNote,
  onSelectWorkOrder, embedded = false,
  canViewWork = true, canEditWork = true, canSyncVariants = true,
}: Props) {
  const foundProduct = products.find(x => x.style_number === styleNumber);
  const [fetchedProduct, setFetchedProduct] = useState<{ requestedStyle: string; product: Product } | null>(null);
  const [loadingProduct, setLoadingProduct] = useState(!foundProduct);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  const p = foundProduct || (fetchedProduct?.requestedStyle === styleNumber ? fetchedProduct.product : null);

  useEffect(() => {
    let active = true;
    if (!foundProduct && styleNumber) {
      setLoadingProduct(true);
      setLoadError("");
      api.getProductDetail(styleNumber)
        .then((res: any) => {
          if (!active) return;
          const mappedProduct: Product = {
            id: res.id || 0,
            style_number: res.style_number || styleNumber,
            product_url: res.product_url || "",
            admin_link: res.admin_link || "",
            date_created: res.date_created || null,
            vendor: res.vendor || "",
            page_views_90d: res.page_views_90d || 0,
            units_sold_90d: res.units_sold_90d || 0,
            views_per_unit: null,
            conversion_rate: null,
            return_rate_90d: null,
            current_target_tags: res.current_target_tags || "",
            other_tags: null,
            anomalies: null,
            suggested_tag_action: null,
            frank_approval: null,
            listing_notes: res.listing_notes || "",
            blog_sync_status: null,
            monitoring_status: null,
            last_updated: null,
            cached_at: null,
            first_image_url: res.images?.[0]?.src || res.first_image_url || "",
            total_inventory: res.total_inventory || 0,
            variants: res.variants || [],
            images: res.images || [],
            tdo_product_id: res.tdo_product_id,
            wdo_product_id: res.wdo_product_id,
            kos_product_id: res.kos_product_id,
            im_product_id: res.im_product_id,
            tdo_admin_link: res.tdo_admin_link || res.admin_link,
            wdo_admin_link: res.wdo_admin_link,
            kos_admin_link: res.kos_admin_link,
            im_admin_link: res.im_admin_link,
            tdo_store_link: res.tdo_store_link || res.product_url,
            wdo_store_link: res.wdo_store_link,
            kos_store_link: res.kos_store_link,
            im_store_link: res.im_store_link,
            tdo_status: res.tdo_status,
            wdo_status: res.wdo_status,
            kos_status: res.kos_status,
            im_status: res.im_status,
            faire_im_product_id: res.faire_im_product_id,
            faire_im_sku: res.faire_im_sku,
            faire_im_admin_link: res.faire_im_admin_link,
            faire_im_store_link: res.faire_im_store_link,
            faire_im_status: res.faire_im_status,
            faire_im_price: res.faire_im_price,
            faire_im_compare_at: res.faire_im_compare_at,
            tdo_price: res.tdo_price,
            wdo_price: res.wdo_price,
            kos_price: res.kos_price,
            im_price: res.im_price,
            tdo_compare_at: res.tdo_compare_at,
            wdo_compare_at: res.wdo_compare_at,
            kos_compare_at: res.kos_compare_at,
            im_compare_at: res.im_compare_at,
            merch_sold: res.merch_sold,
            pageviews_30d: res.pageviews_30d,
            pageviews_60d: res.pageviews_60d,
            pageviews_90d: res.pageviews_90d,
            units_sold_30d: res.units_sold_30d,
            units_sold_60d: res.units_sold_60d,
            most_sold_color_30d: res.most_sold_color_30d,
            most_sold_color_60d: res.most_sold_color_60d,
            most_sold_color_90d: res.most_sold_color_90d,
            most_sold_size_30d: res.most_sold_size_30d,
            most_sold_size_60d: res.most_sold_size_60d,
            most_sold_size_90d: res.most_sold_size_90d,
          };
          setFetchedProduct({ requestedStyle: styleNumber, product: mappedProduct });
        })
        .catch((e: any) => {
          if (active) setLoadError(e.message || "Failed to load product detail");
        })
        .finally(() => {
          if (active) setLoadingProduct(false);
        });
    } else {
      setFetchedProduct(null);
      setLoadingProduct(false);
      setLoadError(foundProduct ? "" : "No product was selected.");
    }
    return () => { active = false; };
  }, [styleNumber, foundProduct, loadAttempt]);

  const [activeStore, setActiveStore] = useState<DrawerSource>("tdo");
  const [mainStoreTab, setMainStoreTab] = useState<'tdo' | 'wholesale'>('tdo');
  const [activeWholesaleStore, setActiveWholesaleStore] = useState<DrawerSource>('wdo');
  const [chartWindow, setChartWindow] = useState<SkuSoldWindow>("30d");
  const [activeTab, setActiveTab] = useState<DrawerSource | "notes" | "work">("tdo");
  const [card, setCard] = useState<CardData | null>(null);
  const [cardLoading, setCardLoading] = useState(true);
  const [faireProbe, setFaireProbe] = useState<"loading" | "available" | "none">("loading");

  const [styleWorkOrders, setStyleWorkOrders] = useState<import("../types/workOrders").WorkOrderOut[]>([]);
  const [workOrdersLoading, setWorkOrdersLoading] = useState(false);

  const loadStyleWorkOrders = useCallback(() => {
    if (!canViewWork || !styleNumber) return;
    setWorkOrdersLoading(true);
    api.workOrders.list()
      .then((res: any) => {
        const matching = (res || []).filter((wo: any) => {
          const s = styleNumber.toLowerCase();
          const titleMatch = wo.title?.toLowerCase().includes(s);
          const skuMatch = wo.sku?.toLowerCase().includes(s);
          const descMatch = wo.description?.toLowerCase().includes(s);
          const assignedMatch = Array.isArray(wo.assigned_styles) && wo.assigned_styles.some((st: string) => st.toLowerCase() === s);
          return titleMatch || skuMatch || descMatch || assignedMatch;
        });
        setStyleWorkOrders(matching as any);
      })
      .catch((err) => console.error("Failed to load work orders for style", err))
      .finally(() => setWorkOrdersLoading(false));
  }, [styleNumber, canViewWork]);

  useEffect(() => {
    loadStyleWorkOrders();
  }, [loadStyleWorkOrders]);

  const [syncingVariants, setSyncingVariants] = useState(false);
  const [showChart, setShowChart] = useState(true);
  const [showAssignModal, setShowAssignModal] = useState(false);

  useEffect(() => {
    if (!canViewWork) {
      setStyleWorkOrders([]);
      setActiveTab(tab => tab === "work" ? "tdo" : tab);
    }
    if (!canViewWork || !canEditWork) setShowAssignModal(false);
  }, [canViewWork, canEditWork]);

  // Pageview chart data for selected window
  const [pvData, setPvData] = useState<AnalyticsPoint[]>([]);
  const [pvLoading, setPvLoading] = useState(false);
  const [pvError, setPvError] = useState("");

  // Sold chart data
  const [soldData, setSoldData] = useState<{ date: string; sold: number }[]>([]);
  const [soldLoading, setSoldLoading] = useState(false);

  // Per-SKU sold for selected window
  const [skuSold, setSkuSold] = useState<Record<string, number>>({});
  const [skuSoldLoading, setSkuSoldLoading] = useState(false);

  // Sort for variant columns: null = original order, "desc" = high→low, "asc" = low→high
  const [sizeSort, setSizeSort] = useState<null | "asc" | "desc">(null);
  const [qtySort, setQtySort] = useState<null | "asc" | "desc">(null);
  const [soldSort, setSoldSort] = useState<null | "asc" | "desc">(null);

  const [showPerfSection, setShowPerfSection] = useState(true);

  const tags = p ? (p.current_target_tags || "").split(",").map(t => t.trim()).filter(Boolean) : [];

  // Load card data for active store
  useEffect(() => {
    if (!p) return;
    setCardLoading(true);
    (api.getProductCard(styleNumber, activeStore, (p?.vendor || undefined)) as Promise<CardData>)
      .then(setCard)
      .catch(e => console.error("Card load failed:", e))
      .finally(() => setCardLoading(false));
  }, [styleNumber, activeStore, !!p]);

  // Probe Faire separately so the tab is enabled only when this product has Faire data.
  useEffect(() => {
    if (!p) return;
    let cancelled = false;
    setFaireProbe("loading");

    (api.getFaireAvailability(styleNumber) as Promise<{ status: string; product_id: string | null; count?: number }>)
      .then(res => {
        if (cancelled) return;
        const hasFaireData = res?.status === "active" && !!res?.product_id;
        setFaireProbe(hasFaireData ? "available" : "none");
        if (!hasFaireData && activeStore === "faire") {
          setMainStoreTab("tdo");
          setActiveStore("tdo");
          setActiveTab("tdo");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setFaireProbe("none");
        if (activeStore === "faire") {
          setMainStoreTab("tdo");
          setActiveStore("tdo");
          setActiveTab("tdo");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [styleNumber, !!p]);

  // Load pageview data (GA4) based on chartWindow
  useEffect(() => {
    if (!p) return;
    setPvLoading(true);
    setPvError("");
    const chartDays = SKU_SOLD_DAYS[chartWindow];
    (api.getProductPageviewsForStyle(styleNumber, chartDays, true) as Promise<any>)
      .then(res => {
        const data = res?.data || res || [];
        setPvData(data);
        if (!data || data.length === 0) setPvError("No data from GA4");
      })
      .catch(e => { setPvData([]); setPvError(e.message || "Failed"); })
      .finally(() => setPvLoading(false));
  }, [styleNumber, activeStore, chartWindow, !!p]);

  // Load sold data and per-SKU sold from the same request
  useEffect(() => {
    if (!p) return;
    if (activeStore === "faire_im") {
      setSoldData([]);
      setSkuSold({});
      setSoldLoading(false);
      setSkuSoldLoading(false);
      return;
    }
    setSoldLoading(true);
    setSkuSoldLoading(true);
    const chartDays = SKU_SOLD_DAYS[chartWindow];
    const soldRequest = activeStore === "faire"
      ? api.getFaireDailySold(styleNumber, chartDays)
      : api.getDailySold(styleNumber, chartDays, true, "all");
    (soldRequest as Promise<any>)
      .then(res => {
        setSoldData(res?.daily || []);
        setSkuSold(res?.by_sku || {});
      })
      .catch(() => {
        setSoldData([]);
        setSkuSold({});
      })
      .finally(() => {
        setSoldLoading(false);
        setSkuSoldLoading(false);
      });
  }, [styleNumber, activeStore, chartWindow, !!p]);

  const variantSoldLabel = activeStore === "faire" ? "30d" : chartWindow;

  // Merge chart data across both sources so sold-only dates still render.
  const chartData = Array.from(new Set([
    ...pvData.map(d => d.date),
    ...soldData.map(s => s.date),
  ])).sort().map(date => {
    const pvEntry = pvData.find(d => d.date === date);
    const soldEntry = soldData.find(s => s.date === date);
    return {
      date,
      pageviews: pvEntry?.pageviews || 0,
      sessions: pvEntry?.sessions || 0,
      users: pvEntry?.users || 0,
      sold: soldEntry?.sold || 0,
    };
  });

  const variants = card?.variants || [];
  const images = card?.images || [];

  // Best color/size helpers dynamically derived from active skuSold, or fallback to DB snapshot
  function getBestColor(win: SkuSoldWindow) {
    if (skuSold && Object.keys(skuSold).length > 0) {
      const colorCounts: Record<string, number> = {};
      for (const [sku, qty] of Object.entries(skuSold)) {
        if (!qty) continue;
        const v = variants.find(vr => vr.sku === sku || (vr as any).raw_sku === sku);
        const col = v?.color || sku.split("-")[1] || "Unknown";
        colorCounts[col] = (colorCounts[col] || 0) + qty;
      }
      const sorted = Object.entries(colorCounts).sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && sorted[0][1] > 0) {
        return `${sorted[0][0]}(${sorted[0][1]})`;
      }
      return "—";
    }
    const totalSold = soldData.reduce((acc, d) => acc + (d.sold || 0), 0);
    if (!soldLoading && totalSold === 0) {
      return "—";
    }
    if (win === "60d") return (p as any)?.most_sold_color_60d || card?.most_sold_color_60d || "—";
    if (win === "90d" || win === "12m") return (p as any)?.most_sold_color_90d || card?.most_sold_color_90d || "—";
    return (p as any)?.most_sold_color_30d || card?.most_sold_color || "—";
  }

  function getBestSize(win: SkuSoldWindow) {
    if (skuSold && Object.keys(skuSold).length > 0) {
      const sizeCounts: Record<string, number> = {};
      for (const [sku, qty] of Object.entries(skuSold)) {
        if (!qty) continue;
        const v = variants.find(vr => vr.sku === sku || (vr as any).raw_sku === sku);
        const sz = v?.size || sku.split("-")[2] || "Unknown";
        sizeCounts[sz] = (sizeCounts[sz] || 0) + qty;
      }
      const sorted = Object.entries(sizeCounts).sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && sorted[0][1] > 0) {
        return `${sorted[0][0]}(${sorted[0][1]})`;
      }
      return "—";
    }
    const totalSold = soldData.reduce((acc, d) => acc + (d.sold || 0), 0);
    if (!soldLoading && totalSold === 0) {
      return "—";
    }
    if (win === "60d") return (p as any)?.most_sold_size_60d || card?.most_sold_size_60d || "—";
    if (win === "90d" || win === "12m") return (p as any)?.most_sold_size_90d || card?.most_sold_size_90d || "—";
    return (p as any)?.most_sold_size_30d || card?.most_sold_size || "—";
  }
  const totalStock = card?.total_stock ?? 0;
  const retailPrice = card?.retail_price;
  const firstImage = card?.first_image_url || p?.first_image_url || "";
  const storeStatus = card?.store_status || "none";
  const isFaire = activeStore === "faire";
  const isDbReadOnlySource = activeStore === "faire_im";
  const isReadOnlySource = isFaire || isDbReadOnlySource;
  const faireHasLiveData = isFaire && (faireProbe === "available" || variants.length > 0 || Boolean(card?.store_product_id));
  const displayStoreStatus = faireHasLiveData ? "active" : storeStatus;
  const storeActive = faireHasLiveData || (storeStatus !== "none" && storeStatus !== "" && storeStatus !== "unavailable" && storeStatus != null);

  const allStatuses = card?.all_store_statuses || {
    tdo: p?.tdo_status || "none", wdo: p?.wdo_status || "none",
    kos: p?.kos_status || "none", im: p?.im_status || "none", faire: "none",
    faire_im: (p as any)?.faire_im_status || "none",
  };
  const allProductIds = card?.all_store_product_ids || {
    tdo: p?.tdo_product_id, wdo: p?.wdo_product_id,
    kos: p?.kos_product_id, im: p?.im_product_id, faire: null,
    faire_im: (p as any)?.faire_im_product_id || ((p as any)?.faire_im_store_link ? "faire_im" : null),
  };

  // Synchronize activeWholesaleStore to first available wholesale store
  // Only reset if the currently selected wholesale store has no product
  useEffect(() => {
    if (!p) return;
    const wholesaleSources = ["wdo", "kos", "im", "faire", "faire_im"] as const;
    const hasStoreProduct = (store: DrawerSource) => {
      if (store === "faire") return faireProbe === "available";
      return !!allProductIds[store];
    };
    // Only reset if the current selection is not available
    if (!hasStoreProduct(activeWholesaleStore)) {
      const firstWholesale = wholesaleSources.find(hasStoreProduct);
      if (firstWholesale) {
        setActiveWholesaleStore(firstWholesale);
      }
    }
  }, [p, faireProbe, allProductIds]);

  // Synchronize activeStore when mainStoreTab or activeWholesaleStore changes
  useEffect(() => {
    if (mainStoreTab === 'wholesale') {
      setActiveStore(activeWholesaleStore);
      if ((activeTab as string) !== 'notes' && (activeTab as string) !== 'work') {
        setActiveTab(activeWholesaleStore);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWholesaleStore, mainStoreTab]);

  const hasWholesaleProduct = useMemo(() => {
    const hasWdo = !!allProductIds.wdo;
    const hasKos = !!allProductIds.kos;
    const hasIm = !!allProductIds.im;
    const hasFaire = faireProbe === "available";
    const hasFaireIm = !!allProductIds.faire_im;
    return hasWdo || hasKos || hasIm || hasFaire || hasFaireIm;
  }, [allProductIds, faireProbe]);

  const activeAdminLink = !isFaire ? (card?.admin_link || (p as any)?.[`${activeStore}_admin_link`] || "") : "";

  async function syncVariants() {
    if (!canSyncVariants || isReadOnlySource) return;
    setSyncingVariants(true);
    try {
      await api.syncVariants(styleNumber, activeStore as StoreName);
      const fresh = await api.getProductCard(styleNumber, activeStore, (p?.vendor || undefined)) as CardData;
      setCard(fresh); onRefresh();
    } catch (e) { console.error("Variant sync failed", e); }
    setSyncingVariants(false);
  }

  const initialLoading = !p && (loadingProduct || !loadError);

  return (
    <>
      {/* Overlay */}
      {!embedded && <div className="tdo-dialog-scrim fixed inset-0 bg-black/50 z-40" onClick={onClose} />}

      {/* Product Detail Modal */}
      <div className={embedded ? "relative w-full overflow-visible rounded-xl border border-dark-border bg-dark-bg2" : "fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-5rem)] w-[min(860px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl"}>

        {!p && <button type="button" onClick={onClose} aria-label="Close product details" className="absolute right-3 top-3 z-20 grid h-8 w-8 place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text2 hover:bg-dark-bg3 focus-visible:ring-2 focus-visible:ring-dark-accent"><X size={16} /></button>}
        <PageLoadingBoundary className="!h-auto !flex-none" name="product details" skeletonKey="products:details" contentOnly loading={initialLoading} error={!p && Boolean(loadError)}>
        {p ? <>
        {/* ── Header ───────────────────────────── */}
        <div className={embedded ? "bg-dark-bg2 border-b border-dark-border p-4" : "sticky top-0 bg-dark-bg2 border-b border-dark-border p-4 z-10"}>
          <div className="flex items-center justify-between mb-3">
            <div>
              <div className="text-[10px] text-dark-text3 font-semibold uppercase tracking-wider mb-0.5">Product Detail</div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-bold">{p.style_number}</span>
                {storeActive ? (
                  <span className="bg-emerald-500/20 text-emerald-400 text-[9px] font-bold px-2 py-0.5 rounded-full">
                    ● {displayStoreStatus} on {STORE_LABELS[activeStore]}
                  </span>
                ) : cardLoading ? (
                  <span role="status" aria-label="Loading product status" aria-live="polite" aria-busy="true" className="tdo-skeleton-surface tdo-skeleton-block h-4 w-16" />
                ) : (
                  <span className="bg-red-500/20 text-red-400 text-[9px] font-bold px-2 py-0.5 rounded-full">
                    ○ Not on {STORE_LABELS[activeStore]}
                  </span>
                )}
              </div>
              {p.vendor && <div className="text-xs text-dark-text3">{p.vendor}</div>}
            </div>
            <div className="flex items-center gap-2">
              {activeAdminLink && (
                <a href={activeAdminLink} target="_blank" rel="noreferrer"
                  className="text-[10px] px-2 py-1 rounded-md bg-amber-500/15 text-amber-400 hover:bg-amber-500/25 transition-colors">⚙ Admin</a>
              )}
              {card?.product_url && (
                <a href={card.product_url} target="_blank" rel="noreferrer"
                  className="text-[10px] px-2 py-1 rounded-md bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25 transition-colors">↗ Store</a>
              )}

              {!embedded && (
                <button onClick={onClose} className="text-dark-text3 hover:text-dark-text transition-colors">
                  <X size={18} />
                </button>
              )}
            </div>
          </div>

          {/* Store tabs */}
          <div className="flex gap-1.5">

            <button
              type="button"
              onClick={() => {
                setMainStoreTab('tdo');
                setActiveStore('tdo');
                if (activeTab !== 'notes' && activeTab !== 'work') {
                  setActiveTab('tdo');
                }
              }}
              className={`py-1 px-5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border-2 ${mainStoreTab === 'tdo'
                ? "border-[#818cf8]"
                : "bg-dark-bg3 text-dark-text3 border-transparent hover:bg-dark-bg3/80 hover:text-dark-text2"
                }`}
              style={mainStoreTab === 'tdo' ? {
                backgroundColor: SOURCE_COLORS.tdo.bg,
                color: SOURCE_COLORS.tdo.text,
              } : {}}
            >
              <div className="flex items-center justify-center gap-1.5">
                {(allStatuses.tdo !== 'none' && allStatuses.tdo !== '' && allStatuses.tdo !== 'unavailable') && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#818cf8]" />
                )}
                TDO
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setMainStoreTab('wholesale');
                setActiveStore(activeWholesaleStore);
                if (activeTab !== 'notes' && activeTab !== 'work') {
                  setActiveTab(activeWholesaleStore);
                }
              }}
              disabled={!hasWholesaleProduct}
              className={`py-1 px-5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border-2 ${mainStoreTab === 'wholesale'
                ? "border-[#a78bfa]"
                : hasWholesaleProduct
                  ? "bg-dark-bg3 text-dark-text3 border-transparent hover:bg-dark-bg3/80 hover:text-dark-text2"
                  : "bg-dark-bg3/50 text-dark-text3/40 border-transparent cursor-not-allowed"
                }`}
              style={mainStoreTab === 'wholesale' ? {
                backgroundColor: "rgba(139, 92, 246, 0.2)",
                color: "#a78bfa",
              } : {}}
            >
              <div className="flex items-center justify-center gap-1.5">
                {(["wdo", "kos", "im", "faire", "faire_im"] as DrawerSource[]).some(store => {
                  const status = allStatuses[store] || "none";
                  return store === "faire" ? faireProbe === "available" : status !== "none" && status !== "" && status !== "unavailable";
                }) && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#a78bfa]" />
                  )}
                Wholesale
              </div>
            </button>
            {!embedded && (
              <button
                type="button"
                disabled={!canViewWork}
                onClick={() => canViewWork && setActiveTab("work")}
                className={`py-1 px-5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border-2 flex items-center justify-center gap-1.5 ${activeTab === "work"
                  ? "bg-violet-500/20 text-violet-300 border-violet-500/40"
                  : "bg-dark-bg3 text-dark-text3 border-transparent hover:bg-dark-bg3/80 hover:text-dark-text2"
                  }`}
              >
                <span>Work</span>
                {styleWorkOrders.length > 0 && (
                  <span className="rounded-full bg-violet-500/30 px-1.5 py-0.2 text-[9px] text-violet-200">
                    {styleWorkOrders.length}
                  </span>
                )}
              </button>
            )}
            {!embedded && (
              <button
                type="button"
                onClick={() => setActiveTab("notes")}
                className={`py-1 px-5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border-2 ${activeTab === "notes" ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40" : "bg-dark-bg3 text-dark-text3 border-transparent hover:bg-dark-bg3/80 hover:text-dark-text2"}`}
              >
                Notes
              </button>
            )}
          </div>
          {mainStoreTab === 'wholesale' && (
            <div className="flex justify-center gap-1.5 mt-2.5 p-0.5 rounded-lg bg-dark-bg3/50 border border-dark-border/40 w-fit mx-auto">
              {(['wdo', 'kos', 'im', 'faire', 'faire_im'] as const).map((store) => {
                const isActive = activeWholesaleStore === store;
                const hasProduct = store === "faire" ? faireProbe === "available" : !!allProductIds[store];
                const status = allStatuses[store] || "none";
                const isLive = store === "faire" ? faireProbe === "available" : status !== "none" && status !== "" && status !== "unavailable";
                const color = SOURCE_COLORS[store];
                return (
                  <button
                    key={store}
                    type="button"
                    disabled={!hasProduct}
                    onClick={() => {
                      setActiveWholesaleStore(store);
                      setActiveStore(store);
                      if ((activeTab as string) !== 'notes' && (activeTab as string) !== 'work') {
                        setActiveTab(store);
                      }
                    }}
                    className={`py-0.5 px-3.5 rounded-md text-[10px] font-bold uppercase transition-all border ${isActive
                      ? "shadow-sm"
                      : hasProduct
                        ? "bg-dark-bg3/50 text-dark-text3 border-transparent hover:bg-dark-border2 hover:text-dark-text2"
                        : "bg-dark-bg3/20 text-dark-text3/30 border-transparent cursor-not-allowed"
                      }`}
                    style={isActive ? {
                      backgroundColor: color.bg,
                      color: color.text,
                      borderColor: color.border,
                    } : {}}
                  >
                    <div className="flex items-center justify-center gap-1.5">
                      {isLive && <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: color.dot }} />}
                      {STORE_LABELS[store]}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="p-4 flex flex-col gap-4">
          {canViewWork && activeTab === "work" ? (
            <div className="flex flex-col gap-3 min-h-[440px]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-violet-300">
                    Work Orders for Style #{p.style_number}
                  </span>
                  <span className="rounded-full bg-violet-500/20 px-2 py-0.5 text-[10px] font-bold text-violet-300 border border-violet-500/30">
                    {styleWorkOrders.length} task{styleWorkOrders.length === 1 ? "" : "s"}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!canEditWork}
                  onClick={() => canEditWork && setShowAssignModal(true)}
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 border border-emerald-500/30 font-semibold transition-colors"
                >
                  <ClipboardList size={13} /> + Create Task
                </button>
              </div>

              {<PageLoadingBoundary compact loading={!!(workOrdersLoading)} skeleton={<BodySkeleton name="Product Drawer" kind="list" avatar rows={4} />}>{workOrdersLoading ? null : styleWorkOrders.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dark-border bg-dark-bg3 py-12 text-center text-xs text-dark-text3">
                  <p className="font-semibold text-dark-text2">No work orders assigned to style #{p.style_number}</p>
                  <p className="text-[11px] text-dark-text3">Click "+ Create Task" above to assign work for this product.</p>
                </div>
              ) : (
                <div className="h-[480px]">
                  <WorkOrderKanban
                    key={String(canEditWork)}
                    workOrders={styleWorkOrders}
                    isAdmin={canEditWork && canEditNotes}
                    onSelectWorkOrder={(id) => canViewWork && onSelectWorkOrder ? onSelectWorkOrder(id) : undefined}
                    onStatusChange={async (id, status) => {
                      if (!canEditWork) return;
                      await api.workOrders.updateStatus(id, { status });
                      loadStyleWorkOrders();
                    }}
                    onPriorityChange={async (id, priority) => {
                      if (!canEditWork) return;
                      await api.workOrders.update(id, { priority });
                      loadStyleWorkOrders();
                    }}
                    onUpdated={loadStyleWorkOrders}
                  />
                </div>
              )}</PageLoadingBoundary>}
            </div>
          ) : activeTab === "notes" ? (
            <div className="rounded-xl border border-indigo-500/25 bg-dark-bg3 p-4">
              <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">Notes</div>
              <textarea
                value={noteDraft ?? note ?? ""}
                onChange={e => onNoteDraftChange(e.target.value)}
                placeholder="Write your private note for this style..."
                className="input-field min-h-[180px] w-full resize-y text-sm leading-6"
                disabled={!canEditNotes || savingNote}
              />
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={onSaveNote}
                  disabled={!canEditNotes || savingNote}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  {savingNote ? "Saving..." : "Save"}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* ── Product Card (image + details) ── */}
              <div className="flex gap-4">
                <div className="shrink-0 w-40">
                  {firstImage ? (
                    <div className="w-40 h-52 rounded-xl overflow-hidden bg-dark-bg3 border border-dark-border">
                      <img src={firstImage} alt={p.style_number} className="w-full h-full object-cover" loading="lazy" />
                    </div>
                  ) : (
                    <div className="w-40 h-52 rounded-xl bg-dark-bg3 border border-dark-border flex items-center justify-center">
                      {cardLoading ? <SkBlock width={32} height={32} /> : <ImageIcon size={28} className="text-dark-text3" />}
                    </div>
                  )}
                  {images.length > 0 && (
                    <div className="text-[10px] text-dark-text3 mt-1.5 text-center">{images.length} IMAGE{images.length !== 1 ? "S" : ""}</div>
                  )}
                </div>
                <div className="flex-1 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-gradient-to-br from-indigo-500/10 to-indigo-500/5 border border-indigo-500/20 rounded-lg p-3">
                      <div className="text-[9px] text-indigo-400/80 font-semibold uppercase tracking-wider">Retail ({STORE_LABELS[activeStore]})</div>
                      <div className="text-xl font-bold text-indigo-300 mt-0.5">{retailPrice != null ? `$${Number(retailPrice).toFixed(2)}` : "—"}</div>
                    </div>
                    <div className="bg-gradient-to-br from-emerald-500/10 to-emerald-500/5 border border-emerald-500/20 rounded-lg p-3">
                      <div className="text-[9px] text-emerald-400/80 font-semibold uppercase tracking-wider">Total Stock</div>
                      <div className="text-xl font-bold text-emerald-300 mt-0.5">{totalStock} <span className="text-xs font-normal text-dark-text3">Units</span></div>
                    </div>
                  </div>
                  {isReadOnlySource ? (
                    <div className="w-full flex items-center justify-center gap-1.5 text-[10px] text-sky-300 bg-sky-500/10 border border-sky-500/20 rounded-lg py-1.5">
                      {STORE_LABELS[activeStore]} data is read-only
                    </div>
                  ) : (
                    <button onClick={syncVariants} disabled={!canSyncVariants || syncingVariants}
                      className={`${embedded ? "inline-flex w-fit self-start px-3" : "flex w-full"} items-center justify-center gap-1.5 text-[10px] text-indigo-400 hover:text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 rounded-lg py-1.5 transition-colors`} aria-busy={syncingVariants}>
                      <RefreshCw size={10} />
                      {syncingVariants ? `Syncing from ${STORE_LABELS[activeStore]}...` : `Refresh from ${STORE_LABELS[activeStore]} Shopify`}
                    </button>
                  )}
                </div>
              </div>

              {/* ── Pageview + Sold Chart Section ── */}
              <div className="rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
                {/* Master Day Filter & Title */}
                <div className="flex items-center justify-between mb-3.5 border-b border-dark-border/40 pb-3">
                  <div className="text-[10px] font-bold text-dark-text uppercase tracking-wider flex items-center gap-1.5">
                    <BarChart2 size={11} /> Pageviews & {isFaire ? "Faire Sold" : "Sold"} ({chartWindow === "12m" ? "12 Months" : `${SKU_SOLD_DAYS[chartWindow]} days`})
                  </div>
                  <div className="flex items-center gap-1">
                    {(["30d", "60d", "90d", "12m"] as const).map(w => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => setChartWindow(w)}
                        className={`h-6 px-2.5 rounded-md border text-[10px] font-bold transition-all ${chartWindow === w
                          ? "border-emerald-400 bg-emerald-500/15 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.15)]"
                          : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2 hover:border-dark-border/80"
                          }`}
                      >
                        {w}
                      </button>
                    ))}
                  </div>
                </div>



                {/* Chart Summary Stats */}
                {chartData.length > 0 && (
                  <div className="flex items-center justify-between mb-3 text-[10px]">
                    <div className="flex gap-4">
                      <span className="text-dark-text3">Views: <span className="text-indigo-400 font-bold">{chartData.reduce((s, d) => s + (d.pageviews || 0), 0).toLocaleString()}</span></span>
                      <span className="text-dark-text3">Sold: <span className="text-emerald-400 font-bold">{chartData.reduce((s, d) => s + (d.sold || 0), 0).toLocaleString()}</span></span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowChart(c => !c)}
                      className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300 transition-colors"
                    >
                      {showChart ? <><EyeOff size={10} /> Hide Graph</> : <><Eye size={10} /> Show Graph</>}
                    </button>
                  </div>
                )}

                {/* Chart Render */}
                {showChart && (
                  <PageLoadingBoundary compact loading={!!((pvLoading || soldLoading))} skeleton={<BodySkeleton name="Product Drawer" kind="chart" rows={4} />}>{(pvLoading || soldLoading) ? null : chartData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={160}>
                      <AreaChart data={chartData}>
                        <defs>
                          <linearGradient id="pvGradDrawer" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                            <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="soldGradDrawer" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
                            <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                        <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false}
                          tickFormatter={(d: string) => { const dt = new Date(d + "T00:00:00"); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                        <YAxis yAxisId="left" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={30} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={30} />
                        <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 10 }}
                          labelStyle={{ color: "rgb(var(--text2))", fontSize: 10 }} />
                        <Area yAxisId="left" type="monotone" dataKey="pageviews" stroke="#6366f1" fill="url(#pvGradDrawer)" strokeWidth={2} name="Pageviews" />
                        <Area yAxisId="right" type="monotone" dataKey="sold" stroke="#10b981" fill="url(#soldGradDrawer)" strokeWidth={2} name="Sold" />
                      </AreaChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-[120px] flex flex-col items-center justify-center text-dark-text3 bg-dark-bg3 rounded-lg border border-dark-border">
                      <BarChart2 size={18} className="mb-1 opacity-30" />
                      <p className="text-[10px]">No data for this product</p>
                      {pvError && <p className="text-[9px] text-amber-400/70 mt-0.5">{pvError}</p>}
                    </div>
                  )}</PageLoadingBoundary>
                )}
              </div>

              {/* ── Performance Section (moved below Pageviews & Sold Chart) ── */}
              {!embedded && (
                <div className="rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
                  <div className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider mb-3">
                    Performance ({chartWindow === "12m" ? "12 Months" : `${SKU_SOLD_DAYS[chartWindow]} days`})
                  </div>

                  {showChart && (
                    <PageLoadingBoundary compact loading={!!((pvLoading || soldLoading))} skeleton={<BodySkeleton name="Product Drawer" kind="chart" rows={4} />}>{(pvLoading || soldLoading) ? null : chartData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={160}>
                        <AreaChart data={chartData}>
                          <defs>
                            <linearGradient id="perfSoldGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#8b5cf6" stopOpacity={0.3} />
                              <stop offset="100%" stopColor="#8b5cf6" stopOpacity={0} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="#1e2130" />
                          <XAxis dataKey="date" tick={{ fontSize: 8, fill: "#6b7280" }} tickLine={false}
                            tickFormatter={(d: string) => { const dt = new Date(d + "T00:00:00"); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                          <YAxis tick={{ fontSize: 8, fill: "#6b7280" }} tickLine={false} axisLine={false} width={28} />
                          <Tooltip contentStyle={{ background: "#13151b", border: "1px solid #2a2d3e", borderRadius: 8, fontSize: 10 }}
                            labelStyle={{ color: "#9ca3af", fontSize: 10 }} />
                          <Area type="monotone" dataKey="sold" stroke="#8b5cf6" fill="url(#perfSoldGrad)" strokeWidth={1.5} name="Sold" />
                        </AreaChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-[80px] flex items-center justify-center text-dark-text3 text-[10px]">No data for this period</div>
                    )}</PageLoadingBoundary>
                  )}

                  {/* Best color/size for selected period */}
                  <div className="grid grid-cols-2 gap-2 mt-3">
                    <div className="bg-dark-bg3 rounded-lg p-2.5 border border-dark-border/40">
                      <div className="text-[9px] text-dark-text3 uppercase font-semibold">Best Color ({chartWindow})</div>
                      <div className="text-xs font-bold text-fuchsia-300 mt-0.5">{getBestColor(chartWindow)}</div>
                    </div>
                    <div className="bg-dark-bg3 rounded-lg p-2.5 border border-dark-border/40">
                      <div className="text-[9px] text-dark-text3 uppercase font-semibold">Best Size ({chartWindow})</div>
                      <div className="text-xs font-bold text-sky-300 mt-0.5">{getBestSize(chartWindow)}</div>
                    </div>
                  </div>

                  {/* Summary stats */}
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    <div className="bg-dark-bg3 rounded-lg p-2.5 border border-dark-border/40">
                      <div className="text-[9px] text-dark-text3 uppercase font-semibold">Total Views ({chartWindow})</div>
                      <div className="text-xs font-bold text-indigo-300 mt-0.5">{chartData.reduce((s, d) => s + (d.pageviews || 0), 0).toLocaleString()}</div>
                    </div>
                    <div className="bg-dark-bg3 rounded-lg p-2.5 border border-dark-border/40">
                      <div className="text-[9px] text-dark-text3 uppercase font-semibold">Total Sold ({chartWindow})</div>
                      <div className="text-xs font-bold text-emerald-300 mt-0.5">{chartData.reduce((s, d) => s + (d.sold || 0), 0).toLocaleString()}</div>
                    </div>
                  </div>
                </div>
              )}

              {/* ── Variant Table (no Color/Size, with Sold) ── */}
              {/* ── Variant Table (no Color/Size, with Sold) ── */}
              {variants.length > 0 && (
                <ProductVariantsTable
                  storeLabel={STORE_LABELS[activeStore]}
                  variants={variants}
                  soldLabel={variantSoldLabel}
                  skuSold={skuSold}
                  isFaire={isFaire}
                  loading={false}
                  sizeSort={sizeSort}
                  qtySort={qtySort}
                  soldSort={soldSort}
                  onSizeSortToggle={() => {
                    setSizeSort(sort => sort === "desc" ? "asc" : sort === "asc" ? null : "desc");
                    setQtySort(null);
                    setSoldSort(null);
                  }}
                  onQtySortToggle={() => {
                    setQtySort(sort => sort === "desc" ? "asc" : sort === "asc" ? null : "desc");
                    setSoldSort(null);
                    setSizeSort(null);
                  }}
                  onSoldSortToggle={() => {
                    setSoldSort(sort => sort === "desc" ? "asc" : sort === "asc" ? null : "desc");
                    setQtySort(null);
                    setSizeSort(null);
                  }}
                />
              )}

              {/* ── Best Color & Size (from DB) ────── */}
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-gradient-to-br from-fuchsia-500/10 to-purple-500/10 border border-fuchsia-500/20 rounded-lg p-3">
                  <div className="text-[9px] text-fuchsia-400/80 font-semibold uppercase tracking-wider">Best Color ({chartWindow})</div>
                  <div className="text-sm font-bold text-fuchsia-300 mt-0.5">{getBestColor(chartWindow)}</div>
                </div>
                <div className="bg-gradient-to-br from-sky-500/10 to-blue-500/10 border border-sky-500/20 rounded-lg p-3">
                  <div className="text-[9px] text-sky-400/80 font-semibold uppercase tracking-wider">Best Size ({chartWindow})</div>
                  <div className="text-sm font-bold text-sky-300 mt-0.5">{getBestSize(chartWindow)}</div>
                </div>
              </div>

              {/* ── Loading state ───────────────────── */}
              {cardLoading && variants.length === 0 && (
                <BodySkeleton name="Product Drawer" kind="fields" labels={["Store","Status","Inventory","Price"]} rows={4} />
              )}

              {!cardLoading && isFaire && variants.length === 0 && (
                <div className="rounded-lg border border-sky-500/20 bg-sky-500/10 p-3 text-xs text-sky-100">
                  <div className="font-semibold">No Faire variants found</div>
                  <div className="mt-1 text-sky-200/70">
                    {card?.faire_error || "Faire is connected, but this style was not found in the Faire SKU index."}
                  </div>
                </div>
              )}


            </>
          )}

        </div>
        </> : initialLoading ? null : (
          <PageLoadError name="product details" message={loadError} onRetry={() => { setLoadingProduct(true); setLoadError(""); setLoadAttempt(attempt => attempt + 1); }} />
        )}
        </PageLoadingBoundary>
      </div>

      {/* Assign Work Order Modal */}
      {p && canViewWork && canEditWork && showAssignModal && (
        <ProductWorkOrderModal
          product={{
            styleNumber: p.style_number,
            vendor: p.vendor || undefined,
            price: card?.retail_price ?? (p as any).tdo_price ?? null,
            status: card?.store_status || (p as any).tdo_status || undefined,
            imageUrl: card?.first_image_url || p.first_image_url || undefined,
          }}
          onClose={() => setShowAssignModal(false)}
          onSuccess={() => {
            setShowAssignModal(false);
            loadStyleWorkOrders();
            setActiveTab("work");
          }}
        />
      )}
    </>
  );
}
