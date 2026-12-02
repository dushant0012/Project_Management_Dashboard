import { InventorySelect } from "./InventorySelect";
import { WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import { useEffect, useId, useState } from "react";
import { inventoryApi, type InventorySettings } from "../../lib/inventoryWorkspaceApi";
import { Modal } from "../panel/Modal";
import { buttonClass, inputClass } from "./presentation";

export function InventorySetup({ pageId, onClose, onSaved }: { pageId: string; onClose: () => void; onSaved: () => void }) {
  const formId = useId();
  const [data, setData] = useState<InventorySettings>(); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { let alive = true; inventoryApi.settings(pageId).then(value => { if (alive) setData(value); }).catch(err => { if (alive) setError(err.message); }); return () => { alive = false; }; }, [pageId]);
  return <Modal title="Inventory setup" subtitle="Rules apply to all Inventory workspaces." onClose={onClose} formDialog busy={busy} width={1000} maxHeight="calc(100dvh - 32px)"
    footer={<div className="flex w-full flex-wrap items-center justify-end gap-3">
      {error && <p role="alert" className="w-full text-sm text-red-500">{error}</p>}
      <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" form={formId} disabled={busy || !data} className="btn-primary text-xs">{busy ? "Saving?" : "Save inventory setup"}</button>
    </div>}>
    {!data ? (!error && <WorkspaceRecordSkeleton name="inventory setup" layout="split" />) : <form id={formId} className="min-w-0 space-y-6 p-4 sm:p-6" onSubmit={async e => { e.preventDefault(); setBusy(true); setError(""); try { setData(await inventoryApi.saveSettings(pageId, data)); onSaved(); onClose(); } catch (err) { setError(err instanceof Error ? err.message : "Could not save setup"); } finally { setBusy(false); } }}>
      <label className="block text-xs font-semibold">Primary store<input className={`${inputClass} mt-1 block w-full`} placeholder="Store code, e.g. TDO" value={data.rules.primary_store || ""} onChange={e => setData({ ...data, rules: { ...data.rules, primary_store: e.target.value.toUpperCase() } })} /><span className="mt-1 block font-normal text-dark-text3">Default store filter when opening Inventory. Warehouse locations are confirmed separately below.</span></label>
      <label className="block text-xs font-semibold">Warehouse-first brands <span className="font-normal text-dark-text3">(one per line)</span><textarea className={`${inputClass} mt-2 block h-44 w-full resize-y`} value={data.rules.warehouse_brands.join("\n")} onChange={e => setData({ ...data, rules: { ...data.rules, warehouse_brands: e.target.value.split("\n") } })} /></label>
      <div className="grid gap-4 sm:grid-cols-2"><label className="text-xs">Vendor exception prefix<input required className={`${inputClass} mt-1 block w-full`} value={data.rules.vendor_prefix} onChange={e => setData({ ...data, rules: { ...data.rules, vendor_prefix: e.target.value } })} /></label><label className="text-xs">Stock confirmation freshness (hours)<input required type="number" min={1} max={8760} className={`${inputClass} mt-1 block w-full`} value={data.rules.freshness_hours} onChange={e => setData({ ...data, rules: { ...data.rules, freshness_hours: Number(e.target.value) } })} /></label></div>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Stock locations</h3>
        <p className="text-xs text-dark-text3">Only confirmed warehouse locations contribute to warehouse availability.</p>
        {data.rules.locations.map((loc, index) => <div key={index} className="grid grid-cols-1 items-end gap-3 rounded-lg border border-dark-border p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1.5fr_1fr_auto]">
          <label className="min-w-0 text-xs">Store code<input required className={`${inputClass} mt-1 w-full`} value={loc.store} onChange={e => setData({ ...data, rules: { ...data.rules, locations: data.rules.locations.map((l,i) => i === index ? { ...l, store: e.target.value } : l) } })} /></label>
          <label className="min-w-0 text-xs">Location ID<input required className={`${inputClass} mt-1 w-full`} value={loc.location_id} onChange={e => setData({ ...data, rules: { ...data.rules, locations: data.rules.locations.map((l,i) => i === index ? { ...l, location_id: e.target.value } : l) } })} /></label>
          <label className="min-w-0 text-xs">Location type<InventorySelect aria-label="Location type" className={`${inputClass} mt-1 w-full`} value={loc.kind} onChange={e => setData({ ...data, rules: { ...data.rules, locations: data.rules.locations.map((l,i) => i === index ? { ...l, kind: e.target.value as typeof loc.kind } : l) } })}><option value="unconfirmed">Unconfirmed</option><option value="warehouse">Warehouse</option><option value="vendor">Vendor</option></InventorySelect></label>
          <button type="button" className={buttonClass} onClick={() => setData({ ...data, rules: { ...data.rules, locations: data.rules.locations.filter((_,i) => i !== index) } })}>Remove</button>
        </div>)}
        <button type="button" className={buttonClass} onClick={() => setData({ ...data, rules: { ...data.rules, locations: [...data.rules.locations, { store: "", location_id: "", kind: "unconfirmed" }] } })}>Add location</button>
      </section>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Size and color mapping</h3>
        <p className="text-xs text-dark-text3">Product overrides take precedence over store defaults. Leave absent options unmapped; unconfigured stores keep size/color unconfirmed.</p>
        {data.rules.option_positions.map((opt,index) => <div key={index} className="grid grid-cols-1 items-end gap-3 rounded-lg border border-dark-border p-3 sm:grid-cols-2 lg:grid-cols-[.8fr_1.6fr_1fr_1fr_auto]">
          <label className="min-w-0 text-xs">Store code<input required aria-label="Option mapping store" className={`${inputClass} mt-1 w-full`} value={opt.store} onChange={e => setData({ ...data, rules: { ...data.rules, option_positions: data.rules.option_positions.map((v,i) => i === index ? { ...v, store: e.target.value } : v) } })} /></label>
          <label className="min-w-0 text-xs">Product ID <span className="text-dark-text3">(optional)</span><input aria-label="Option mapping product ID" placeholder="All products" className={`${inputClass} mt-1 w-full`} value={opt.product_id || ""} onChange={e => setData({ ...data, rules: { ...data.rules, option_positions: data.rules.option_positions.map((v,i) => i === index ? { ...v, product_id: e.target.value } : v) } })} /></label>
          {(["size", "color"] as const).map(field => <label key={field} className="min-w-0 text-xs capitalize">{field}<InventorySelect aria-label={`${field} option`} className={`${inputClass} mt-1 w-full`} value={opt[field] ?? ""} onChange={e => setData({ ...data, rules: { ...data.rules, option_positions: data.rules.option_positions.map((v,i) => i === index ? { ...v, [field]: e.target.value ? Number(e.target.value) : null } : v) } })}><option value="">Not mapped</option>{[1,2,3].map(n => <option key={n} value={n}>Option {n}</option>)}</InventorySelect></label>)}
          <button type="button" className={buttonClass} onClick={() => setData({ ...data, rules: { ...data.rules, option_positions: data.rules.option_positions.filter((_,i) => i !== index) } })}>Remove</button>
        </div>)}
        <button type="button" className={buttonClass} onClick={() => setData({ ...data, rules: { ...data.rules, option_positions: [...data.rules.option_positions, { store: "", color: 1, size: 2 }] } })}>Add store mapping</button>
      </section>
    </form>}
  </Modal>;
}
