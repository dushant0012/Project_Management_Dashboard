import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, BarChart2, Eye, EyeOff } from "lucide-react";
import ProductAnalyticsChart from "./ProductAnalyticsChart";
import { api } from "../../lib/api";
import type { Product, Variant } from "../../types";
import ProductVariantsTable from "./ProductVariantsTable";

export type ProductOverviewMode =
  | "tags"
  | "googleLabel"
  | "status"
  | "price"
  | "publishChannels"
  | "work"
  | "notes"
  | "access"
  | "analytics"
  | "taskTracker";

export type ProductOverviewSectionKey =
  | "chart"
  | "variants"
  | "workSummary"
  | "tags"
  | "googleLabel"
  | "performance"
  | "price"
  | "publishChannels"
  | "notes";

export interface ProductOverviewAccessItem {
  key: string;
  label: string;
  canView: boolean;
  canEdit?: boolean;
}

type MetricWindow = "30d" | "60d" | "90d" | "12m" | "1yr";
type ChartWindow = "30d" | "60d" | "90d" | "12m";
type StoreKey = "tdo" | "wdo" | "kos" | "im" | "faire" | "faire_im";
type WholesaleStoreKey = "wdo" | "kos" | "im" | "faire" | "faire_im";

interface ProductStyleOverviewProps {
  product: Product | null;
  metricWindow?: MetricWindow;
  note?: string;
  noteDraft?: string;
  accessItems?: ProductOverviewAccessItem[];
  onOpenMode: (mode: ProductOverviewMode) => void;
  onAssignTask?: (product: Product) => void;
  onSelectWorkOrder?: (id: number) => void;
  workOrdersVersion?: number;
  canViewWork?: boolean;
  visibleSections?: Partial<Record<ProductOverviewSectionKey, boolean>>;
  overviewControls?: ReactNode;
  className?: string;
}

const WHOLESALE_STORES: WholesaleStoreKey[] = ["wdo", "kos", "im", "faire", "faire_im"];
const STORE_LABELS: Record<StoreKey, string> = {
  tdo: "TDO",
  wdo: "WDO",
  kos: "KOS",
  im: "IM",
  faire: "Faire",
  faire_im: "Faire IM",
};
const STORE_COLORS: Record<StoreKey, { bg: string; text: string; border: string; dot: string }> = {
  tdo: { bg: "rgba(99,102,241,0.2)", text: "#818cf8", border: "rgba(99,102,241,0.55)", dot: "#818cf8" },
  wdo: { bg: "rgba(16,185,129,0.2)", text: "#34d399", border: "rgba(16,185,129,0.45)", dot: "#34d399" },
  kos: { bg: "rgba(245,158,11,0.2)", text: "#fbbf24", border: "rgba(245,158,11,0.45)", dot: "#fbbf24" },
  im: { bg: "rgba(217,70,239,0.2)", text: "#e879f9", border: "rgba(217,70,239,0.45)", dot: "#e879f9" },
  faire: { bg: "rgba(14,165,233,0.18)", text: "#38bdf8", border: "rgba(14,165,233,0.45)", dot: "#38bdf8" },
  faire_im: { bg: "rgba(6,182,212,0.16)", text: "#67e8f9", border: "rgba(6,182,212,0.38)", dot: "#67e8f9" },
};
const WHOLESALE_COLOR = { bg: "rgba(139,92,246,0.2)", text: "#a78bfa", border: "rgba(167,139,250,0.65)", dot: "#a78bfa" };
const CHART_DAYS: Record<ChartWindow, number> = {
  "30d": 30,
  "60d": 60,
  "90d": 90,
  "12m": 365,
};



function cleanStatus(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw || raw.toLowerCase() === "none") return "Not listed";
  return raw
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function storeStatus(product: Product, store: StoreKey): string {
  if (store === "faire") {
    const status = cleanStatus((product as any).faire_status);
    if (status !== "Not listed") return status;
    return (product as any).faire_store_link || (product as any).faire_product_id ? "Available" : "Not listed";
  }
  const status = cleanStatus((product as any)[`${store}_status`]);
  if (status !== "Not listed") return status;
  return (product as any)[`${store}_product_id`] || (product as any)[`${store}_admin_link`] || (product as any)[`${store}_store_link`]
    ? "Available"
    : "Not listed";
}

