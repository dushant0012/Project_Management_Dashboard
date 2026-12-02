import { useEffect, useState } from "react";
import { Box, Database, FileSpreadsheet, PackageCheck, RotateCcw, Truck } from "lucide-react";
import { ConnectionDiagnostics, type ConnectionCard } from "../data-workspace/ConnectionDiagnostics";
import { inventoryApi, type InventoryAvailability, type InventoryReceivingData, type InventoryVendor } from "../../lib/inventoryWorkspaceApi";
import { dateLabel } from "./presentation";

type Snapshot = {
  availability?: InventoryAvailability;
  receiving?: InventoryReceivingData;
  vendors?: { items: InventoryVendor[] };
  orders?: { total: number; confirmed_blocked?: number | null; verified_order_cases?: number };
};

function latestDate(values: Array<string | null | undefined>) {
  return values.filter((value): value is string => Boolean(value)).sort().at(-1);
}

export function InventoryConnectionDetails({ pageId }: { pageId: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot>({});
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setSnapshot({}); setLoading(true);
    void Promise.allSettled([
      inventoryApi.availability(pageId, { q: "", brand: "", store: "", size: "", color: "", route: "", page: 1 }, controller.signal),
      inventoryApi.receiving(pageId, controller.signal),
      inventoryApi.vendors(pageId, controller.signal),
      inventoryApi.orders(pageId, "", 1, controller.signal),
    ]).then(results => {
      if (controller.signal.aborted) return;
      setSnapshot({
        availability: results[0].status === "fulfilled" ? results[0].value : undefined,
        receiving: results[1].status === "fulfilled" ? results[1].value : undefined,
        vendors: results[2].status === "fulfilled" ? results[2].value : undefined,
        orders: results[3].status === "fulfilled" ? results[3].value : undefined,
      });
      setLoading(false);
    });
    return () => controller.abort();
  }, [pageId]);

  const stockStores = snapshot.availability?.stock_sync?.stores || [];
  const transfers = snapshot.receiving?.transfer_health || [];
  const returns = snapshot.receiving?.return_health || [];
  const vendors = snapshot.vendors?.items || [];
  const pendingVendorFiles = vendors.reduce((sum, vendor) => sum + (vendor.pending_files || 0), 0);
  const cards: ConnectionCard[] = [
    { name: "Shopify Inventory", type: "Product catalog and stock levels", icon: <Box size={16} />, description: "Supplies store, product variant, SKU and warehouse quantity data used for stock availability checks.", usedIn: ["Availability", "Inventory details", "Stock checks"], details: [
      { label: "Items in catalog", value: snapshot.availability ? snapshot.availability.total.toLocaleString() : "Status unavailable" },
      { label: "Store syncs", value: snapshot.availability ? `${stockStores.length} reported` : "Status unavailable" },
      { label: "Sync status", value: snapshot.availability ? (stockStores.length ? stockStores.map(store => `${store.store}: ${store.status}`).join(" · ") : "No store sync reported") : "Status unavailable" },
      { label: "Latest stock sync", value: dateLabel(latestDate(stockStores.map(store => store.last_success))) },
    ] },
    { name: "Shopify Transfers", type: "Incoming warehouse stock", icon: <Truck size={16} />, description: "Reads transfers for configured warehouses and matches incoming items to exact inventory variants before receiving.", usedIn: ["Receiving & returns", "Incoming stock"], details: [
      { label: "Warehouse checks", value: snapshot.receiving ? `${transfers.length} reported` : "Status unavailable" },
      { label: "Check status", value: snapshot.receiving ? (transfers.length ? transfers.map(store => `${store.store}: ${store.error ? "Error" : store.last_success ? "Healthy" : "Not checked"}`).join(" · ") : "No transfer check reported") : "Status unavailable" },
      { label: "Last successful check", value: dateLabel(latestDate(transfers.map(store => store.last_success))) },
      { label: "Source errors", value: snapshot.receiving ? transfers.filter(store => store.error).length.toLocaleString() : "Status unavailable" },
    ] },
    { name: "Returns Sync", type: "Manual and redo returns", icon: <RotateCcw size={16} />, description: "Brings return lines into receiving review. Inspection and ready-to-stock quantities are recorded separately.", usedIn: ["Receiving & returns", "Inspection"], details: [
      { label: "Sources visible", value: snapshot.receiving ? (returns.length ? returns.map(source => source.source).join(", ") : "No source status available") : "Status unavailable" },
      { label: "Sync status", value: snapshot.receiving ? (returns.length ? returns.map(source => `${source.source}: ${source.status}`).join(" · ") : "No source status available") : "Status unavailable" },
      { label: "Last successful fetch", value: dateLabel(latestDate(returns.map(source => source.last_successful_fetch))) },
      { label: "Pending receiving lines", value: snapshot.receiving ? snapshot.receiving.total.toLocaleString() : "Status unavailable" },
    ] },
    { name: "Vendor Inventory Updates", type: "Vendor files and verified batches", icon: <FileSpreadsheet size={16} />, description: "Tracks received vendor inventory files and verified updates. A file awaiting review does not count as verified stock.", usedIn: ["Vendor Updates", "Overdue vendors", "Inventory details"], details: [
      { label: "Vendors", value: snapshot.vendors ? vendors.length.toLocaleString() : "Status unavailable" },
      { label: "Verified histories", value: snapshot.vendors ? vendors.filter(vendor => vendor.last_success).length.toLocaleString() : "Status unavailable" },
      { label: "Files awaiting review", value: snapshot.vendors ? pendingVendorFiles.toLocaleString() : "Status unavailable" },
      { label: "Last verified update", value: dateLabel(latestDate(vendors.map(vendor => vendor.last_success))) },
    ] },
    { name: "OOS Order Cases", type: "Connected order records", icon: <PackageCheck size={16} />, description: "Matches open out-of-stock cases to store and SKU, then shows order verification and shipping evidence.", usedIn: ["Needs Attention", "Orders", "Inventory details"], details: [
      { label: "Open cases", value: snapshot.orders ? snapshot.orders.total.toLocaleString() : "Status unavailable" },
      { label: "Verified cases", value: snapshot.orders ? (snapshot.orders.verified_order_cases ?? 0).toLocaleString() : "Status unavailable" },
      { label: "Confirmed stock-blocked", value: snapshot.orders?.confirmed_blocked == null ? "Not verified" : snapshot.orders.confirmed_blocked.toLocaleString() },
    ] },
    { name: "Application Database", type: "Inventory workflow records", icon: <Database size={16} />, description: "Stores mappings, issues, receiving inspections and team decisions separately from source-reported quantities.", usedIn: ["Inventory issues", "Mappings", "Receiving review"], details: [
      { label: "Data scope", value: "This Inventory workspace" },
      { label: "Stock quantity source", value: "Shopify / verified vendor evidence" },
    ] },
  ];

  return <div className="space-y-4"><ConnectionDiagnostics cards={cards} description="These are the sources used by the Inventory workspace. Each card shows what data it supplies and the latest available source evidence." />{loading && <p role="status" className="text-xs text-dark-text3">Loading source status…</p>}</div>;
}
