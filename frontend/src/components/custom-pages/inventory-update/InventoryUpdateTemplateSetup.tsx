import { RefreshCw } from "lucide-react";

export function InventoryUpdateTemplateSetup({ nativeSource }: { nativeSource: boolean }) {
  return <section className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-4">
    <div className="flex items-start gap-3">
      <RefreshCw size={18} className="mt-0.5 shrink-0 text-indigo-500" />
      <div>
        <h3 className="text-xs font-bold text-dark-text">{nativeSource ? "Viktor inventory log" : "Inventory Update layout"}</h3>
        {nativeSource ? <>
          <p className="mt-1 text-xs leading-5 text-dark-text3">Uses the same recorded history and Shopify product details as the Inventory Update source. Pair with the Inventory Update template to include its Assigned checks and Sources tabs.</p>
          <p className="mt-2 text-xs leading-5 text-dark-text3">No Sheet URL is needed. Column settings are separate for this page. Existing Products and task permissions apply to history and follow-up checks.</p>
        </> : <p className="mt-1 text-xs leading-5 text-dark-text3">Displays the data source selected above with inventory-style columns and record details. Style or SKU and recorded dates are recognized when available. Configure your source below; selecting this template keeps your source unchanged.</p>}
      </div>
    </div>
  </section>;
}
