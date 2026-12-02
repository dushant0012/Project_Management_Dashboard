import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useMemo } from "react";
import { ChevronDown, ChevronUp, Package, RefreshCw } from "lucide-react";
import type { Variant } from "../../types";

export type ProductVariantSort = null | "asc" | "desc";

interface ProductVariantsTableProps {
  storeLabel: string;
  variants: Variant[];
  soldLabel: string;
  skuSold?: Record<string, number>;
  isFaire?: boolean;
  loading?: boolean;
  sizeSort: ProductVariantSort;
  qtySort: ProductVariantSort;
  soldSort: ProductVariantSort;
  onSizeSortToggle: () => void;
  onQtySortToggle: () => void;
  onSoldSortToggle: () => void;
  emptyText?: string;
  loadingText?: string;
}

function formatNumber(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString() : "-";
}

function formatVariantPrice(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  if (raw.startsWith("$")) return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : raw;
}

function variantSize(variant: Variant): string {
  const directSize = [
    (variant as any).size,
    (variant as any).option2,
    (variant as any).option_2,
    (variant as any).variant_size,
  ]
    .map((value) => String(value ?? "").trim())
    .find(Boolean);
  if (directSize) return directSize;

  const sku = String(variant.sku || (variant as any).raw_sku || "").trim();
  const parts = sku.split("-").map((part) => part.trim()).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 1] : "-";
}
function sizeSortValue(value: string): { rank: number; label: string } {
  const label = value.trim();
  const normalized = label.toUpperCase().replace(/\s+/g, "");
  const sizeOrder: Record<string, number> = {
    XXS: 10,
    XS: 20,
    S: 30,
    M: 40,
    L: 50,
    XL: 60,
  };
  const plusSize = normalized.match(/^(\d+)XL$/);
  if (plusSize) return { rank: 60 + Number(plusSize[1]) * 10, label: normalized };
  if (sizeOrder[normalized] !== undefined) return { rank: sizeOrder[normalized], label: normalized };
  const numericSize = Number(normalized);
  if (Number.isFinite(numericSize)) return { rank: numericSize, label: normalized };
  return { rank: Number.MAX_SAFE_INTEGER, label: normalized };
}
function stockLabel(quantity: unknown): "In Stock" | "Low" | "OOS" {
  const value = Number(quantity || 0);
  if (value > 5) return "In Stock";
  if (value > 0) return "Low";
  return "OOS";
}

function stockClasses(label: "In Stock" | "Low" | "OOS"): string {
  if (label === "In Stock") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-200";
  }
  if (label === "Low") {
    return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200";
  }
  return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-200";
}

function getSold(variant: Variant, skuSold: Record<string, number>, isFaire: boolean): number {
  const rawSku = String((variant as any).raw_sku || "").trim();
  const displaySku = String(variant.sku || "").trim();
  const keys = [displaySku, rawSku, displaySku.toUpperCase(), rawSku.toUpperCase()].filter(Boolean);
  for (const key of keys) {
    const value = skuSold[key];
    if (value !== undefined && value !== null) return Number(value || 0);
  }
  // Case-insensitive lookup fallback
  const displayUpper = displaySku.toUpperCase();
  const rawUpper = rawSku.toUpperCase();
  for (const [k, v] of Object.entries(skuSold)) {
    const ku = k.trim().toUpperCase();
    if ((displayUpper && ku === displayUpper) || (rawUpper && ku === rawUpper)) {
      return Number(v || 0);
    }
  }
  if (isFaire) return Number((variant as any).sold_30d || 0);
  return 0;
}

