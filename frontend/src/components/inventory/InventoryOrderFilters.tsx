import { InventorySelect } from "./InventorySelect";
import { inputClass } from "./presentation";

export function InventoryOrderFilters({ status, store, stores, onStatus, onStore }: {
  status: string; store: string; stores: string[];
  onStatus: (value: string) => void; onStore: (value: string) => void;
}) {
  const options = [...new Set([...stores, store].filter(Boolean))];
  return <div className="inventory-order-filters">
    <InventorySelect aria-label="Order stock status" className={inputClass} value={status} onChange={event => onStatus(event.target.value)}>
      <option value="all">All open OOS cases</option>
      <option value="blocked">Confirmed stock-blocked</option>
      <option value="review">Needs verification</option>
      <option value="cancelled">Cancelled for stock</option>
    </InventorySelect>
    <InventorySelect aria-label="Order store" className={`${inputClass} min-w-[160px]`} value={store} onChange={event => onStore(event.target.value)}>
      <option value="">All stores</option>
      {options.map(value => <option key={value} value={value}>{value}</option>)}
    </InventorySelect>
  </div>;
}
