import { PanelTitle } from "../components/products/PanelTitle";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrdersToolbar as InventoryToolbar, OrdersPageTitle as InventoryPageTitle, OrdersPageMeta } from "../components/orders/OrdersToolbar";
import { useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { RefreshCw, ShoppingBag } from "lucide-react";
import InventoryHistoryTab from "../components/inventory-history/InventoryHistoryTab";
import InventoryHistorySources from "../components/inventory-history/InventoryHistorySources";
import { Tabs } from "../components/inventory-history/presentation";

// Guide p.2: one tray with Inventory history, Assigned checks and Sources.
const pageTabs = [
  { key: "history", label: "Inventory history" },
  { key: "checks", label: "Assigned checks" },
  { key: "sources", label: "Sources" },
] as const;
type PageTab = typeof pageTabs[number]["key"];

export default function InventoryUpdatePage() {
  const [params, setParams] = useSearchParams();
  // W List layout: date range + Columns go in the title row; search + Clear sit right of the tabs.
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const requested = params.get("tab");
  // Style links always open history; old "connections" bookmarks open Sources.
  const tab: PageTab = params.get("style")?.trim() ? "history"
    : requested === "sources" || requested === "connections" ? "sources" : requested === "checks" ? "checks" : "history";
  const inPanel = useWorkspaceSubtabs(pageTabs, tab, () => undefined);

  if (requested === "wholesale_oos") return <Navigate to="/inventory/wholesale-oos" replace />;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col gap-3 overflow-hidden p-4 sm:px-5">
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 empty:hidden"><OrdersPageMeta><span className="tdo-subpill"><RefreshCw size={10} />Viktor inventory log</span><span className="tdo-subpill"><ShoppingBag size={10} />Shopify</span></OrdersPageMeta><InventoryPageTitle><div><div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Viktor inventory log · Shopify</div><PanelTitle className="flex items-center gap-2 text-xl font-bold text-dark-text"><RefreshCw size={18} className="shrink-0 text-indigo-500" aria-hidden="true" />Inventory Update</PanelTitle></div></InventoryPageTitle><InventoryToolbar><div ref={setHeaderSlot} className="flex flex-wrap items-center justify-end gap-2 empty:hidden" /></InventoryToolbar></header>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        {!inPanel && <Tabs
          id="inventory-update"
          label="Inventory Update sections"
          items={pageTabs}
          value={tab}
          onChange={value => setParams(previous => {
            const next = new URLSearchParams(previous);
            next.set("tab", value);
            if (value === "sources") { next.delete("style"); next.delete("group"); }
            return next;
          }, { replace: true })}
        />}
        <div ref={setToolbarSlot} className="flex min-w-0 flex-1 flex-wrap items-center justify-start gap-2 empty:hidden" />
      </div>
      <div
        role="tabpanel"
        id={`inventory-update-panel-${tab}`}
        aria-labelledby={`inventory-update-tab-${tab}`}
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${tab === "sources" ? "custom-scrollbar overflow-y-auto" : "overflow-hidden"}`}
      >
        {tab === "sources" ? <InventoryHistorySources /> : <InventoryHistoryTab view={tab} headerSlot={headerSlot} toolbarSlot={toolbarSlot} />}
      </div>
    </div>
  );
}
