import ColorableTable from "../table/ColorableTable";
﻿import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
﻿import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { ChevronDown, ChevronUp, Package, RefreshCw, X } from "lucide-react";
import { api } from "../../lib/api";
import type { Product, Variant } from "../../types";

const STORES = ["tdo", "wdo", "kos", "im"] as const;
type StoreKey = typeof STORES[number];
const STORE_LABELS: Record<StoreKey, string> = { tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM" };
const STORE_COLORS: Record<StoreKey, { bg: string; text: string; border: string; dot: string }> = {
  tdo: { bg: "rgba(99,102,241,0.2)", text: "#818cf8", border: "rgba(99,102,241,0.55)", dot: "#818cf8" },
  wdo: { bg: "rgba(16,185,129,0.2)", text: "#34d399", border: "rgba(16,185,129,0.45)", dot: "#34d399" },
  kos: { bg: "rgba(245,158,11,0.2)", text: "#fbbf24", border: "rgba(245,158,11,0.45)", dot: "#fbbf24" },
  im: { bg: "rgba(217,70,239,0.2)", text: "#e879f9", border: "rgba(217,70,239,0.45)", dot: "#e879f9" },
};

const SOLD_WINDOWS = [
  { key: "30d", label: "30d", days: 30 },
  { key: "60d", label: "60d", days: 60 },
  { key: "90d", label: "90d", days: 90 },
  { key: "12m", label: "12m", days: 365 },
] as const;
type SoldWindow = typeof SOLD_WINDOWS[number]["key"];
type SortKey = "price" | "sold" | "available";
type SortDirection = "asc" | "desc";
const SOLD_WINDOW_DAYS: Record<SoldWindow, number> = SOLD_WINDOWS.reduce((acc, window) => ({ ...acc, [window.key]: window.days }), {} as Record<SoldWindow, number>);
const SOLD_WINDOW_LABELS: Record<SoldWindow, string> = SOLD_WINDOWS.reduce((acc, window) => ({ ...acc, [window.key]: window.label }), {} as Record<SoldWindow, string>);

type VariantTrackerCard = {
  first_image_url?: string;
  total_stock?: number;
  date_created?: string | null;
  published_at?: string | null;
  variants?: Variant[];
  images?: { image_id?: string; src?: string; alt?: string; position?: number }[];
};

type VariantTrackerGroup = {
  key: string;
  name: string;
  image: string;
  price: string;
  priceValue: number;
  available: number;
  sold: number;
  variants: Variant[];
};

function moneyNumber(value: unknown): number {
  const n = Number(String(value ?? "").replace(/[$,]/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function formatProductDate(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function moneyValue(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  if (raw.startsWith("$")) return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : raw;
}

function inventoryValue(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function normalizeSku(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

function soldForVariant(variant: Variant, soldBySku: Record<string, number>): number {
  const sku = normalizeSku(variant.sku);
  return sku ? inventoryValue(soldBySku[sku]) : 0;
}

function sortDirectionMultiplier(direction: SortDirection): number {
  return direction === "asc" ? 1 : -1;
}

function variantSortValue(variant: Variant, key: SortKey, soldBySku: Record<string, number>): number {
  if (key === "price") return moneyNumber(variant.price);
  if (key === "sold") return soldForVariant(variant, soldBySku);
  return inventoryValue(variant.inventory_quantity);
}

function groupSortValue(group: VariantTrackerGroup, key: SortKey): number {
  if (key === "price") return group.priceValue;
  if (key === "sold") return group.sold;
  return group.available;
}

function variantGroupName(variant: Variant): string {
  return String(variant.color || variant.option1 || variant.title || "Default").trim() || "Default";
}

function variantSize(variant: Variant): string {
  const direct = String(variant.size || variant.option2 || variant.option3 || "").trim();
  if (direct) return direct;
  const parts = String(variant.sku || "").split("-").map(part => part.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : "-";
}

function sizeSortValue(value: string): { rank: number; label: string } {
  const normalized = value.toUpperCase().replace(/\s+/g, "");
  const order: Record<string, number> = { XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6 };
  const plus = normalized.match(/^(\d+)XL$/);
  if (plus) return { rank: 6 + Number(plus[1]), label: normalized };
  const numeric = Number(normalized);
  if (Number.isFinite(numeric)) return { rank: numeric, label: normalized };
  return { rank: order[normalized] ?? Number.MAX_SAFE_INTEGER, label: normalized };
}

function availableStores(product: Product): StoreKey[] {
  const stores = STORES.filter(store => Boolean((product as any)[`${store}_product_id`] || (store === "tdo" && product.admin_link)));
  return stores.length ? stores : ["tdo"];
}

function imageForGroup(variants: Variant[], name: string, images: VariantTrackerCard["images"]): string {
  const imageRows = images || [];
  const variantImageId = variants.map(variant => String((variant as any).image_id || "").trim()).find(Boolean);
  const exact = variantImageId ? imageRows.find(image => String(image.image_id || "") === variantImageId) : undefined;
  if (exact?.src) return exact.src;
  const normalized = name.toLowerCase();
  const textMatch = imageRows.find(image => `${image.alt || ""} ${image.src || ""}`.toLowerCase().includes(normalized));
  return textMatch?.src || "";
}

function hoverPreviewPosition(rect: DOMRect): { x: number; y: number } {
  const gap = 12;
  const previewWidth = 192;
  const previewHeight = 256;
  const viewportWidth = window.innerWidth || 1280;
  const viewportHeight = window.innerHeight || 720;
  const x = rect.right + gap + previewWidth < viewportWidth ? rect.right + gap : Math.max(gap, rect.left - gap - previewWidth);
  const y = Math.min(Math.max(gap, rect.top), Math.max(gap, viewportHeight - previewHeight - gap));
  return { x, y };
}

function VariantImage({
  src,
  alt,
  onOpen,
  onHover,
  onLeave,
  size = "lg",
  canOpen = true,
}: {
  src: string;
  alt: string;
  onOpen: (src: string, alt: string) => void;
  onHover: (src: string, alt: string, position: { x: number; y: number }) => void;
  onLeave: () => void;
  size?: "sm" | "lg";
  canOpen?: boolean;
}) {
  const boxClass = size === "sm" ? "h-12 w-9" : "h-16 w-12";
  if (!src) {
    return <div className={`flex ${boxClass} items-center justify-center rounded-md border border-dark-border bg-dark-bg`}><Package size={14} className="text-dark-text3" /></div>;
  }
  const showHover = (event: ReactMouseEvent<HTMLButtonElement>) => {
    onHover(src, alt, hoverPreviewPosition(event.currentTarget.getBoundingClientRect()));
  };
  return (
    <button
      type="button"
      disabled={!canOpen}
      onClick={() => onOpen(src, alt)}
      onMouseEnter={showHover}
      onMouseMove={showHover}
      onMouseLeave={onLeave}
      className={`block ${boxClass} overflow-hidden rounded-md border border-dark-border bg-dark-bg transition hover:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-400/60`}
      title="Open image"
    >
      <img src={src} alt={alt} className="h-full w-full object-cover" loading="lazy" />
    </button>
  );
}

export default function VariantTrackerTab({ product, onRefresh, canSync = true, canOpenImage = true, sourceKey }: { product: Product; onRefresh: () => void; canSync?: boolean; canOpenImage?: boolean; sourceKey?: string | number }) {
  const stores = useMemo(() => availableStores(product), [product]);
  const [activeStore, setActiveStore] = useState<StoreKey>(stores[0] || "tdo");
  const [soldWindow, setSoldWindow] = useState<SoldWindow>("30d");
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [showOosSoldOnly, setShowOosSoldOnly] = useState(false);
  const sourceScope = useMemo(() => ({}), [product.style_number, product.vendor, activeStore, soldWindow, sourceKey]);
  const sourceRef = useRef(sourceScope);
  sourceRef.current = sourceScope;
  const mountedRef = useRef(false);
  const syncScope = useMemo(() => ({ allowed: canSync }), [sourceScope, canSync]);
  const syncRef = useRef(syncScope);
  syncRef.current = syncScope;
  const imageScope = useMemo(() => ({ allowed: canOpenImage }), [sourceScope, canOpenImage]);
  const imageRef = useRef(imageScope);
  imageRef.current = imageScope;
  const cardRequestRef = useRef<object | null>(null);
  const soldRequestRef = useRef<object | null>(null);
  const [cardState, setCardState] = useState<{ source: object; data: VariantTrackerCard | null } | null>(null);
  const [soldState, setSoldState] = useState<{ source: object; data: Record<string, number> } | null>(null);
  const card = cardState?.source === sourceScope ? cardState.data : null;
  const soldBySku = useMemo(() => soldState?.source === sourceScope ? soldState.data : {}, [soldState, sourceScope]);
  const [loading, setLoading] = useState(false);
  const [soldLoading, setSoldLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);
  const [hoverImage, setHoverImage] = useState<{ src: string; alt: string; x: number; y: number } | null>(null);

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { setPreviewImage(null); setHoverImage(null); }, [imageScope]);
  useEffect(() => { setSyncing(false); }, [syncScope]);

  useEffect(() => {
    if (!stores.includes(activeStore)) setActiveStore(stores[0] || "tdo");
  }, [activeStore, stores]);

  const loadCard = useCallback(async (canFinish: () => boolean = () => true) => {
    if (!mountedRef.current || sourceRef.current !== sourceScope || !canFinish()) return;
    const request = {};
    cardRequestRef.current = request;
    const isCurrent = () => mountedRef.current && sourceRef.current === sourceScope && cardRequestRef.current === request;
    setLoading(true);
    setError("");
    try {
      const result = await api.getProductCard(product.style_number, activeStore, product.vendor || undefined) as VariantTrackerCard;
      if (isCurrent() && canFinish()) setCardState({ source: sourceScope, data: result });
    } catch (err: any) {
      if (isCurrent() && canFinish()) {
        setCardState({ source: sourceScope, data: null });
        setError(err?.message || "Variant tracker data unavailable");
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [activeStore, product.style_number, product.vendor, sourceScope]);

  const loadSold = useCallback(async (canFinish: () => boolean = () => true) => {
    if (!mountedRef.current || sourceRef.current !== sourceScope || !canFinish()) return;
    const request = {};
    soldRequestRef.current = request;
    const isCurrent = () => mountedRef.current && sourceRef.current === sourceScope && soldRequestRef.current === request;
    setSoldLoading(true);
    try {
      const result = await api.getSkuSold(product.style_number, SOLD_WINDOW_DAYS[soldWindow], activeStore);
      if (!isCurrent() || !canFinish()) return;
      const normalized: Record<string, number> = {};
      Object.entries(result || {}).forEach(([sku, value]) => {
        normalized[normalizeSku(sku)] = inventoryValue(value);
      });
      setSoldState({ source: sourceScope, data: normalized });
    } catch {
      if (isCurrent() && canFinish()) setSoldState({ source: sourceScope, data: {} });
    } finally {
      if (isCurrent()) setSoldLoading(false);
    }
  }, [activeStore, product.style_number, soldWindow, sourceScope]);

  useEffect(() => {
    loadCard();
    loadSold();
  }, [loadCard, loadSold]);

  const outOfStockSoldVariants = useMemo(() => (card?.variants || []).filter(variant =>
    inventoryValue(variant.inventory_quantity) <= 0 && soldForVariant(variant, soldBySku) > 0
  ), [card, soldBySku]);

  useEffect(() => {
    if (showOosSoldOnly && outOfStockSoldVariants.length === 0) setShowOosSoldOnly(false);
  }, [outOfStockSoldVariants.length, showOosSoldOnly]);

  const groups = useMemo<VariantTrackerGroup[]>(() => {
    const grouped = new Map<string, Variant[]>();
    const sourceVariants = showOosSoldOnly ? outOfStockSoldVariants : (card?.variants || []);
    sourceVariants.forEach(variant => {
      const name = variantGroupName(variant);
      grouped.set(name, [...(grouped.get(name) || []), variant]);
    });
    const fallback = card?.first_image_url || product.first_image_url || "";
    const mapped = Array.from(grouped.entries()).map(([name, variants], index) => {
      const sizeSortedVariants = [...variants].sort((a, b) => {
        const aSize = sizeSortValue(variantSize(a));
        const bSize = sizeSortValue(variantSize(b));
        return aSize.rank - bSize.rank || aSize.label.localeCompare(bSize.label, undefined, { numeric: true });
      });
      const sortedVariants = sortKey ? [...sizeSortedVariants].sort((a, b) => {
        const diff = variantSortValue(a, sortKey, soldBySku) - variantSortValue(b, sortKey, soldBySku);
        if (diff !== 0) return diff * sortDirectionMultiplier(sortDirection);
        const aSize = sizeSortValue(variantSize(a));
        const bSize = sizeSortValue(variantSize(b));
        return aSize.rank - bSize.rank || aSize.label.localeCompare(bSize.label, undefined, { numeric: true });
      }) : sizeSortedVariants;
      const prices = sizeSortedVariants.map(v => moneyNumber(v.price)).filter(Number.isFinite);
      const minPrice = prices.length ? Math.min(...prices) : moneyNumber(sizeSortedVariants[0]?.price);
      return {
        key: name,
        name,
        image: imageForGroup(sizeSortedVariants, name, card?.images || []),
        price: moneyValue(minPrice),
        priceValue: minPrice,
        available: sizeSortedVariants.reduce((sum, variant) => sum + inventoryValue(variant.inventory_quantity), 0),
        sold: sizeSortedVariants.reduce((sum, variant) => sum + soldForVariant(variant, soldBySku), 0),
        variants: sortedVariants,
      };
    });
    return mapped.sort((a, b) => {
      if (!sortKey) return a.name.localeCompare(b.name, undefined, { numeric: true });
      const diff = groupSortValue(a, sortKey) - groupSortValue(b, sortKey);
      return diff !== 0 ? diff * sortDirectionMultiplier(sortDirection) : a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }, [card, outOfStockSoldVariants, product.first_image_url, showOosSoldOnly, soldBySku, sortDirection, sortKey]);

  useEffect(() => {
    setExpandedGroups(prev => {
      const next = { ...prev };
      groups.forEach((group, index) => {
        if (next[group.key] === undefined) next[group.key] = index === 0;
      });
      return next;
    });
  }, [groups]);

  const refreshFromShopify = async () => {
    const canContinue = () => mountedRef.current && sourceRef.current === sourceScope && syncRef.current === syncScope && syncScope.allowed;
    if (!canContinue()) return;
    setSyncing(true);
    setError("");
    try {
      await api.syncVariants(product.style_number, activeStore);
      if (!canContinue()) return;
      await loadCard(canContinue);
      if (!canContinue()) return;
      await loadSold(canContinue);
      if (!canContinue()) return;
      onRefresh();
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Variant refresh failed");
    } finally {
      if (canContinue()) setSyncing(false);
    }
  };

  const openImage = (src: string, alt: string) => {
    if (!mountedRef.current || imageRef.current !== imageScope || !imageScope.allowed) return;
    setHoverImage(null);
    setPreviewImage({ src, alt });
  };
  const showHoverImage = (src: string, alt: string, position: { x: number; y: number }) => {
    if (mountedRef.current && imageRef.current === imageScope && imageScope.allowed) setHoverImage({ src, alt, ...position });
  };
  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection(prev => prev === "desc" ? "asc" : "desc");
      return;
    }
    setSortKey(key);
    setSortDirection("desc");
  };
  const sortHeader = (key: SortKey, label: string) => {
    const active = sortKey === key;
  return (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        className={`inline-flex items-center gap-1 rounded px-1.5 py-1 text-left text-[11px] font-semibold uppercase transition ${active ? "text-indigo-300" : "text-dark-text3 hover:text-dark-text"}`}
        title={`Sort by ${label}`}
      >
        <span>{label}</span>
        {active ? (sortDirection === "desc" ? <ChevronDown size={13} /> : <ChevronUp size={13} />) : <ChevronDown size={13} className="opacity-25" />}
      </button>
    );
  };
  const createdAtLabel = formatProductDate(card?.date_created ?? product.date_created ?? (product as any).created_at);
  const publishedAtLabel = formatProductDate(card?.published_at ?? (product as any).published_at);
  const wholesaleStores = stores.filter(store => store !== "tdo");
  const hasTdoStore = stores.includes("tdo");
  const hasWholesaleStore = wholesaleStores.length > 0;
  const firstWholesaleStore = wholesaleStores[0] || "wdo";
  const activeMainStoreTab = activeStore === "tdo" ? "tdo" : "wholesale";

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <VariantImage src={product.first_image_url || ""} alt={product.style_number} canOpen={canOpenImage} onOpen={openImage} onHover={showHoverImage} onLeave={() => setHoverImage(null)} size="sm" />
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Variant Tracker - {product.style_number}</div>
              <div className="mt-1 text-xs text-dark-text2">{loading ? "Loading variants..." : `${groups.length} option group${groups.length === 1 ? "" : "s"} | ${showOosSoldOnly ? outOfStockSoldVariants.length : (card?.variants?.length || 0)} variants`}</div>
              <div className="mt-0.5 text-[10px] text-dark-text3">Total available: {inventoryValue(card?.total_stock).toLocaleString()} | Sold {SOLD_WINDOW_LABELS[soldWindow]}: {groups.reduce((sum, group) => sum + group.sold, 0).toLocaleString()}</div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-dark-text3">
                <span className="inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 py-0.5"><span className="font-semibold uppercase text-dark-text3">Created at</span><span className="font-semibold text-dark-text2">{createdAtLabel}</span></span>
                <span className="inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 py-0.5"><span className="font-semibold uppercase text-dark-text3">Published at</span><span className="font-semibold text-dark-text2">{publishedAtLabel}</span></span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex h-8 items-center rounded-md border border-dark-border bg-dark-bg p-0.5" title="Sold date range">
              {SOLD_WINDOWS.map(window => (
                <button
                  key={window.key}
                  type="button"
                  onClick={() => setSoldWindow(window.key)}
                  disabled={soldLoading && soldWindow === window.key}
                  className={`h-7 rounded px-2.5 text-[11px] font-semibold transition ${soldWindow === window.key
                    ? "bg-indigo-500 text-white shadow-sm"
                    : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
                  }`}
                >
                  {window.label}
                </button>
              ))}
            </div>
            <button type="button" onClick={refreshFromShopify} disabled={!canSync || loading || syncing || soldLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200 disabled:opacity-50" aria-busy={loading || syncing}>
              <RefreshCw size={13} />  {loading || syncing ? "Refreshing…" : "Refresh"} </button>
          </div>
        </div>

        <div className="ml-[68px] mt-3 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!hasTdoStore}
            onClick={() => setActiveStore("tdo")}
            className={`rounded-lg border-2 px-5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all ${activeMainStoreTab === "tdo" ? "" : hasTdoStore ? "border-transparent bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:bg-dark-bg3/80 dark:hover:text-dark-text2" : "cursor-not-allowed border-transparent bg-slate-100 text-slate-300 dark:bg-dark-bg3/50 dark:text-dark-text3/40"}`}
            style={activeMainStoreTab === "tdo" ? { backgroundColor: STORE_COLORS.tdo.bg, borderColor: STORE_COLORS.tdo.border, color: STORE_COLORS.tdo.text } : {}}
          >
            <span className="flex items-center justify-center gap-1.5">
              {hasTdoStore && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: STORE_COLORS.tdo.dot }} />}
              TDO
            </span>
          </button>
          <button
            type="button"
            disabled={!hasWholesaleStore}
            onClick={() => setActiveStore(activeStore === "tdo" ? firstWholesaleStore : activeStore)}
            className={`rounded-lg border-2 px-5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all ${activeMainStoreTab === "wholesale" ? "" : hasWholesaleStore ? "border-transparent bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:bg-dark-bg3/80 dark:hover:text-dark-text2" : "cursor-not-allowed border-transparent bg-slate-100 text-slate-300 dark:bg-dark-bg3/50 dark:text-dark-text3/40"}`}
            style={activeMainStoreTab === "wholesale" ? { backgroundColor: "rgba(139,92,246,0.2)", borderColor: "rgba(167,139,250,0.65)", color: "#a78bfa" } : {}}
          >
            <span className="flex items-center justify-center gap-1.5">
              {hasWholesaleStore && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: "#a78bfa" }} />}
              Wholesale
            </span>
          </button>
        </div>

        {activeMainStoreTab === "wholesale" && hasWholesaleStore && (
          <div className="mt-3 flex justify-center">
            <div className="flex w-fit flex-wrap items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-dark-border/40 dark:bg-dark-bg3/50" title="Wholesale store">
              {wholesaleStores.map(store => {
                const isActive = activeStore === store;
                const color = STORE_COLORS[store];
                return (
                  <button
                    key={store}
                    type="button"
                    onClick={() => setActiveStore(store)}
                    className={`rounded-md border px-3.5 py-0.5 text-[10px] font-bold uppercase transition-all ${isActive ? "shadow-sm" : "border-transparent bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:bg-dark-bg3/50 dark:text-dark-text3 dark:hover:bg-dark-border2 dark:hover:text-dark-text2"}`}
                    style={isActive ? { backgroundColor: color.bg, borderColor: color.border, color: color.text } : {}}
                  >
                    <span className="flex items-center justify-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color.dot }} />
                      {STORE_LABELS[store]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {error && !card?.variants?.length && <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">{error}</div>}

      <div className="overflow-x-auto rounded-lg border border-dark-border custom-scrollbar">
        <PageLoadingBoundary compact loading={!!(loading && groups.length === 0)} skeleton={<BodySkeleton name="variant data" kind="table" labels={["SKU","Size","Color","Price","Inventory","Status"]} rows={3} />}>{<ColorableTable id="VariantTrackerTab-1"><table className="min-w-full text-xs">
          <thead className="bg-dark-bg2 text-dark-text3">
            <tr>
              <th className="w-10 whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase"></th>
              <th className="w-16 whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Image</th>
              <th className="px-2 py-2.5 text-left font-semibold uppercase">Variant</th>
              <th className="whitespace-nowrap px-2 py-2.5 text-left">{sortHeader("price", "Price")}</th>
              <th className="whitespace-nowrap px-2 py-2.5 text-left">{sortHeader("sold", `Sold ${SOLD_WINDOW_LABELS[soldWindow]}`)}</th>
              <th className="whitespace-nowrap px-2 py-2.5 text-left">{sortHeader("available", "Available")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-dark-border/50">
            {loading && groups.length === 0 ? (
              <tr><td colSpan={6} className="px-3 py-10 text-center text-xs text-dark-text3"><></></td></tr>
            ) : groups.length === 0 ? (
              <tr><td colSpan={6} className="px-3 py-10 text-center text-xs text-dark-text3">{showOosSoldOnly ? "No out-of-stock variants sold in this range." : "No variants found for this style."}</td></tr>
            ) : groups.map(group => {
              const expanded = expandedGroups[group.key] !== false;
  return (
                <Fragment key={group.key}>
                  <tr className="bg-dark-bg2/25 hover:bg-dark-bg3/50 h-10">
                    <td className="px-2 py-2 align-middle">
                      <button type="button" onClick={() => setExpandedGroups(prev => ({ ...prev, [group.key]: !expanded }))} className="flex h-7 w-7 items-center justify-center rounded-md text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" title={expanded ? "Collapse variants" : "Expand variants"}>
                        {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                    </td>
                    <td className="px-2 py-2"><VariantImage src={group.image} alt={group.name} canOpen={canOpenImage} onOpen={openImage} onHover={showHoverImage} onLeave={() => setHoverImage(null)} /></td>
                    <td className="px-2 py-2">
                      <button type="button" onClick={() => setExpandedGroups(prev => ({ ...prev, [group.key]: !expanded }))} className="text-left">
                        <div className="font-semibold text-dark-text">{group.name}</div>
                        <div className="mt-0.5 text-[11px] text-dark-text3">{group.variants.length} variant{group.variants.length === 1 ? "" : "s"}</div>
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text2">{group.price}</td>
                    <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text">{soldLoading ? "..." : group.sold.toLocaleString()}</td>
                    <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text">{group.available.toLocaleString()}</td>
                  </tr>
                  {expanded && group.variants.map((variant, index) => (
                    <tr key={variant.variant_id || `${group.key}-${variant.sku || index}`} className="border-t border-dashed border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                      <td className="px-2 py-2"></td>
                      <td className="px-2 py-2"><VariantImage src={group.image} alt={`${group.name} ${variantSize(variant)}`} canOpen={canOpenImage} onOpen={openImage} onHover={showHoverImage} onLeave={() => setHoverImage(null)} size="sm" /></td>
                      <td className="px-2 py-2">
                        <div className="font-medium text-dark-text2">{variantSize(variant)}</div>
                        <div className="mt-0.5 text-[10px] text-dark-text3">{variant.sku || "-"}</div>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{moneyValue(variant.price)}</td>
                      <td className="whitespace-nowrap px-2 py-2 font-medium text-dark-text2">{soldLoading ? "..." : soldForVariant(variant, soldBySku).toLocaleString()}</td>
                      <td className="whitespace-nowrap px-2 py-2 font-medium text-dark-text2">{inventoryValue(variant.inventory_quantity).toLocaleString()}</td>
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table></ColorableTable>}</PageLoadingBoundary>
      </div>

      {canOpenImage && hoverImage && !previewImage && (
        <div
          className="pointer-events-none fixed z-[130] rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-2xl"
          style={{ left: hoverImage.x, top: hoverImage.y }}
        >
          <img src={hoverImage.src} alt={hoverImage.alt} className="h-64 w-48 rounded-md object-cover" />
        </div>
      )}

      {canOpenImage && previewImage && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-6" onClick={() => setPreviewImage(null)}>
          <div className="relative max-h-[90vh] max-w-[90vw] rounded-xl border border-dark-border bg-dark-bg2 p-2 shadow-2xl" onClick={event => event.stopPropagation()}>
            <button type="button" onClick={() => setPreviewImage(null)} className="absolute right-3 top-3 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80" title="Close image">
              <X size={16} />
            </button>
            <img src={previewImage.src} alt={previewImage.alt} className="max-h-[84vh] max-w-[84vw] rounded-lg object-contain" />
          </div>
        </div>
      )}
    </div>
  );
}



