import { useEffect, useId, useRef, useState } from "react";
import { RefreshCw, UserRoundPlus, X } from "lucide-react";
import { request } from "../../lib/api";
import Table from "./AIUsageTable";

type Activity = { id: string; task: string; provider_name: string; person?: string; owner_source: string; created_at?: string; quantity?: string; estimated_usd?: string; bot?: string; schedule?: string; usage_share?: string; runs_per_week?: string; monthly_projected_usd?: string; allocation_is_upper_bound?: boolean; source_reference: string };
type Report = { status: string; message?: string; tasks: Activity[]; routines: Activity[]; has_next?: boolean; stale?: boolean; coverage_note?: string };
const api = <T,>(path: string, options?: RequestInit) => request<T>(`/ai-usages${path}`, { ...options, timeoutMs: 150000 });
const money = (value: string) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value));

function OwnerPicker({ value, names, disabled, onChange }: { value: string; names: string[]; disabled: boolean; onChange: (value: string) => void }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const options = names.filter(name => name.toLowerCase().includes(value.trim().toLowerCase()));
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const choose = (name: string) => { onChange(name); setOpen(false); setActive(-1); };
  return <div ref={root} className="mt-2">
    <input autoFocus role="combobox" aria-label="Person" aria-autocomplete="list" aria-expanded={open && !disabled && options.length > 0} aria-controls={`${id}-options`} aria-activedescendant={open && active >= 0 && active < options.length ? `${id}-${active}` : undefined}
      className="input-field w-full" autoComplete="off" maxLength={120} disabled={disabled} value={value} placeholder="Select or enter the verified owner"
      onFocus={() => { setOpen(true); setActive(-1); }} onBlur={event => { if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false); }}
      onChange={event => { onChange(event.target.value); setOpen(true); setActive(-1); }}
      onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen(true); setActive(index => options.length ? event.key === "ArrowDown" ? Math.min(index + 1, options.length - 1) : Math.max(index - 1, 0) : -1); }
        if (event.key === "Enter" && open && active >= 0 && options[active]) { event.preventDefault(); choose(options[active]); }
        if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
      }} />
    {open && !disabled && options.length > 0 && <ul id={`${id}-options`} role="listbox" aria-label="Suggested owners" className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-lg">{options.map((name, index) => <li id={`${id}-${index}`} key={name} role="option" aria-selected={index === active} onMouseDown={event => event.preventDefault()} onClick={() => choose(name)} onMouseEnter={() => setActive(index)} className={`cursor-pointer rounded-md px-3 py-2 text-xs ${index === active ? "bg-violet-500/10 text-violet-600" : "text-dark-text hover:bg-dark-bg3"}`}>{name}</li>)}</ul>}
  </div>;
}

export function supportsViktorPeriod(period: string) {
  return period === "last_7_days" || period === "last_30_days";
}

