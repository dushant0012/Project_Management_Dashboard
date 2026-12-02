import type { InventoryItem } from "../../lib/inventoryWorkspaceApi";

export function inventoryStatusUpdate(item: Pick<InventoryItem, "route" | "vendor_report" | "stock_updated_at" | "updated_at">) {
  const candidates = [
    { value: item.route === "vendor" ? item.vendor_report?.confirmed_at : item.stock_updated_at,
      label: item.route === "vendor" ? "Last vendor confirmation" : "Last warehouse stock update" },
    { value: item.updated_at, label: "Last catalog update" },
  ];
  return candidates.find(({ value }) => value && Number.isFinite(Date.parse(value))) ?? { value: null, label: "Last update" };
}