function statusClasses(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized.includes("active") || normalized.includes("available") || normalized.includes("publish")) {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-200";
  }
  if (normalized.includes("draft") || normalized.includes("pending")) {
    return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200";
  }
  if (normalized.includes("archiv") || normalized.includes("unpublish") || normalized.includes("not listed")) {
    return "border-slate-200 bg-slate-100 text-slate-500 dark:border-slate-600 dark:bg-slate-800/70 dark:text-dark-text3";
  }
  return "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200";
}

function storeLinks(product: Product, store: StoreKey) {
  if (store === "faire") {
    return {
      admin: null,
      storefront: (product as any).faire_store_link || null,
    };
  }
  return {
    admin: (product as any)[`${store}_admin_link`] || (store === "tdo" ? product.admin_link : null),
    storefront: (product as any)[`${store}_store_link`] || (store === "tdo" ? product.product_url : null),
  };
}

function isStoreAvailable(product: Product, store: StoreKey): boolean {
  if (store === "faire") {
    return Boolean((product as any).faire_store_link || (product as any).faire_product_id || cleanStatus((product as any).faire_status) !== "Not listed");
  }
  return Boolean(
    (product as any)[`${store}_product_id`] ||
    (product as any)[`${store}_admin_link`] ||
    (product as any)[`${store}_store_link`] ||
    cleanStatus((product as any)[`${store}_status`]) !== "Not listed"
  );
}



function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function failAfter<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (error) => { window.clearTimeout(timer); reject(error); },
    );
  });
}

function emptyChartDates(days: number) {
  const today = new Date();
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (days - 1 - index));
    return dateKey(date);
  });
}

function ActionButton({
  children,
  onClick,
}: {
  children: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-100"
    >
      {children}
    </button>
  );
}

