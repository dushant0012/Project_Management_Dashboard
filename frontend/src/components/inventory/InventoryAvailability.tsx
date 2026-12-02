import { InventoryTable } from "./InventoryTable";
import type { InventoryAvailability as Data, InventoryFilters, InventoryItem } from "../../lib/inventoryWorkspaceApi";
import { formatDateShort } from "../../lib/dates";
import { inventoryStatusUpdate } from "./inventoryDates";
import { dateLabel, Empty, Pager, quantity, StateBadge, tableClass } from "./presentation";
import { ArrowUpRight, Package, Store, Warehouse } from "lucide-react";

export function InventoryAvailability({ data, filters, onFilters, onOpen }: { data: Data; filters: InventoryFilters; onFilters: (filters: InventoryFilters) => void; onOpen: (item: InventoryItem) => void }) {
  const stockSortColumns = { "Warehouse available": "available", "On hand": "on_hand", "Committed": "committed" } as const;
  const selectedSortColumn = Object.entries(stockSortColumns).find(([, field]) => field === filters.sort_by)?.[0];
  const serverSort = {
    columns: Object.keys(stockSortColumns),
    value: selectedSortColumn ? { id: selectedSortColumn, desc: filters.sort_order === "desc" } : undefined,
    onChange: (sort: { id: string; desc: boolean } | undefined) => onFilters({ ...filters, page: 1,
      sort_by: sort ? stockSortColumns[sort.id as keyof typeof stockSortColumns] : "", sort_order: sort?.desc ? "desc" : "asc" }),
  };
  return <div className="inventory-availability">
    <div className="inventory-table-shell overflow-auto rounded-xl border border-dark-border bg-dark-bg">
      <InventoryTable view="availability" className={tableClass} serverSort={serverSort}><thead><tr>{["Image", "Style", "SKU", "Brand / Store", "Size / Color", "Check source", "Warehouse available", "On hand", "Committed", "Vendor reported", "Status / Updated"].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>
        {data.items.map(item => {
          const warehouseLevels = (item.levels || []).filter(level => level.source_kind === "warehouse");
          const statusUpdate = inventoryStatusUpdate(item);
          const stockHint = !(item.levels || []).length ? "No location-level stock has been synced for this variant."
            : !warehouseLevels.length ? "No saved stock location is classified as a warehouse."
              : "This quantity was not provided by the warehouse stock source.";
          return <tr key={item.id} data-record-id={item.id}>
          <td><button type="button" className="inventory-item-image" aria-label={`Open inventory details for ${item.style || item.sku || item.variant_id}`} onClick={() => onOpen(item)}>{item.image_url ? <img src={item.image_url} alt="" loading="lazy" /> : <Package size={16} aria-hidden="true" />}</button></td>
          <td><button type="button" className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-300" onClick={() => onOpen(item)}>{item.style || "Needs style mapping"}<ArrowUpRight size={12} aria-hidden="true" /></button></td>
          <td><span className="font-mono text-xs">{item.sku || item.variant_id || "—"}</span></td>
          <td><span className="font-medium">{item.brand || "Unconfirmed"}</span><span className="mt-1 block text-[10px] text-dark-text3">{item.store_name}</span></td>
          <td><span data-inventory-tooltip={item.size ? "Size" : "Size has not been mapped to a product option."}>{item.size || "Not mapped"}</span><span data-inventory-tooltip={item.color ? "Color" : "Color has not been mapped to a product option."} className="mt-1 block text-[10px] text-dark-text3">{item.color || "Not mapped"}</span></td>
          <td><span className="inventory-stock-source">{item.route === "warehouse" ? <Warehouse size={11} aria-hidden="true" /> : <Store size={11} aria-hidden="true" />}{item.route === "warehouse" ? "Warehouse first" : "Vendor verification"}</span></td>
          <td className="inventory-stock-available" data-confirmed={item.available != null} data-inventory-tooltip={item.available == null ? stockHint : "Available at the configured warehouse locations"}>{quantity(item.available)}</td>
          <td className="inventory-stock-number" data-inventory-tooltip={item.on_hand == null ? stockHint : undefined}>{quantity(item.on_hand)}</td><td className="inventory-stock-number" data-inventory-tooltip={item.committed == null ? stockHint : undefined}>{quantity(item.committed)}</td><td className="inventory-stock-number" data-inventory-tooltip={item.vendor_quantity == null ? "No vendor stock report is recorded for this variant." : undefined}>{quantity(item.vendor_quantity)}</td>
          <td><StateBadge warning={item.state.includes("confirmation") || item.state.includes("required")}>{item.state}</StateBadge><time dateTime={statusUpdate.value || undefined} data-inventory-tooltip={`${statusUpdate.label}: ${dateLabel(statusUpdate.value)}`} className="mt-1 block text-[10px] text-dark-text3">{statusUpdate.value ? formatDateShort(statusUpdate.value) : "Not recorded"}</time></td>
        </tr>; })}
      </tbody></InventoryTable>{!data.items.length && <Empty>No inventory variants match these filters.</Empty>}
      <Pager page={data.page} total={data.total} onChange={page => onFilters({ ...filters, page })} />
    </div>
  </div>;
}
