import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import InventoryHistoryTab from "../../inventory-history/InventoryHistoryTab";
import InventoryHistorySources from "../../inventory-history/InventoryHistorySources";
import { Tabs } from "../../inventory-history/presentation";
import { Filters } from "../Filters";

const tabs = [
  { key: "history", label: "Inventory history" },
  { key: "checks", label: "Assigned checks" },
  { key: "sources", label: "Sources" },
] as const;

/** Custom-page shell; the inventory components retain their native APIs and permissions. */
export function InventoryUpdateTemplateView({ pageId, title, embedded = false }: {
  pageId: string; title: string; embedded?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const requested = params.get("tab");
  const tab = params.get("style")?.trim() ? "history"
    : requested === "sources" || requested === "connections" ? "sources"
    : requested === "checks" ? "checks" : "history";
  const tabId = `inventory-template-${pageId}`;
  const panelKey = `products.inventory_${pageId.replace(/[^a-z0-9_]/g, "_")}`;

  return <div className={`flex h-full min-h-0 w-full min-w-0 flex-col gap-3 overflow-hidden ${embedded ? "p-0" : "p-4 sm:px-5"}`}>
    <Filters
      title={title}
      description="Viktor inventory log · Shopify"
      identityIcon={<span className="grid h-9 w-9 place-items-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-500"><RefreshCw size={18} aria-hidden="true" /></span>}
      primaryActions={<>
        <div ref={setHeaderSlot} className="flex flex-wrap items-center justify-end gap-2 empty:hidden" />
        <div ref={setToolbarSlot} className="flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden" />
      </>}
    />
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Tabs id={tabId} label="Inventory Update sections" items={tabs} value={tab} onChange={value => setParams(previous => {
        const next = new URLSearchParams(previous);
        next.set("tab", value);
        next.delete("style"); next.delete("group");
        return next;
      }, { replace: true })} />
    </div>
    <div role="tabpanel" id={`${tabId}-panel-${tab}`} aria-labelledby={`${tabId}-tab-${tab}`}
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${tab === "sources" ? "custom-scrollbar overflow-y-auto" : "overflow-hidden"}`}>
      {tab === "sources" ? <InventoryHistorySources /> : <InventoryHistoryTab key={pageId} view={tab} panelKey={panelKey} headerSlot={headerSlot} toolbarSlot={toolbarSlot} />}
    </div>
  </div>;
}