function Section({
  title,
  icon,
  action,
  children,
  hidden = false,
}: {
  title: string;
  icon: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  hidden?: boolean;
}) {
  return (
    <section className={`${hidden ? "hidden " : ""}rounded-lg border border-slate-200 bg-white p-3 shadow-sm dark:border-dark-border dark:bg-dark-bg3 dark:shadow-none`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300">
            {icon}
          </span>
          <h3 className="truncate text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-200">{title}</h3>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function ProductStyleOverview({
  product,
  metricWindow = "30d",
  note = "",
  noteDraft = "",
  onOpenMode,
  onAssignTask: _onAssignTask,
  onSelectWorkOrder: _onSelectWorkOrder,
  workOrdersVersion: _workOrdersVersion = 0,
  canViewWork: _canViewWork = true,
  visibleSections,
  overviewControls,
  className = "",
}: ProductStyleOverviewProps) {
  const initialChartWindow: ChartWindow = metricWindow === "1yr" ? "12m" : metricWindow;
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [storeCard, setStoreCard] = useState<any | null>(null);
  const [storeCardLoading, setStoreCardLoading] = useState(false);
  const [storeMainTab, setStoreMainTab] = useState<"tdo" | "wholesale">("tdo");
  const [activeWholesaleStore, setActiveWholesaleStore] = useState<WholesaleStoreKey>("wdo");
  const [chartWindow, setChartWindow] = useState<ChartWindow>(initialChartWindow);
  const [showChart, setShowChart] = useState(true);
  const [pvData, setPvData] = useState<{ date: string; pageviews?: number; sessions?: number; users?: number }[]>([]);
  const [soldData, setSoldData] = useState<{ date: string; sold: number }[]>([]);
  const [pvLoading, setPvLoading] = useState(false);
  const [soldLoading, setSoldLoading] = useState(false);
  const [pvError, setPvError] = useState("");
  const [skuSold, setSkuSold] = useState<Record<string, number>>({});
  const [skuSoldLoading, setSkuSoldLoading] = useState(false);
  const [sizeSort, setSizeSort] = useState<null | "asc" | "desc">(null);
  const [qtySort, setQtySort] = useState<null | "asc" | "desc">(null);
  const [soldSort, setSoldSort] = useState<null | "asc" | "desc">(null);


  useEffect(() => {
    setStoreMainTab("tdo");
    setActiveWholesaleStore("wdo");
    setChartWindow(initialChartWindow);
  }, [product?.style_number, initialChartWindow]);

  useEffect(() => {
    if (!product?.style_number) {
      setDetailProduct(null);
      setDetailError("");
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError("");
    failAfter(api.getProductDetail(product.style_number), 25000, "Product detail timed out")
      .then((res: any) => {
        if (cancelled) return;
        setDetailProduct({
          ...product,
          ...(res || {}),
          first_image_url: res?.first_image_url || res?.images?.[0]?.src || product.first_image_url,
          images: res?.images || product.images,
          variants: res?.variants || product.variants,
        } as Product);
      })
      .catch((error: any) => {
        if (!cancelled) setDetailError(error?.message || "Product detail unavailable");
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [product?.style_number]);

  const activeProduct = detailProduct || product;
  const selectedStoreForData: StoreKey = storeMainTab === "tdo" ? "tdo" : activeWholesaleStore;

  useEffect(() => {
    if (!activeProduct?.style_number) {
      setStoreCard(null);
      setStoreCardLoading(false);
      return;
    }
    let cancelled = false;
    setStoreCardLoading(true);
    failAfter(api.getProductCard(activeProduct.style_number, selectedStoreForData, activeProduct.vendor || undefined), 25000, "Product card timed out")
      .then((res: any) => {
        if (!cancelled) setStoreCard(res || null);
      })
      .catch(() => {
        if (!cancelled) setStoreCard(null);
      })
      .finally(() => {
        if (!cancelled) setStoreCardLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProduct?.style_number, activeProduct?.vendor, selectedStoreForData]);

  useEffect(() => {
    if (!activeProduct?.style_number) {
      setPvData([]);
      return;
    }
    let cancelled = false;
    setPvLoading(true);
    setPvError("");
    failAfter(api.getProductPageviewsForStyle(activeProduct.style_number, CHART_DAYS[chartWindow], true), 25000, "Pageviews timed out")
      .then((res: any) => {
        if (cancelled) return;
        const rows = res?.data || res || [];
        setPvData(Array.isArray(rows) ? rows : []);
        if (!Array.isArray(rows) || rows.length === 0) setPvError("No data from GA4");
      })
      .catch((error: any) => {
        if (cancelled) return;
        setPvData([]);
        setPvError(error?.message || "Failed to load pageviews");
      })
      .finally(() => {
        if (!cancelled) setPvLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProduct?.style_number, chartWindow]);

  useEffect(() => {
    if (!activeProduct?.style_number) {
      setSoldData([]);
      setSkuSold({});
      setSoldLoading(false);
      setSkuSoldLoading(false);
      return;
    }
    if (selectedStoreForData === "faire_im") {
      setSoldData([]);
      setSkuSold({});
      setSoldLoading(false);
      setSkuSoldLoading(false);
      return;
    }
    let cancelled = false;
    setSoldLoading(true);
    setSkuSoldLoading(true);
    const request = selectedStoreForData === "faire"
      ? failAfter(api.getFaireDailySold(activeProduct.style_number, CHART_DAYS[chartWindow]), 25000, "Sold history timed out")
      : failAfter(api.getDailySold(activeProduct.style_number, CHART_DAYS[chartWindow], true, "all"), 25000, "Sold history timed out");
    (request as Promise<any>)
      .then((res) => {
        if (cancelled) return;
        setSoldData(Array.isArray(res?.daily) ? res.daily : []);
        setSkuSold(res?.by_sku || {});
      })
      .catch(() => {
        if (cancelled) return;
        setSoldData([]);
        setSkuSold({});
      })
      .finally(() => {
        if (cancelled) return;
        setSoldLoading(false);
        setSkuSoldLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProduct?.style_number, selectedStoreForData, chartWindow]);

  const chartData = useMemo(() => {
    const dates = new Set([
      ...emptyChartDates(CHART_DAYS[chartWindow]),
      ...pvData.map(row => row.date).filter(Boolean),
      ...soldData.map(row => row.date).filter(Boolean),
    ]);
    return Array.from(dates).sort().map(date => {
      const pvEntry = pvData.find(row => row.date === date);
      const soldEntry = soldData.find(row => row.date === date);
      return {
        date,
        pageviews: Number(pvEntry?.pageviews || 0),
        sessions: Number(pvEntry?.sessions || 0),
        users: Number(pvEntry?.users || 0),
        sold: Number(soldEntry?.sold || 0),
      };
    });
  }, [chartWindow, pvData, soldData]);

  const chartTotals = useMemo(() => ({
    views: chartData.reduce((sum, row) => sum + Number(row.pageviews || 0), 0),
    sold: chartData.reduce((sum, row) => sum + Number(row.sold || 0), 0),
  }), [chartData]);

  const variants = useMemo(() => {
    const rows = (storeCard?.variants || activeProduct?.variants || []) as Variant[];
    return Array.isArray(rows) ? rows : [];
  }, [storeCard?.variants, activeProduct?.variants]);

  const variantSoldLabel = chartWindow;

  if (!activeProduct) {
    return <PageLoadingBoundary compact loading={!activeProduct} skeleton={(
      <BodySkeleton name="overview" kind="fields" labels={["Store","Status","Inventory","Price"]} rows={3} />
    )}>{null}</PageLoadingBoundary>;
  }

  const noteText = (noteDraft || note || activeProduct.listing_notes || "").trim();
  const firstAvailableWholesale = WHOLESALE_STORES.find(store => isStoreAvailable(activeProduct, store)) || "wdo";
  const hasWholesaleProduct = WHOLESALE_STORES.some(store => isStoreAvailable(activeProduct, store));
  const selectedStore: StoreKey = storeMainTab === "tdo" ? "tdo" : activeWholesaleStore;
  const selectedStoreStatus = storeStatus(activeProduct, selectedStore);
  const selectedStoreLinks = storeLinks(activeProduct, selectedStore);
  const selectedStoreAvailable = isStoreAvailable(activeProduct, selectedStore);
  const isSectionVisible = (section: ProductOverviewSectionKey) => visibleSections?.[section] !== false;
  const getBestColor = (window: ChartWindow): string => {
    if (skuSold && Object.keys(skuSold).length > 0) {
      const colorCounts: Record<string, number> = {};
      for (const [sku, qty] of Object.entries(skuSold)) {
        if (!qty) continue;
        const v = variants.find(vr => vr.sku === sku || (vr as any).raw_sku === sku || vr.sku?.toUpperCase() === sku?.toUpperCase());
        const col = v?.color || sku.split("-")[1] || "Unknown";
        colorCounts[col] = (colorCounts[col] || 0) + qty;
      }
      const sorted = Object.entries(colorCounts).sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && sorted[0][1] > 0) {
        return `${sorted[0][0]}(${sorted[0][1]})`;
      }
    }
    if (window === "60d") return (activeProduct as any).most_sold_color_60d || storeCard?.most_sold_color_60d || "-";
    if (window === "12m") return (activeProduct as any).most_sold_color_12m || storeCard?.most_sold_color_12m || (activeProduct as any).most_sold_color_90d || storeCard?.most_sold_color_90d || "-";
    if (window === "90d") return (activeProduct as any).most_sold_color_90d || storeCard?.most_sold_color_90d || "-";
    return (activeProduct as any).most_sold_color_30d || storeCard?.most_sold_color || "-";
  };
  const getBestSize = (window: ChartWindow): string => {
    if (skuSold && Object.keys(skuSold).length > 0) {
      const sizeCounts: Record<string, number> = {};
      for (const [sku, qty] of Object.entries(skuSold)) {
        if (!qty) continue;
        const v = variants.find(vr => vr.sku === sku || (vr as any).raw_sku === sku || vr.sku?.toUpperCase() === sku?.toUpperCase());
        const sz = v?.size || sku.split("-")[2] || "Unknown";
        sizeCounts[sz] = (sizeCounts[sz] || 0) + qty;
      }
      const sorted = Object.entries(sizeCounts).sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && sorted[0][1] > 0) {
        return `${sorted[0][0]}(${sorted[0][1]})`;
      }
    }
    if (window === "60d") return (activeProduct as any).most_sold_size_60d || storeCard?.most_sold_size_60d || "-";
    if (window === "12m") return (activeProduct as any).most_sold_size_12m || storeCard?.most_sold_size_12m || (activeProduct as any).most_sold_size_90d || storeCard?.most_sold_size_90d || "-";
    if (window === "90d") return (activeProduct as any).most_sold_size_90d || storeCard?.most_sold_size_90d || "-";
    return (activeProduct as any).most_sold_size_30d || storeCard?.most_sold_size || "-";
  };

  return <PageLoadingBoundary compact loading={!activeProduct} skeleton={(
      <BodySkeleton name="overview" kind="fields" labels={["Store","Status","Inventory","Price"]} rows={3} />
    )}>{(
    <div className={`space-y-4 ${className}`}>
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2 dark:shadow-none">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-dark-text3">Product Detail</div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-950 dark:text-dark-text">{activeProduct.style_number}</h2>
              {selectedStoreAvailable ? (
                <span className="inline-flex items-center rounded-full bg-emerald-500/20 px-2 py-0.5 text-[9px] font-bold text-emerald-400">
                  <span className="mr-1 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {selectedStoreStatus.toLowerCase()} on {STORE_LABELS[selectedStore]}
                </span>
              ) : detailLoading ? (
                <span role="status" aria-label="Loading product status" aria-live="polite" aria-busy="true" className="tdo-skeleton-surface tdo-skeleton-block h-4 w-16" />
              ) : (
                <span className="inline-flex items-center rounded-full bg-red-500/20 px-2 py-0.5 text-[9px] font-bold text-red-400">
                  <span className="mr-1 h-1.5 w-1.5 rounded-full border border-red-400" />
                  Not on {STORE_LABELS[selectedStore]}
                </span>
              )}
            </div>
            {activeProduct.vendor && <div className="text-xs text-slate-500 dark:text-dark-text3">{activeProduct.vendor}</div>}
            {detailError && (
              <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                <AlertTriangle size={13} />
                {detailError}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {overviewControls}
            {selectedStoreLinks.admin && (
              <a href={selectedStoreLinks.admin} target="_blank" rel="noreferrer" className="rounded-md bg-amber-500/15 px-2 py-1 text-[10px] text-amber-400 transition-colors hover:bg-amber-500/25">
                Admin
              </a>
            )}
            {selectedStoreLinks.storefront && (
              <a href={selectedStoreLinks.storefront} target="_blank" rel="noreferrer" className="rounded-md bg-indigo-500/15 px-2 py-1 text-[10px] text-indigo-400 transition-colors hover:bg-indigo-500/25">
                Store
              </a>
            )}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setStoreMainTab("tdo")}
            className={`rounded-lg border-2 px-5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all ${storeMainTab === "tdo" ? "" : "border-transparent bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:bg-dark-bg3/80 dark:hover:text-dark-text2"}`}
            style={storeMainTab === "tdo" ? { backgroundColor: STORE_COLORS.tdo.bg, borderColor: STORE_COLORS.tdo.border, color: STORE_COLORS.tdo.text } : {}}
          >
            <span className="flex items-center justify-center gap-1.5">
              {isStoreAvailable(activeProduct, "tdo") && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: STORE_COLORS.tdo.dot }} />}
              TDO
            </span>
          </button>
          <button
            type="button"
            disabled={!hasWholesaleProduct}
            onClick={() => {
              setStoreMainTab("wholesale");
              if (!isStoreAvailable(activeProduct, activeWholesaleStore)) setActiveWholesaleStore(firstAvailableWholesale);
            }}
            className={`rounded-lg border-2 px-5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all ${storeMainTab === "wholesale" ? "" : hasWholesaleProduct ? "border-transparent bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:bg-dark-bg3/80 dark:hover:text-dark-text2" : "cursor-not-allowed border-transparent bg-slate-100 text-slate-300 dark:bg-dark-bg3/50 dark:text-dark-text3/40"}`}
            style={storeMainTab === "wholesale" ? { backgroundColor: WHOLESALE_COLOR.bg, borderColor: WHOLESALE_COLOR.border, color: WHOLESALE_COLOR.text } : {}}
          >
            <span className="flex items-center justify-center gap-1.5">
              {hasWholesaleProduct && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: WHOLESALE_COLOR.dot }} />}
              Wholesale
            </span>
          </button>
        </div>
        {storeMainTab === "wholesale" && (
          <div className="mx-auto mt-2.5 flex w-fit flex-wrap justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-dark-border/40 dark:bg-dark-bg3/50">
            {WHOLESALE_STORES.map(store => {
              const isActive = activeWholesaleStore === store;
              const hasProduct = isStoreAvailable(activeProduct, store);
              const color = STORE_COLORS[store];
              return (
                <button
                  key={store}
                  type="button"
                  disabled={!hasProduct}
                  onClick={() => setActiveWholesaleStore(store)}
                  className={`rounded-md border px-3.5 py-0.5 text-[10px] font-bold uppercase transition-all ${isActive ? "shadow-sm" : hasProduct ? "border-transparent bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:bg-dark-bg3/50 dark:text-dark-text3 dark:hover:bg-dark-border2 dark:hover:text-dark-text2" : "cursor-not-allowed border-transparent bg-slate-100 text-slate-300 dark:bg-dark-bg3/20 dark:text-dark-text3/30"}`}
                  style={isActive ? { backgroundColor: color.bg, borderColor: color.border, color: color.text } : {}}
                >
                  <span className="flex items-center justify-center gap-1.5">
                    {hasProduct && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color.dot }} />}
                    {STORE_LABELS[store]}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className={`${isSectionVisible("chart") ? "" : "hidden "}rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2/50 dark:shadow-none`}>
        <div className="mb-3.5 flex items-center justify-between border-b border-slate-200 pb-3 dark:border-dark-border/40">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-900 dark:text-dark-text">
            <BarChart2 size={11} />
            Pageviews & {selectedStore === "faire" ? "Faire Sold" : "Sold"} ({chartWindow === "12m" ? "12 Months" : `${CHART_DAYS[chartWindow]} days`})
          </div>
          <div className="flex items-center gap-1">
            {(["30d", "60d", "90d", "12m"] as const).map(window => (
              <button
                key={window}
                type="button"
                onClick={() => setChartWindow(window)}
                className={`h-6 rounded-md border px-2.5 text-[10px] font-bold transition-all ${chartWindow === window
                  ? "border-emerald-400 bg-emerald-50 text-emerald-700 shadow-[0_0_8px_rgba(16,185,129,0.15)] dark:bg-emerald-500/15 dark:text-emerald-300"
                  : "border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300 hover:text-slate-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-dark-border/80 dark:hover:text-dark-text2"
                }`}
              >
                {window}
              </button>
            ))}
          </div>
        </div>

        <div className="mb-3 flex items-center justify-between text-[10px]">
          <div className="flex gap-4">
            <span className="text-slate-500 dark:text-dark-text3">Views: <span className="font-bold text-indigo-600 dark:text-indigo-400">{chartTotals.views.toLocaleString()}</span></span>
            <span className="text-slate-500 dark:text-dark-text3">Sold: <span className="font-bold text-emerald-600 dark:text-emerald-400">{chartTotals.sold.toLocaleString()}</span></span>
          </div>
          <button
            type="button"
            onClick={() => setShowChart(value => !value)}
            className="flex items-center gap-1 text-indigo-600 transition-colors hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
          >
            {showChart ? <><EyeOff size={10} /> Hide Graph</> : <><Eye size={10} /> Show Graph</>}
          </button>
        </div>

        {showChart && (
          <PageLoadingBoundary compact loading={!!((pvLoading || soldLoading))} skeleton={<BodySkeleton name="Product Style Overview" kind="chart" rows={4} />}>{(pvLoading || soldLoading) ? null : (
            <ProductAnalyticsChart data={chartData} />
          )}</PageLoadingBoundary>
        )}
        {pvError && !pvLoading && chartTotals.views === 0 && (
          <div className="mt-2 text-[9px] font-semibold text-amber-400/80">{pvError}</div>
        )}
      </div>

      <div className={`${isSectionVisible("variants") ? "" : "hidden "}rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-dark-border dark:bg-dark-bg2/50 dark:shadow-none`}>
        <ProductVariantsTable
          storeLabel={STORE_LABELS[selectedStore]}
          variants={variants}
          soldLabel={variantSoldLabel}
          skuSold={skuSold}
          isFaire={selectedStore === "faire"}
          loading={storeCardLoading}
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

        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg border border-fuchsia-200 bg-fuchsia-50 p-3 dark:border-fuchsia-500/25 dark:bg-fuchsia-500/10">
            <div className="text-[9px] font-bold uppercase tracking-wider text-fuchsia-600 dark:text-fuchsia-300/80">Best Color ({chartWindow.toUpperCase()})</div>
            <div className="mt-0.5 text-sm font-black text-fuchsia-700 dark:text-fuchsia-200">{getBestColor(chartWindow)}</div>
          </div>
          <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 dark:border-sky-500/25 dark:bg-sky-500/10">
            <div className="text-[9px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-300/80">Best Size ({chartWindow.toUpperCase()})</div>
            <div className="mt-0.5 text-sm font-black text-sky-700 dark:text-sky-200">{getBestSize(chartWindow)}</div>
          </div>
        </div>
      </div>

      <Section hidden={!isSectionVisible("notes")} title="Notes" icon={<Eye size={14} />} action={<ActionButton onClick={() => onOpenMode("notes")}>Open Notes</ActionButton>}>
        <div className="max-h-28 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-700 custom-scrollbar dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2">
          {noteText || <span className="italic text-slate-500 dark:text-dark-text3">No notes yet.</span>}
        </div>
      </Section>
    </div>
  )}</PageLoadingBoundary>;
}
