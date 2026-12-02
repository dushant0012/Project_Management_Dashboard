import type { Product } from "../../types";
import type { MetricWindow } from "./types";

export const INVENTORY_LOOKBACK_DAYS: Record<MetricWindow, number> = { "30d": 30, "60d": 60, "90d": 90, "12m": 365 };

/** Days of supply at the selected lookback period's retail sales rate. */
export function getDaysOfInventory(product: Product, window: MetricWindow = "30d"): number | null {
  const stock = product.total_inventory;
  const sold = window === "30d" ? product.merch_sold_30 ?? product.merch_sold
    : window === "60d" ? product.merch_sold_60
    : window === "90d" ? product.merch_sold_90
    : product.merch_sold_12m;
  if (stock == null || sold == null || !Number.isFinite(stock) || !Number.isFinite(sold) || sold <= 0) return null;
  return Math.max(0, stock) * INVENTORY_LOOKBACK_DAYS[window] / sold;
}
