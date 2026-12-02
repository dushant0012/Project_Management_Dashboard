import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, RefreshCw, Store } from "lucide-react";
import { api } from "../../lib/api";
import type { Product } from "../../types";

type StoreKey = "tdo" | "wdo" | "kos" | "im" | "faire" | "faire_im";
type StoreCard = {
  retail_price?: number | null;
  wholesale_price?: number | null;
  total_stock?: number;
  store_status?: string;
  product_url?: string;
  admin_link?: string;
  variants?: unknown[];
  colors?: Array<{ name?: string }>;
};

const priceForStore = (store: StoreKey, card?: StoreCard) =>
  store.startsWith("faire")
    ? card?.wholesale_price ?? null
    : card?.retail_price ?? null;

const STORES: StoreKey[] = ["tdo", "wdo", "kos", "im", "faire", "faire_im"];
const LABELS: Record<StoreKey, string> = {
  tdo: "TDO",
  wdo: "WDO",
  kos: "KOS",
  im: "IM",
  faire: "Faire",
  faire_im: "Faire IM",
};
const STORE_SUBTITLES: Record<StoreKey, string> = {
  tdo: "TDO Store",
  wdo: "WDO Store",
  kos: "KOS Store",
  im: "IM Store",
  faire: "Faire Wholesale",
  faire_im: "Faire IM Store",
};
const STORE_BADGES: Record<StoreKey, string> = {
  tdo: "bg-blue-600",
  wdo: "bg-emerald-600",
  kos: "bg-amber-600",
  im: "bg-purple-600",
  faire: "bg-sky-600",
  faire_im: "bg-cyan-600",
};
const STORE_BADGE_LABELS: Record<StoreKey, string> = {
  tdo: "TDO",
  wdo: "WDO",
  kos: "KOS",
  im: "IM",
  faire: "FAIRE",
  faire_im: "F-IM",
};

const money = (value: number | null | undefined) =>
  value == null
    ? "-"
    : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);

const statusText = (status?: string) =>
  !status || status === "none" || status === "unavailable"
    ? "Unavailable"
    : status.replace(/_/g, " ");

const colorSummary = (colors?: Array<{ name?: string }>) => {
  const names = (colors || [])
    .map((color) => String(color.name || "").trim())
    .filter(Boolean);
  return names.length ? names.join(", ") : "-";
};

function getStatusBadge(status?: string, hasData?: boolean) {
  const norm = String(status || "").trim().toLowerCase();
  if (
    norm === "active" ||
    norm === "published" ||
    (hasData && norm !== "draft" && norm !== "archived")
  ) {
    return {
      text: norm === "published" ? "Published" : "Active",
      bg: "bg-emerald-50 dark:bg-emerald-950/40",
      border: "border-emerald-200 dark:border-emerald-800/50",
      textColor: "text-emerald-700 dark:text-emerald-300",
      dot: "bg-emerald-500",
    };
  }
  if (norm === "draft") {
    return {
      text: "Draft",
      bg: "bg-amber-50 dark:bg-amber-950/40",
      border: "border-amber-200 dark:border-amber-800/50",
      textColor: "text-amber-700 dark:text-amber-300",
      dot: "bg-amber-500",
    };
  }
  if (norm === "archived") {
    return {
      text: "Archived",
      bg: "bg-purple-50 dark:bg-purple-950/40",
      border: "border-purple-200 dark:border-purple-800/50",
      textColor: "text-purple-700 dark:text-purple-300",
      dot: "bg-purple-500",
    };
  }
  return {
    text: "Unavailable",
    bg: "bg-slate-100 dark:bg-slate-800/50",
    border: "border-slate-200 dark:border-slate-700",
    textColor: "text-slate-500 dark:text-slate-400",
    dot: "bg-slate-400",
  };
}

type SortField = "price" | "inventory" | "variants" | null;
type SortDirection = "asc" | "desc";

