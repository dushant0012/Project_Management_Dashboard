import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { SELECTABLE_CUSTOM_PAGE_TEMPLATES } from "../../lib/customPageTemplates";
import { DashboardCustomizationModal } from "../dashboard-customization/DashboardCustomizationModal";
import { mergeDashboardCustomization, type DashboardCustomization, type DashboardCustomizationDefinition, type DashboardPageTools } from "../../features/dashboardCustomization";
import { inventoryColumns, orderedColumns, type InventoryTableConfig, type InventoryView } from "./InventoryTable";
import type { useInventoryViewConfig } from "./InventoryViewControls";

export const inventoryTabLabels: Record<InventoryView, string> = { availability: "Availability", issues: "Needs attention", orders: "OOS orders", receiving: "Receiving", vendors: "Vendor Updates", report: "Work report" };
export const inventoryDefaultTools: DashboardPageTools = { search: true, filter: true, table: true, columns: true, sorting: true, pagination: true, show_sync: true, show_export: true };
const baseFor = (key: string, configs: Record<string, InventoryTableConfig>): InventoryView => configs[key]?.base || key as InventoryView;
export function InventoryCustomization({ pageId, title, currentView, state, onClose, onPageSettingsChange, onChangeDataSource, onDeletePage }: {
  pageId: string; title: string; currentView: InventoryView; state: ReturnType<typeof useInventoryViewConfig>; onClose: () => void;
  onPageSettingsChange?: (title: string, template: string) => Promise<void>; onChangeDataSource?: () => void; onDeletePage?: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [users, setUsers] = useState<Array<{id: number; name: string; email: string}>>();
  const [usersError, setUsersError] = useState("");
  useEffect(() => { let alive = true; api.customPages.listReachOutUsers().then(r => { if (alive) setUsers(r.users); }).catch(e => { if(alive) setUsersError(e.message); }); return () => { alive=false; }; }, []);
  const reachOutIds=useMemo<number[]>(()=>state.workspace.reach_out_user_ids || [],[state.workspace.reach_out_user_ids]);
  const tabs = useMemo<Array<{key:string;label:string}>>(() => [...Object.entries(inventoryTabLabels).map(([key,label]) => ({key,label})), ...(state.workspace.inventory_extra_tabs || [])], [state.workspace.inventory_extra_tabs]);
  const columns = useMemo<Record<string,string[]>>(() => Object.fromEntries(tabs.map(tab => [tab.key, orderedColumns(baseFor(tab.key,state.configs),state.configs[tab.key] || {}).map(c => c.label)])), [tabs,state.configs]);
  const definition = useMemo<DashboardCustomizationDefinition>(() => ({ dashboardId: `inventory:${pageId}`, defaultConfig: {
    version:1, general:{display_name:title,description:"Inventory workspace",default_tab:"availability",refresh_seconds:60},
    tools:inventoryDefaultTools, tools_by_tab:{},tabs:[],metrics:[],sections:[],tables:{},
    default_filters:{period:"",channel:"",exception:"",search:""}, filter_columns:[], filter_columns_by_tab:{}, visible_columns_by_tab:{},pinned_columns_by_tab:{},
    tab_labels:{},hidden_tabs:[],display:{variance_warning:10,variance_danger:25,empty_value:"—"},saved_views:[],
    row_modal:{tabs_by_sheet:{},enabled_by_sheet:{},column_color_rules_by_sheet:{}}
  },savedViewFields:[] }), [pageId,title]);
  const config = useMemo(() => {
    const next=mergeDashboardCustomization(definition,state.workspace.inventory_dashboard);
    next.general.display_name=title;
    for(const tab of tabs) {
      const saved=state.configs[tab.key] || {}, choices=orderedColumns(baseFor(tab.key,state.configs),saved);
      next.tools_by_tab[tab.key]={...inventoryDefaultTools,...saved.tools};
      next.visible_columns_by_tab![tab.key]=choices.filter(c=>!saved.hidden?.includes(c.id)).map(c=>c.label);
      next.pinned_columns_by_tab![tab.key]=choices.filter(c=>saved.pinned?.includes(c.id)).map(c=>c.label);
      next.filter_columns_by_tab![tab.key]=choices.filter(c=>saved.filterColumns?.includes(c.id)).map(c=>c.label);
      next.row_modal.enabled_by_sheet[tab.key]=saved.openDetails!==false;
    }
    return next;
  },[definition,state.workspace.inventory_dashboard,state.configs,tabs,title]);
  const persist = async (next: DashboardCustomization, ids?: number[], template = "inventory") => {
    if(!next.general.display_name.trim()) throw new Error("Enter a page title");
    setSaving(true);
    try {
      await state.update(current => {
        const configs={...current.inventory_tables};
        for(const tab of tabs) {
          const saved=configs[tab.key] || {}, choices=orderedColumns(baseFor(tab.key,configs),saved);
          const toIds=(labels: string[])=>labels.flatMap(label=>choices.find(c=>c.label===label)?.id || []);
          const visible=toIds(next.visible_columns_by_tab?.[tab.key] || []);
          configs[tab.key]={...saved,hidden:choices.filter(c=>!visible.includes(c.id)).map(c=>c.id), order:visible,
            pinned:toIds(next.pinned_columns_by_tab?.[tab.key] || []),filterColumns:toIds(next.filter_columns_by_tab?.[tab.key] || []),
            tools:next.tools_by_tab[tab.key],openDetails:next.row_modal.enabled_by_sheet[tab.key]!==false};
        }
        return {...current, inventory_tables:configs,inventory_dashboard:next,dashboard:{...current.dashboard,general:{...current.dashboard?.general,display_name:next.general.display_name.trim()}},...(ids ? {reach_out_user_ids:ids} : {})};
      });
      await onPageSettingsChange?.(next.general.display_name.trim(),template);
    } finally { setSaving(false); }
  };
  return <>
    {usersError && <div role="alert" className="fixed bottom-4 right-4 z-[10040] rounded-lg bg-red-50 p-3 text-xs text-red-700">Reach Out users could not load: {usersError}</div>}
    <DashboardCustomizationModal open config={config} definition={definition} saving={saving} availableTabs={tabs}
      availableColumns={Array.from(new Set(Object.values(columns).flat()))} availableColumnsByTab={columns}
      reachOutUsers={users} reachOutUserIds={reachOutIds}
      templateId="inventory" templateOptions={onPageSettingsChange ? SELECTABLE_CUSTOM_PAGE_TEMPLATES.map(t=>({id:t.id,label:t.label,description:t.capabilities.description})) : undefined}
      dataSourceLabel="Inventory" onChangeDataSource={onChangeDataSource ? () => {onClose();onChangeDataSource();} : undefined}
      toolLabels={{ show_sync:"Refresh data", show_export:"Export current page" }}
      onClose={onClose} onSave={persist} onDeletePage={onDeletePage ? () => {onClose();onDeletePage();} : undefined}
      onReset={async () => {
        setSaving(true);
        try { await state.update(current=>({...current,inventory_dashboard:definition.defaultConfig, inventory_tables:Object.fromEntries(Object.entries(current.inventory_tables || {}).map(([key,value])=>[key,{custom:(value as InventoryTableConfig).custom,base:(value as InventoryTableConfig).base}]))})); }
        finally {setSaving(false);}
      }}
      allowColumnReuseAcrossTabs protectedPageTabKeys={Object.keys(inventoryColumns)}
      onAddPageTab={async (label, selected) => {
        const candidates=[currentView,...Object.keys(inventoryColumns).filter(k=>k!==currentView)] as InventoryView[];
        const base=candidates.find(key=>selected.every(c=>columns[key].includes(c)));
        if(!base) throw new Error("Choose columns belonging to one Inventory table for the new tab.");
        const key=`inventory-view-${crypto.randomUUID()}`;
        await state.update(current=>({...current,inventory_extra_tabs:[...(current.inventory_extra_tabs || []),{key,label}],inventory_tables:{...current.inventory_tables,[key]:{...current.inventory_tables?.[base],base,hidden:orderedColumns(base,current.inventory_tables?.[base] || {}).filter(c=>!selected.includes(c.label)).map(c=>c.id)}}}));
        return key;
      }}
      onDeletePageTab={async key => { if(key in inventoryColumns) throw new Error("Built-in Inventory tabs can be hidden, not deleted."); await state.update(current=>({...current,inventory_extra_tabs:(current.inventory_extra_tabs || []).filter((tab:{key:string})=>tab.key!==key)})); }}
    />
  </>;
}
