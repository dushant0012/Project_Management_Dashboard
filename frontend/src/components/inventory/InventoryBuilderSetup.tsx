import { InventorySelect } from "./InventorySelect";
import { useState } from "react";
import { inventoryColumns, orderedColumns, type InventoryTableConfig, type InventoryView } from "./InventoryTable";
import { inventoryDefaultTools, inventoryTabLabels } from "./InventoryCustomization";
import { buttonClass, inputClass } from "./presentation";

export type InventoryBuilderConfig = {
  inventory_tables?: Record<string, InventoryTableConfig>;
  inventory_dashboard?: { hidden_tabs?: string[]; tab_labels?: Record<string,string>; [key:string]: unknown };
  inventory_extra_tabs?: {key:string;label:string}[];
};

export function InventoryBuilderSetup({value,onChange}:{value:InventoryBuilderConfig;onChange:(value:InventoryBuilderConfig)=>void}) {
  const [query,setQuery]=useState("");
  const [base,setBase]=useState<InventoryView>("availability");
  const [name,setName]=useState("");
  const tabs=[...Object.entries(inventoryTabLabels).map(([key,label])=>({key,label})),...(value.inventory_extra_tabs || [])];
  const hidden=value.inventory_dashboard?.hidden_tabs || [];
  const changeTable=(key:string,patch:Partial<InventoryTableConfig>)=>onChange({...value,inventory_tables:{...value.inventory_tables,[key]:{...value.inventory_tables?.[key],...patch}}});
  return <section aria-label="Inventory page setup" className="space-y-4">
    <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-4"><h3 className="text-xs font-bold">Inventory workspace quick setup</h3><p className="mt-2 text-xs text-dark-text3">Use the existing Inventory sources. Configure warehouse locations, size/color options and shared stock mappings in Inventory setup after opening the page.</p>
      <div className="mt-4 grid gap-3 md:grid-cols-3">{[["Stock availability","Shopify stock observations for configured stores and warehouse locations."],["Orders and receiving","Existing OOS cases, Returns records and warehouse transfers. Purchase orders are not connected."],["Vendor updates","Existing vendor records, import evidence and agreed update frequency."]].map(([label,description])=><div key={label} className="rounded-lg border border-dark-border bg-dark-bg2 p-3"><strong className="text-xs">{label}</strong><p className="mt-2 text-[11px] text-dark-text3">{description}</p></div>)}</div>
      <p className="mt-3 text-[11px] text-dark-text3">Source sync follows the existing backend schedules. The page checks saved data silently while open. Manage additional page-import schedules in Connection.</p>
    </div>
    <div className="rounded-xl border border-dark-border p-4"><h3 className="text-xs font-bold">Arrange Inventory data</h3><p className="mt-1 text-[11px] text-dark-text3">Choose visible tabs and columns. Native views keep their own data and actions; custom tabs reuse one Inventory view. Hidden columns remain available in Customize view.</p>
      <input aria-label="Find Inventory column" className={`${inputClass} my-3 w-full`} placeholder="Find a source column" value={query} onChange={e=>setQuery(e.target.value)} />
      <div className="space-y-4">{tabs.map(tab=>{
        const config=value.inventory_tables?.[tab.key] || {};
        const source=config.base || tab.key as InventoryView;
        const columns=orderedColumns(source,config);
        const visible=columns.filter(c=>!config.hidden?.includes(c.id));
        return <section key={tab.key} aria-label={`Configure ${tab.label}`} className="rounded-lg border border-dark-border p-3">
          <div className="mb-3 flex flex-wrap items-center gap-2"><label className="flex items-center gap-2 text-xs"><input type="checkbox" aria-label={`Show ${tab.label}`} checked={!hidden.includes(tab.key)} disabled={!hidden.includes(tab.key) && tabs.filter(t=>!hidden.includes(t.key)).length===1} onChange={e=>onChange({...value,inventory_dashboard:{...value.inventory_dashboard,hidden_tabs:e.target.checked?hidden.filter(k=>k!==tab.key):[...hidden,tab.key]}})} />Show tab</label>
            <input aria-label={`Name for ${tab.label}`} className={`${inputClass} flex-1`} value={value.inventory_dashboard?.tab_labels?.[tab.key] ?? tab.label} onChange={e=>onChange({...value,inventory_dashboard:{...value.inventory_dashboard,tab_labels:{...value.inventory_dashboard?.tab_labels,[tab.key]:e.target.value}}})} />
            <span className="text-[10px] text-dark-text3">{visible.length} of {columns.length} columns</span>
            <button type="button" className={buttonClass} onClick={()=>changeTable(tab.key,{hidden:[]})}>Select all</button>
            <button type="button" className={buttonClass} onClick={()=>changeTable(tab.key,{hidden:columns.slice(3).map(c=>c.id)})}>Essential only</button>
            {config.base && <button type="button" className={buttonClass} onClick={()=>onChange({...value,inventory_extra_tabs:value.inventory_extra_tabs?.filter(t=>t.key!==tab.key)})}>Remove tab</button>}
          </div>
          <div className="flex flex-wrap gap-2">{columns.filter(c=>c.label.toLowerCase().includes(query.toLowerCase())).map(c=><label key={c.id} className="flex items-center gap-2 rounded-md border border-indigo-300/40 bg-indigo-500/5 px-2 py-1.5 text-[11px]"><input type="checkbox" aria-label={`${tab.label}: ${c.label}`} checked={!config.hidden?.includes(c.id)} disabled={visible.length===1 && visible[0].id===c.id} onChange={e=>changeTable(tab.key,{hidden:e.target.checked?(config.hidden || []).filter(id=>id!==c.id):[...(config.hidden || []),c.id]})} />{c.label}</label>)}</div>
        </section>;
      })}</div>
      <div className="mt-4 flex flex-wrap gap-2"><input aria-label="New Inventory tab name" placeholder="New tab name" className={inputClass} value={name} onChange={e=>setName(e.target.value)} /><InventorySelect aria-label="New Inventory tab data" className={inputClass} value={base} onChange={e=>setBase(e.target.value as InventoryView)}>{Object.keys(inventoryColumns).map(key=><option key={key} value={key}>{inventoryTabLabels[key as InventoryView]}</option>)}</InventorySelect><button type="button" disabled={!name.trim()} className={buttonClass} onClick={()=>{const key=`inventory-view-${crypto.randomUUID()}`;onChange({...value,inventory_extra_tabs:[...(value.inventory_extra_tabs || []),{key,label:name.trim()}],inventory_tables:{...value.inventory_tables,[key]:{...value.inventory_tables?.[base],base,tools:{...inventoryDefaultTools,...value.inventory_tables?.[base]?.tools}}}});setName("");}}>New tab</button></div>
    </div>
  </section>;
}