export default function ProductComparisonTab({ product }: { product: Product }) {
  const [cards, setCards] = useState<Partial<Record<StoreKey, StoreCard>>>({});
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sortField, setSortField] = useState<SortField>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDirection === "desc") {
        setSortDirection("asc");
      } else {
        setSortField(null);
        setSortDirection("desc");
      }
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
  };

  const sortedStores = useMemo(() => {
    if (!sortField) return STORES;
    return [...STORES].sort((a, b) => {
      const cardA = cards[a];
      const cardB = cards[b];
      let valA: number | null = null;
      let valB: number | null = null;

      if (sortField === "price") {
        valA = priceForStore(a, cardA);
        valB = priceForStore(b, cardB);
      } else if (sortField === "inventory") {
        valA = cardA?.total_stock ?? null;
        valB = cardB?.total_stock ?? null;
      } else if (sortField === "variants") {
        valA = cardA?.variants ? cardA.variants.length : null;
        valB = cardB?.variants ? cardB.variants.length : null;
      }

      if (valA === valB) return 0;
      if (valA === null) return 1;
      if (valB === null) return -1;

      return sortDirection === "asc" ? valA - valB : valB - valA;
    });
  }, [cards, sortField, sortDirection]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all(
      STORES.map(async (store) => {
        try {
          const card = await api.getProductCard(
            product.style_number,
            store,
            product.vendor || undefined
          );
          return [store, card] as const;
        } catch (err) {
          console.warn(`[Comparison] Error loading ${store}:`, err);
          return [store, null] as const;
        }
      })
    )
      .then((storeCards) => {
        if (cancelled) return;
        const result: Partial<Record<StoreKey, StoreCard>> = {};
        for (const [store, card] of storeCards) {
          if (card) {
            result[store] = card;
          }
        }
        setCards(result);
      })
      .catch(() => {
        if (!cancelled) setCards({});
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [product.style_number, product.vendor, refreshKey]);

  const variants = useMemo(
    () =>
      Object.values(cards).reduce(
        (total, card) => total + Number(card?.variants?.length || 0),
        0
      ),
    [cards]
  );

  return (
    <section className="space-y-4 text-slate-800 dark:text-dark-text">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/90 pb-3 dark:border-dark-border">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            Store comparison
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-dark-text3">
            Availability, price, inventory and details across all connected stores and marketplaces.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRefreshKey((key) => key + 1)}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text dark:hover:bg-dark-bg3 cursor-pointer"
         aria-busy={loading}>
          <RefreshCw size={13} />
          <span>Refresh</span>
        {loading && <span className="sr-only">Working…</span>}</button>
      </div>

      {/* Summary Row */}
      <div className="grid grid-cols-3 overflow-hidden rounded-xl border border-slate-200/90 bg-white text-center shadow-2xs dark:border-dark-border dark:bg-dark-bg2">
        <Summary label="Style" value={product.style_number} />
        <Summary label="Vendor" value={product.vendor || "-"} />
        <Summary label="Total Variants" value={variants.toLocaleString()} />
      </div>

      {/* Store Comparison Table / List View */}
      <div className="relative overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs dark:border-dark-border dark:bg-dark-bg2"><PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Product Comparison" kind="table" labels={["Store","Status","Colors","Store Admin / Link"]} rows={4} />}>{<>
        
        <div className="overflow-x-auto">
          <ColorableTable id="ProductComparisonTab-1"><table className="w-full min-w-[700px] text-left text-xs">
            <thead>
              <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-dark-text3">
                <th className="px-2 py-2.5">Store</th>
                <th className="px-2 py-2.5">Status</th>
                <th
                  onClick={() => handleSort("price")}
                  className="px-2 py-2.5 text-right cursor-pointer select-none transition-colors hover:text-slate-900 dark:hover:text-white"
                  title="Click to sort by Price"
                >
                  <span className="inline-flex items-center justify-end gap-1">
                    <span>Price</span>
                    {sortField === "price" ? (
                      sortDirection === "asc" ? (
                        <ArrowUp size={12} className="text-indigo-600 dark:text-indigo-400" />
                      ) : (
                        <ArrowDown size={12} className="text-indigo-600 dark:text-indigo-400" />
                      )
                    ) : (
                      <ArrowUpDown size={12} className="opacity-35 hover:opacity-100" />
                    )}
                  </span>
                </th>
                <th
                  onClick={() => handleSort("inventory")}
                  className="px-2 py-2.5 text-right cursor-pointer select-none transition-colors hover:text-slate-900 dark:hover:text-white"
                  title="Click to sort by Inventory"
                >
                  <span className="inline-flex items-center justify-end gap-1">
                    <span>Inventory</span>
                    {sortField === "inventory" ? (
                      sortDirection === "asc" ? (
                        <ArrowUp size={12} className="text-indigo-600 dark:text-indigo-400" />
                      ) : (
                        <ArrowDown size={12} className="text-indigo-600 dark:text-indigo-400" />
                      )
                    ) : (
                      <ArrowUpDown size={12} className="opacity-35 hover:opacity-100" />
                    )}
                  </span>
                </th>
                <th className="px-2 py-2.5">Colors</th>
                <th
                  onClick={() => handleSort("variants")}
                  className="px-2 py-2.5 text-center cursor-pointer select-none transition-colors hover:text-slate-900 dark:hover:text-white"
                  title="Click to sort by Variants"
                >
                  <span className="inline-flex items-center justify-center gap-1">
                    <span>Variants</span>
                    {sortField === "variants" ? (
                      sortDirection === "asc" ? (
                        <ArrowUp size={12} className="text-indigo-600 dark:text-indigo-400" />
                      ) : (
                        <ArrowDown size={12} className="text-indigo-600 dark:text-indigo-400" />
                      )
                    ) : (
                      <ArrowUpDown size={12} className="opacity-35 hover:opacity-100" />
                    )}
                  </span>
                </th>
                <th className="px-2 py-2.5 text-right">Store Admin / Link</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50">
              {sortedStores.map((store) => {
                const card = cards[store];
                const adminLink =
                  card?.admin_link ||
                  (product as any)[`${store}_admin_link`] ||
                  card?.product_url ||
                  (product as any)[`${store}_store_link`];
                const linkText = store.startsWith("faire") ? "Open portal" : "Open admin";
                const price = priceForStore(store, card);
                const hasData = Boolean(
                  (card?.variants?.length ?? 0) > 0 ||
                  (card?.total_stock ?? 0) > 0 ||
                  (price != null && price > 0)
                );
                const badgeCfg = getStatusBadge(card?.store_status, hasData);
                const priceDisplay = money(price);
                const stock = card ? (card.total_stock ?? 0) : null;
                const colorText = colorSummary(card?.colors);
                const variantsCount = card?.variants?.length ?? null;

                return (
                  <tr
                    key={store}
                    className="transition-colors hover:bg-dark-bg3/50 h-10"
                  >
                    {/* Store Name & Badge */}
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <span
                          style={{ color: "#ffffff" }}
                          className={`flex h-7 min-w-[34px] px-2 shrink-0 items-center justify-center rounded-lg text-[10px] font-black tracking-wide !text-white shadow-2xs ${STORE_BADGES[store]}`}
                        >
                          {STORE_BADGE_LABELS[store]}
                        </span>
                        <div>
                          <div className="font-bold text-slate-900 dark:text-dark-text">
                            {LABELS[store]}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-dark-text3">
                            {STORE_SUBTITLES[store]}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Status Badge */}
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${badgeCfg.bg} ${badgeCfg.border} ${badgeCfg.textColor}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${badgeCfg.dot}`} />
                        {badgeCfg.text}
                      </span>
                    </td>

                    {/* Price */}
                    <td className="px-2 py-2 text-right font-mono font-bold text-slate-800 dark:text-dark-text whitespace-nowrap">
                      {priceDisplay !== "-" ? (
                        <span className="text-slate-900 dark:text-white">{priceDisplay}</span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>

                    {/* Inventory */}
                    <td className="px-2 py-2 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                      {stock !== null ? (
                        <span
                          className={`font-bold ${
                            stock > 0
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-rose-500 dark:text-rose-400"
                          }`}
                        >
                          {stock.toLocaleString()}
                        </span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>

                    {/* Colors */}
                    <td
                      className="px-2 py-2 max-w-[180px] truncate text-slate-700 dark:text-dark-text2"
                      title={colorText}
                    >
                      {colorText}
                    </td>

                    {/* Variants Count */}
                    <td className="px-2 py-2 text-center whitespace-nowrap">
                      {variantsCount !== null ? (
                        <span className="inline-flex items-center justify-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-dark-bg3 dark:text-dark-text">
                          {variantsCount}
                        </span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>

                    {/* Admin Link Action */}
                    <td className="px-2 py-2 text-right whitespace-nowrap">
                      {adminLink ? (
                        <a
                          href={adminLink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-xs font-semibold text-indigo-700 shadow-2xs transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-300 dark:hover:bg-indigo-900/40"
                        >
                          <ExternalLink size={12} />
                          <span>{linkText}</span>
                        </a>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-dark-text3">
                          <Store size={12} />
                          <span>No link</span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></ColorableTable>
        </div>
      </>}</PageLoadingBoundary></div>
    </section>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-r border-slate-200/90 px-3 py-2.5 last:border-r-0 dark:border-dark-border">
      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-dark-text3">
        {label}
      </div>
      <div className="mt-0.5 text-xs font-bold text-slate-900 dark:text-white">
        {value}
      </div>
    </div>
  );
}