export default function AIUsageActivity({ period, provider, query }: { period: string; provider: string; query: string }) {
  const [page,setPage] = useState(1), [revision,setRevision] = useState(0);
  const [report,setReport] = useState<Report|null>(null), [error,setError] = useState("");
  const [loading,setLoading] = useState(true), [busy,setBusy] = useState(false);
  const [editing,setEditing] = useState<Activity|null>(null), [owner,setOwner] = useState("");
  const [names,setNames] = useState<string[]>([]);
  const supported = supportsViktorPeriod(period);
  useEffect(()=>{setPage(1)},[period,provider,query]);
  useEffect(()=>{
    let active=true, timer: ReturnType<typeof setTimeout>;
    setLoading(true);setReport(null);setError("");
    const params=new URLSearchParams({period,page:String(page),provider,q:query});
    const load=async()=>{
      try {
        let data=await api<Report>(`/activity?${params}`);
        if(!active)return;
        if(data.status==="not_loaded"&&supported&&provider!=="grok"){
          await api(`/activity/load?period=${period}&page=${page}`,{method:"POST"});
          if(!active)return;
          data=await api<Report>(`/activity?${params}`);
        }
        if(!active)return;
        setReport(data);setLoading(false);
        if(data.status==="pending")timer=setTimeout(load,3000);
      } catch(e){if(active){setError(e instanceof Error?e.message:"Could not load task activity.");setLoading(false)}}
    };
    void load();
    return()=>{active=false;clearTimeout(timer)};
  },[period,provider,query,page,revision]);
  useEffect(()=>{let active=true;api<{users?:{name:string}[]}>("/people?period=last_30_days").then(data=>{if(active)setNames([...new Set((data.users||[]).map(user=>user.name))])}).catch(()=>{});return()=>{active=false}},[]);
  useEffect(()=>{if(!editing)return;const close=(event:KeyboardEvent)=>{if(event.key==="Escape"&&!busy)setEditing(null)};window.addEventListener("keydown",close);return()=>window.removeEventListener("keydown",close)},[editing,busy]);
  async function refresh(){setBusy(true);setError("");try{await api(`/activity/refresh?period=${period}&page=${page}`,{method:"POST"});setRevision(v=>v+1)}catch(e){setError(e instanceof Error?e.message:"Refresh failed")}finally{setBusy(false)}}
  async function saveOwner(){if(!editing)return;setBusy(true);setError("");try{await api('/activity/owner',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({source_id:editing.id,person:owner.trim()})});setEditing(null);setRevision(v=>v+1)}catch(e){setError(e instanceof Error?e.message:"Could not save owner")}finally{setBusy(false)}}
  function ownerCell(row:Activity){return <button className="ai-link" onClick={()=>{setEditing(row);setOwner(row.person||"")}}><span className="inline-flex items-center gap-1"><UserRoundPlus size={12}/>{row.person||"Assign owner"}</span><small>{row.person?"Assigned in dashboard":"Owner not reported"}</small></button>}
  return <div>
    {error&&<div className="ai-message error mx-4" role="alert">{error}</div>}
    {provider!=="grok"&&<>
      <div className="ai-section-head px-4"><div><h2>Viktor tasks & conversations</h2><p>Credits for the selected period. Dates show when each thread was created.</p></div><button className="btn-secondary inline-flex shrink-0 items-center gap-2 whitespace-nowrap" disabled={!supported||busy||loading||report?.status==="pending"} onClick={refresh}><RefreshCw size={12}/>Refresh tasks</button></div>
      {loading||report?.status==="pending"?<div className="ai-empty" role="status">Loading Viktor task report...</div>:!supported?<div className="ai-message mx-4">Choose 7d or 30d to view Viktor tasks and owners.</div>:<>
        {report?.message&&report.status!=="connected"&&<div className="ai-message mx-4">{report.message}</div>}
        {report?.stale&&<div className="ai-message mx-4">Showing the last loaded task report. Refresh tasks to update it.</div>}
        <Table headers={["Task / conversation","Service","Person","Created at","Credits","Estimated value"]} empty={!report?.tasks.length}>{report?.tasks.map(row=><tr className="h-10" key={row.id}><td>{row.task}</td><td>{row.provider_name}</td><td>{ownerCell(row)}</td><td>{row.created_at?new Date(row.created_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}):"Not reported"}</td><td>{Number(row.quantity).toLocaleString("en-US")}</td><td>{row.estimated_usd?money(row.estimated_usd):"Not reported"}<small>Estimated from credits</small></td></tr>)}</Table>
        <div className="ai-table-footer"><span>Page {page} · up to 50 threads{query?" · search applies to this page":""}</span><div className="ai-actions"><button className="tdo-pager-btn" disabled={page===1||loading} onClick={()=>setPage(p=>p-1)}>Previous</button><button className="tdo-pager-btn" disabled={!report?.has_next||loading} onClick={()=>setPage(p=>p+1)}>Next</button></div></div>
      </>}
    </>}
    {provider!=="viktor"&&<>
      <div className="ai-section-head px-4 pt-4"><div><h2>Grok routines & activity</h2><p>Source-reported schedules and last-7-day usage shares. Monthly allocations belong to the fixed plan.</p></div></div>
      <Table columnControls headers={["Routine / activity","Bot","Person","Schedule","Runs / week","Usage share","Monthly allocation"]} empty={!report?.routines.length}>{report?.routines.map(row=><tr className="h-10" key={row.id}><td>{row.task}</td><td>{row.bot||"Not reported"}</td><td>{ownerCell(row)}</td><td>{row.schedule||"Not reported"}</td><td>{row.runs_per_week||"Not reported"}</td><td>{row.usage_share||"Not reported"}<small>Source last 7 days</small></td><td>{row.monthly_projected_usd?`${row.allocation_is_upper_bound?"< ":""}${money(row.monthly_projected_usd)}`:"Not allocated"}<small>Plan allocation</small></td></tr>)}</Table>
    </>}
    <p className="ai-footnote p-4">{report?.coverage_note||"Task and routine breakdowns stay separate from workspace daily totals."}</p>
    {editing&&<div className="ai-modal-backdrop"><form className="card ai-modal" role="dialog" aria-modal="true" aria-label="Assign task owner" onSubmit={event=>{event.preventDefault();void saveOwner()}}><div className="ai-section-head"><h2>Assign owner</h2><button type="button" aria-label="Close owner editor" disabled={busy} onClick={()=>setEditing(null)}><X size={18}/></button></div><p>{editing.task}</p><label className="block mt-4">Person<OwnerPicker value={owner} names={names} disabled={busy} onChange={setOwner}/></label><p className="ai-footnote">This saves your assignment for this task in the dashboard. Leave blank to remove it.</p><button type="submit" disabled={busy} className="btn-primary mt-4">{busy?"Saving...":"Save owner"}</button></form></div>}
  </div>;
}