export default function ProductVariantsTable({
  storeLabel,
  variants,
  soldLabel,
  skuSold = {},
  isFaire = false,
  loading = false,
  sizeSort,
  qtySort,
  soldSort,
  onSizeSortToggle,
  onQtySortToggle,
  onSoldSortToggle,
  emptyText,
  loadingText,
}: ProductVariantsTableProps) {
  const sortedVariants = useMemo(() => {
    const rows = [...variants];
    if (sizeSort) {
      rows.sort((a, b) => {
        const aSize = sizeSortValue(variantSize(a));
        const bSize = sizeSortValue(variantSize(b));
        const rankDiff = aSize.rank - bSize.rank;
        const labelDiff = aSize.label.localeCompare(bSize.label, undefined, { numeric: true });
        const result = rankDiff || labelDiff;
        return sizeSort === "desc" ? -result : result;
      });
      return rows;
    }
    if (qtySort) {
      rows.sort((a, b) => {
        const aQty = Number(a.inventory_quantity || 0);
        const bQty = Number(b.inventory_quantity || 0);
        return qtySort === "desc" ? bQty - aQty : aQty - bQty;
      });
      return rows;
    }
    if (soldSort) {
      rows.sort((a, b) => {
        const aSold = getSold(a, skuSold, isFaire);
        const bSold = getSold(b, skuSold, isFaire);
        return soldSort === "desc" ? bSold - aSold : aSold - bSold;
      });
    }
    return rows;
  }, [variants, sizeSort, qtySort, soldSort, skuSold, isFaire]);

  return (
    <div>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-dark-text3">
          <Package size={11} />
          {storeLabel} Variants ({variants.length})
        </div>
        {loading && variants.length > 0 && <span role="status" className="inline-flex items-center gap-1 text-xs text-dark-text3"><RefreshCw size={12} /> Refreshing…</span>}
      </div>

      {<PageLoadingBoundary compact loading={loading && variants.length === 0} skeleton={<BodySkeleton name={loadingText || storeLabel + " variants"} kind="table" labels={["SKU", "Size", "Price", "Qty", "Sold (" + soldLabel + ")", "Status"]} rows={4} />}>{variants.length > 0 ? (
        <div className="max-h-52 overflow-auto rounded-lg border border-slate-200 custom-scrollbar dark:border-dark-border">
          <ColorableTable id="ProductVariantsTable-1"><table className="w-full min-w-[760px] text-xs">
            <thead className="sticky top-0 z-10 bg-dark-bg2">
              <tr className="text-slate-500 dark:text-dark-text3">
                <th className="px-2 py-2.5 text-left font-semibold">SKU</th>
                <th className="px-2 py-2.5 text-left font-semibold">
                  <button
                    type="button"
                    onClick={onSizeSortToggle}
                    className="inline-flex items-center gap-0.5 transition-colors hover:text-slate-800 dark:hover:text-dark-text2"
                    title="Sort size"
                  >
                    Size
                    {sizeSort === "desc" ? <ChevronDown size={10} /> : sizeSort === "asc" ? <ChevronUp size={10} /> : <ChevronDown size={10} className="opacity-30" />}
                  </button>
                </th>
                <th className="px-2 py-2.5 text-right font-semibold">Price</th>
                <th className="px-2 py-2.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={onQtySortToggle}
                    className="inline-flex items-center gap-0.5 transition-colors hover:text-slate-800 dark:hover:text-dark-text2"
                    title="Sort quantity"
                  >
                    Qty
                    {qtySort === "desc" ? <ChevronDown size={10} /> : qtySort === "asc" ? <ChevronUp size={10} /> : <ChevronDown size={10} className="opacity-30" />}
                  </button>
                </th>
                <th className="px-2 py-2.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={onSoldSortToggle}
                    className="inline-flex items-center gap-0.5 transition-colors hover:text-slate-800 dark:hover:text-dark-text2"
                    title="Sort sold"
                  >
                    Sold ({soldLabel})
                    {soldSort === "desc" ? <ChevronDown size={10} /> : soldSort === "asc" ? <ChevronUp size={10} /> : <ChevronDown size={10} className="opacity-30" />}
                  </button>
                </th>
                <th className="px-2 py-2.5 text-center font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {sortedVariants.map((variant, index) => {
                const sku = variant.sku || "";
                const size = variantSize(variant);
                const status = stockLabel(variant.inventory_quantity);
                return (
                  <tr key={variant.variant_id || `${sku}-${index}`} className="border-t border-dark-border/50 text-slate-700 dark:text-dark-text2 h-10">
                    <td className="max-w-[260px] truncate p-1.5 font-mono">{sku || "-"}</td>
                    <td className="p-1.5 text-left font-semibold text-slate-700 dark:text-dark-text2">{size}</td>
                    <td className="p-1.5 text-right font-semibold text-slate-950 dark:text-dark-text">{formatVariantPrice(variant.price)}</td>
                    <td className="p-1.5 text-right font-bold text-slate-950 dark:text-dark-text">{formatNumber(variant.inventory_quantity)}</td>
                    <td className="p-1.5 text-right font-bold text-emerald-600 dark:text-emerald-400">{formatNumber(getSold(variant, skuSold, isFaire))}</td>
                    <td className="p-1.5 text-center">
                      <span className={`inline-flex min-w-[58px] justify-center rounded-md border px-2 py-0.5 text-[9px] font-bold ${stockClasses(status)}`}>
                        {status}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></ColorableTable>
        </div>
      ) : (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-6 text-center text-xs text-slate-500 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text3">
          {<>{loading ? null : (emptyText || `No ${storeLabel} variants found.`)}</>}
        </div>
      )}</PageLoadingBoundary>}
    </div>
  );
}
