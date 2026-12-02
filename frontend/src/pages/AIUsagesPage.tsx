import { PopupHeader } from "../components/ui/PopupHeader";
import { PanelTitle } from "../components/products/PanelTitle";
import ProductSelect from "../components/products/ProductSelect";
import AIUsageActivity, { supportsViktorPeriod } from "../components/ai-usage/AIUsageActivity";
import Table, { AIUsageTableToolbar, type UsageSort } from "../components/ai-usage/AIUsageTable";
import { DASHBOARD_DATE_WINDOWS, FilterToolbar } from "../components/custom-pages/Filters";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Activity, Building2, Users, Wallet, Link2, RefreshCw, Download, Search, ChevronRight, X, Coins, UserRoundSearch } from "lucide-react";
import FlyoutNavigation from "../components/FlyoutNavigation";
import NavigationPinButton from "../components/NavigationPinButton";
import { usePinnedNavigation } from "../hooks/usePinnedNavigation";
import { railTone, NAV_ROW_ACTIVE, NAV_ROW_IDLE } from "../lib/railTones";
import { request } from "../lib/api";
import { reportingDateRange } from "../lib/dateRange";
import "./AIUsagesPage.css";
import AIUsageTrend from "../components/ai-usage/AIUsageTrend";
import AIUsageBudgets from "../components/ai-usage/AIUsageBudgets";

type Cost = { currency: string; total: string; metered: string; estimated: string; unattributed: string; subscription: string };
type Usage = { unit: string; quantity: string };
type RecordRow = { id: string; provider_name: string; task: string; routine?: string; account: string; person?: string; team?: string; usage_date: string; occurred_at: string; quantity?: string; unit?: string; cost?: string; currency: string; cost_status: string; granularity: string; source_reference: string };
type Routine = { kind?: "routine" | "non_routine"; id: string; name: string; provider_name: string; bot?: string; schedule?: string; runs_per_week?: string; usage_share?: string; monthly_projected_usd?: string; allocation_is_upper_bound: boolean; paused: boolean; source_reference: string };
type Group = { name: string; records: number; task_runs: number; costs: Cost[]; usage: Usage[]; providers: string[]; teams: string[] };
type Connection = { id: string; name: string; status: string; message?: string; stale: boolean; transport: string; last_success_at?: string; next_refresh_at?: string; record_count: number; warnings: string[]; errors: string[]; url: string };
type Budget = { month: string; currency: string; amount: string; warning_percent: number };
type Dashboard = { costs: Cost[]; native_usage: Usage[]; total_records: number; task_runs: number; active_people: number; unknown_cost_records: number; unattributed_records: number; daily: { date: string; costs: Cost[]; records: number; task_runs: number; usage: Usage[] }[]; people: Group[]; accounts: Group[]; records: RecordRow[]; routines: Routine[]; total_routines: number; connections: Connection[]; budgets: Budget[]; budget_spending: Record<string,string>; subscriptions: { provider: string; provider_name: string; monthly_usd: string }[]; options: { providers: {id:string;name:string}[]; accounts:string[]; people:string[]; teams:string[] }; generated_at: string };
type Person = { id:string; name:string; email?:string; identity_kind:string; credits:string; estimated_usd:string; threads?:number; source_name:string; name_source:string };
type PeopleReport = { status:string; message?:string; users?:Person[]; total_credits?:string; estimated_usd?:string; partial?:boolean; stale?:boolean; updated_at?:string; coverage_note?:string };
const api = <T,>(path:string, options?:RequestInit) => request<T>(`/ai-usages${path}`, { ...options, timeoutMs: 150000 });
const number = (v: unknown) => Number(v || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const money = (v: unknown, currency="USD") => currency === "UNKNOWN" ? `${number(v)} (currency unknown)` : new Intl.NumberFormat("en-US", {style:"currency",currency}).format(Number(v || 0));
const amounts = (costs:Cost[] = []) => costs.length ? costs.map(c => money(c.total,c.currency)).join(" · ") : "Not reported";
const units = (usage:Usage[] = []) => usage.map(u=>`${number(u.quantity)} ${u.unit}`).join(" · ") || "Not reported";
const dateLabel = (value?:string) => value ? new Date(value).toLocaleString("en-IN", {timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}) : "Not synced";
const tabs = [{key:"overview",label:"Overview",icon:Activity},{key:"accounts",label:"Accounts",icon:Building2},{key:"people",label:"People & Teams",icon:Users}];
const subTabs = [{key:"budgets",label:"Budgets",icon:Wallet},{key:"connections",label:"Connections",icon:Link2}];
const reportingPresets = [...DASHBOARD_DATE_WINDOWS, "12m"] as const;
function Pill({children,good=false,warn=false}:{children:ReactNode;good?:boolean;warn?:boolean}) { return <span className={`ai-pill ${good ? "good" : warn ? "warn" : ""}`}>{children}</span>; }

function Stat({label,value,note}:{label:string;value:ReactNode;note:string}) {
 const [Icon,tone] = /value|plans/i.test(label) ? [Wallet,"emerald"] as const : /consumption|credits/i.test(label) ? [Coins,"violet"] as const : /attribution/i.test(label) ? [UserRoundSearch,"amber"] as const : /identities|accounts/i.test(label) ? [Users,"cyan"] as const : [Activity,"indigo"] as const;
 return <section className="card ai-stat"><div className="ai-stat-label"><span>{label}</span><span className={`ai-stat-icon ${tone}`}><Icon size={17} aria-hidden="true"/></span></div><strong>{value}</strong><small>{note}</small></section>;
}

export default function AIUsagesPage() {
 const location=useLocation(), navigate=useNavigate();
 const [tableToolbar, setTableToolbar] = useState<HTMLDivElement | null>(null);
 const [navSearch,setNavSearch]=useState("");
 const {pinnedIds,togglePin,orderPinnedFirst}=usePinnedNavigation("aiUsages.pinnedTabs");
 const orderedTabs=orderPinnedFirst(tabs,t=>t.key);
 const orderedSubTabs=orderPinnedFirst(subTabs,t=>t.key);
 const navQuery=navSearch.trim().toLowerCase();
 const navMatches=(label:string)=>label.toLowerCase().includes(navQuery);
 const visibleTabs=orderedTabs.filter(t=>navMatches(t.label)||(t.key==="accounts"&&subTabs.some(child=>navMatches(child.label))));
 const segment=location.pathname.split("/").filter(Boolean).at(-1) || "overview";
 const view=[...tabs,...subTabs].some(t=>t.key===segment)?segment:"overview";
 const accountsActive=["accounts","budgets","connections"].includes(view);
 const showReportingPeriod = view === "overview" || view === "accounts" || view === "people";
 const go=(key:string)=>navigate(`/ai-usages/${key}`);
 const [data,setData]=useState<Dashboard|null>(null), [loading,setLoading]=useState(true), [error,setError]=useState("");
 const [revision,setRevision]=useState(0), [provider,setProvider]=useState(""), [team,setTeam]=useState(""), [query,setQuery]=useState(""), [search,setSearch]=useState("");
 const [{ start, end, rangeDays }, setReportingRange] = useState<{ start: string; end: string; rangeDays: number | "12m" | null }>(() => ({ ...reportingDateRange(30), rangeDays: 30 }));
 const [page,setPage]=useState(1), [mode,setMode]=useState("activity");
 const [selected,setSelected]=useState<RecordRow|Routine|null>(null), [notice,setNotice]=useState(""), [busy,setBusy]=useState(false);
 const period = rangeDays === null ? "custom" : rangeDays === "12m" ? "last_12_months" : `last_${rangeDays}_days`;
 const supportsViktor = supportsViktorPeriod(period);
 const [people,setPeople]=useState<PeopleReport|null>(null), [peopleMode,setPeopleMode]=useState("people");
 const [month,setMonth]=useState(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit"}).format(new Date()).replace("/","-"));
 const [currency,setCurrency]=useState("USD");
 const [recordSort,setRecordSort]=useState<UsageSort>({column:"Date",direction:"desc"});
 const sortFields:Record<string,string>={"Activity":"task","Service / account":"provider_name","Person / team":"person","Date":"occurred_at","Usage":"quantity","Cost":"cost","Source":"cost_status"};
 function updateReportingRange(range: { start: string; end: string }, days: typeof rangeDays) {
  setReportingRange({ ...range, rangeDays: days });
  if (days !== rangeDays) setPeople(null);
  setPage(1);
 }
 function selectRange(days: number | "12m") {
  updateReportingRange(reportingDateRange(days), days);
 }
 function selectDates(start: string, end: string) {
  if (!start || !end) { selectRange(30); return; }
  const now = new Date();
  const preset = reportingPresets.find(days => {
   const range = reportingDateRange(days, now);
   return range.start === start && range.end === end;
  });
  updateReportingRange({ start, end }, preset ?? null);
 }
 const requestId=useRef(0);
 const currentPeriod=useRef(period); currentPeriod.current=period;
 useEffect(()=>{const t=setTimeout(()=>setQuery(search),250);return()=>clearTimeout(t)},[search]);
 useEffect(()=>setPage(1),[provider,team,query,start,end]);
 const params=new URLSearchParams(); if(start)params.set("start",start);if(end)params.set("end",end);if(provider)params.set("provider",provider);if(team)params.set("team",team);if(query)params.set("q",query);
 if(view==="budgets") {
  const [y,m]=month.split("-").map(Number);
  if(y&&m){params.set("start",`${month}-01`);params.set("end",`${month}-${new Date(y,m,0).getDate()}`)}

 }
 const filterKey=params.toString();
 useEffect(()=>{let active=true;setLoading(true);setError("");api<Dashboard>(`/dashboard?${filterKey}&page=${page}&page_size=25&sort_by=${sortFields[recordSort.column]}&sort_direction=${recordSort.direction}`).then(d=>{if(active)setData(d)}).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[filterKey,page,revision,recordSort]);
 useEffect(()=>{const timer=setInterval(()=>setRevision(v=>v+1),300000);return()=>clearInterval(timer)},[]);
 useEffect(()=>{if(view!=="people")return;if(!supportsViktor){++requestId.current;setPeople({status:"unavailable",message:"Choose 7d or 30d to view Viktor person usage."});return}let active=true;const id=++requestId.current;setPeople(null);api<PeopleReport>(`/people?period=${period}`).then(d=>{if(active&&id===requestId.current)setPeople(d)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[period,view,supportsViktor]);
 useEffect(()=>{if(view!=="people"||!supportsViktor||people?.status!=="pending")return;let active=true;const timer=setTimeout(()=>{api<PeopleReport>(`/people?period=${period}`).then(d=>{if(active)setPeople(d)}).catch(e=>{if(active)setError(e.message)})},3000);return()=>{active=false;clearTimeout(timer)}},[view,people,period,supportsViktor]);
 useEffect(()=>{if(!selected)return;const close=(e:KeyboardEvent)=>{if(e.key==="Escape")setSelected(null)};window.addEventListener("keydown",close);return()=>window.removeEventListener("keydown",close)},[selected]);
 async function action(work:()=>Promise<unknown>,message:string) {setBusy(true);setError("");setNotice("");try{await work();setNotice(message);setRevision(v=>v+1)}catch(e){setError(e instanceof Error?e.message:"Request failed")}finally{setBusy(false)}}
 async function download(kind:string) { await action(async()=>{const token=localStorage.getItem("tdo_token");const p=new URLSearchParams(filterKey);p.set("period",period);const response=await fetch(`/api/ai-usages/reports/${kind}.csv?${p}`,{headers:token?{Authorization:`Bearer ${token}`}:{}});if(!response.ok)throw new Error("Report could not be exported. Load its data and retry.");const url=URL.createObjectURL(await response.blob());const link=document.createElement("a");link.href=url;link.download=`ai-usages-${kind}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)},"Report downloaded.") }
 const grokOnly=provider==="grok";
 const grokPlan=data?.subscriptions.find(s=>s.provider==="grok");
 useEffect(()=>{if(provider==="grok")setMode("activity")},[provider]);
 const costs=data?.costs || [], visibleRecords=data?.records||[];
 const visiblePeople=(people?.users||[]).filter(p=>`${p.name} ${p.email||""} ${p.source_name}`.toLowerCase().includes(query.toLowerCase()));
 const currentTitle=[...tabs,...subTabs].find(t=>t.key===view)?.label;
 const navButton=(t:typeof tabs[number],child=false)=>{
  const tone=railTone(`/ai-usages/${t.key}`),Icon=t.icon;
  return <div key={t.key} className="group relative">
   <button type="button" onClick={()=>go(t.key)} aria-current={view===t.key?"page":undefined} className={`ai-nav-row !pr-8 ${child?"ai-nav-child":""} ${view===t.key?NAV_ROW_ACTIVE:NAV_ROW_IDLE}`}>
    <span className={`ai-nav-icon ${tone.pill}`}><Icon size={15} className={tone.icon}/></span><span className="truncate">{t.label}</span>
    {t.key==="accounts"&&<ChevronRight size={12} className={accountsActive||navQuery?"rotate-90 ml-auto shrink-0":"ml-auto shrink-0"}/>}
   </button>
   <span className="absolute right-1.5 top-1/2 -translate-y-1/2"><NavigationPinButton label={t.label} pinned={pinnedIds.includes(t.key)} onClick={()=>togglePin(t.key)}/></span>
  </div>;
 };
 return <div className="ai-workspace">
  <FlyoutNavigation label="AI Usages" defaultPinned rail={open=>orderedTabs.map(t=>{const tone=railTone(`/ai-usages/${t.key}`),Icon=t.icon;return <button key={t.key} title={t.label} aria-label={t.label} onClick={()=>{go(t.key);open()}} className={`mb-1 flex h-10 w-full items-center justify-center rounded-md ${tone.pill} ${(view===t.key||(t.key==="accounts"&&accountsActive))?NAV_ROW_ACTIVE:NAV_ROW_IDLE}`}><Icon size={18} className={tone.icon}/></button>})}>
   <label className="mb-2 flex min-h-9 shrink-0 items-center gap-2 rounded-md border border-dark-border bg-dark-bg3/30 px-2.5 py-1.5 text-dark-text3">
    <Search size={12} className="shrink-0"/><input aria-label="Search AI usage navigation" placeholder="Search..." value={navSearch} onChange={event=>setNavSearch(event.target.value)} className="min-w-0 w-full bg-transparent text-xs text-dark-text outline-none"/>
    {navSearch&&<button type="button" aria-label="Clear navigation search" onClick={()=>setNavSearch("")} className="shrink-0 rounded p-1 hover:bg-dark-bg3"><X size={12}/></button>}
   </label>
   <nav aria-label="AI usage views" className="space-y-1">{visibleTabs.map(t=><div key={t.key}>{navButton(t)}{t.key==="accounts"&&(accountsActive||Boolean(navQuery))&&<div className="ai-nav-children">{orderedSubTabs.filter(child=>!navQuery||navMatches(t.label)||navMatches(child.label)).map(child=>navButton(child,true))}</div>}</div>)}{!visibleTabs.length&&<p role="status" className="px-2 py-3 text-xs text-dark-text3">No matching views.</p>}</nav>
  </FlyoutNavigation>
  <main className="ai-main">
   <AIUsageTableToolbar.Provider value={tableToolbar}>
   <header className="ai-heading">
    <div>
     <PanelTitle>{view === "overview" ? "AI Usage Overview" : currentTitle}</PanelTitle>
     <p>AI Usages {accountsActive && view !== "accounts" ? " / Accounts" : ""} · {view === "overview" ? "Daily activity, costs and routine reports" : view === "people" ? "People, shared identities and team activity" : "Workspace usage and billing"}</p>
    </div>
    <FilterToolbar
     updatedAt={data?.generated_at}
     columns={<div ref={setTableToolbar} className="flex flex-wrap items-center gap-2 empty:hidden" />}
     period={showReportingPeriod ? { value: rangeDays === "12m" ? null : rangeDays, options: DASHBOARD_DATE_WINDOWS, onChange: selectRange, label: "Usage reporting period" } : undefined}
     presets={showReportingPeriod ? [{ key: "12m", label: "12m", active: rangeDays === "12m", onSelect: () => selectRange("12m") }] : undefined}
     dateRange={showReportingPeriod ? { startDate: start, endDate: end, presetsInCalendar: true, onChange: selectDates } : undefined}
     exportAction={<button type="button" className="btn-secondary inline-flex items-center gap-1.5"
      onClick={() => download(view === "people" ? "people" : grokOnly ? "routines" : "tasks")}
      disabled={busy || !data || (view === "people" && (!supportsViktor || !people?.users))}><Download size={13} />Export CSV</button>}
     refresh={{ onRefresh: () => action(() => api("/refresh", { method: "POST" }), "Usage refreshed."), refreshing: loading, disabled: busy }}
    />
   </header>
   {error&&<div className="ai-message error" role="alert">{error}<button className="btn-secondary" onClick={()=>setRevision(v=>v+1)}>Retry</button></div>}
   {notice&&<div className="ai-message" role="status">{notice}<button aria-label="Dismiss notification" onClick={()=>setNotice("")}><X size={13}/></button></div>}
   {view!=="connections"&&<div className="ai-filters"><label className="ai-search"><Search size={13}/><input aria-label="Search AI usage" placeholder="Search tasks, tools or people..." value={search} onChange={e=>setSearch(e.target.value)}/></label>{view==="budgets"&&<><label>Month<input className="input-field" aria-label="Budget month" type="month" required value={month} onChange={e=>{if(e.target.value)setMonth(e.target.value)}}/></label><ProductSelect className="input-field" aria-label="Budget currency" value={currency} onChange={e=>setCurrency(e.target.value)}>{["USD","INR","EUR","GBP"].map(c=><option key={c}>{c}</option>)}</ProductSelect></>}{view!=="people"&&<><ProductSelect aria-label="Provider" className="input-field" value={provider} onChange={e=>setProvider(e.target.value)}><option value="">All providers</option>{data?.options.providers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</ProductSelect><ProductSelect aria-label="Team" className="input-field" value={team} onChange={e=>setTeam(e.target.value)}><option value="">All teams</option>{data?.options.teams.map(t=><option key={t}>{t}</option>)}</ProductSelect></>}<button className="ai-clear" onClick={()=>{setSearch("");setProvider("");setTeam("");selectRange(30)}}>× Clear all</button></div>}
   {loading&&!data?<div className="card ai-empty" role="status"><RefreshCw className="animate-spin" size={20}/>Loading AI usage reports...</div>:data&&<>
    {view==="overview"&&<>
     <div className="ai-banner"><div><strong>{grokOnly?"Grok routine & allocation report":"Your daily AI usage report"}</strong><p>{grokOnly?"Connected sheet reports schedules and last-7-day usage shares. It does not report dated runs or daily spending.":"Usage, routines and ownership in one workspace."}</p></div><button className="btn-secondary" disabled={busy} onClick={()=>download(grokOnly?"routines":"daily")}><Download size={13}/>{grokOnly?"Download routine report":"Download daily report"}</button></div>
     {grokOnly?<div className="ai-stats"><Stat label="Fixed monthly plan" value={grokPlan?money(grokPlan.monthly_usd):"Not configured"} note="Configured subscription; separate from measured spend"/><Stat label="Scheduled routines" value={number(data.total_routines)} note="Routine inventory, not completed task runs"/><Stat label="Reported bots" value={new Set(data.routines.map(r=>r.bot).filter(Boolean)).size} note="Bots referenced in the connected routine sheet"/><Stat label="Paused routines" value={data.routines.filter(r=>r.paused).length} note="Reported as paused in the source schedule"/></div>:<div className="ai-stats"><Stat label="Usage value" value={amounts(costs)} note="Includes estimates; fixed plans shown separately"/><Stat label="Reported activity" value={number(data.total_records)} note={`${data.task_runs} task runs · ${data.total_routines} scheduled routines`}/><Stat label="Native consumption" value={units(data.native_usage)} note="Credits, tokens and other units remain separate"/><Stat label="Needs attribution" value={number(data.unattributed_records)} note={`${data.unknown_cost_records} records without a reported cost`}/></div>}
     <div className="ai-overview-grid">{grokOnly?<section className="card"><div className="ai-section-head"><div><h2>Grok reported usage share</h2><p>Source last 7 days ? independent of the date selector</p></div></div>{loading?<div className="ai-empty" role="status">Updating report...</div>:<div className="ai-grok-shares">{data.routines.filter(r=>r.usage_share).map(r=><div key={r.id}><div><span>{r.name}</span><strong>{r.usage_share}</strong></div><div className="ai-progress"><span style={{width:`${Math.min(100,Math.max(0,Number(r.usage_share?.replace(/[^0-9.]/g,""))||0))}%`}}/></div></div>)}{!data.routines.length&&<div className="ai-empty">No routines match these filters. Check the Grok connection.</div>}</div>}<p className="ai-footnote">Shares are reported by the sheet, not daily costs. ?&lt;? values are upper bounds.</p></section>:<section className="card"><div className="ai-section-head"><div><h2>Daily usage value</h2><p>Daily summaries · estimated values retain their classification</p></div></div>{loading?<div className="ai-empty" role="status">Updating graph...</div>:<AIUsageTrend daily={data.daily}/>}<p className="ai-footnote">Chart shows USD only. Other currencies remain separate in the report.</p></section>}<section className="card"><h2>What needs attention</h2>{data.connections.filter(c=>!provider||c.id===provider).map(c=><div className="ai-attention" key={c.id}><div><strong>{c.name}</strong><Pill good={c.status==="connected"&&!c.stale} warn={c.stale||c.status!=="connected"}>{c.stale?"Stale":c.status.replaceAll("_"," ")}</Pill></div><p>{c.message}</p></div>)}<button className="ai-clear" onClick={()=>go("connections")}>Review connections →</button></section></div>
     <section className="card ai-report"><div className="ai-section-head"><div><h2>Activity & cost breakdown</h2><p>Source-reported records and routine inventory</p></div><div className="ai-segments">{["activity","records","daily","routines"].map(m=><button className={mode===m?"active":""} key={m} onClick={()=>setMode(m)}>{m==="activity"?"Tasks & routines":m==="records"?"Workspace usage":m==="daily"?"Daily report":"Routines"}</button>)}</div></div>
      {mode==="activity"?<AIUsageActivity period={period} provider={provider} query={query}/>:mode==="records"?<Table sort={recordSort} onSort={sort=>{setRecordSort(sort);setPage(1)}} loading={loading} headers={["Activity","Service / account","Person / team","Date","Usage","Cost","Source"]} empty={!visibleRecords.length}>{visibleRecords.map(r=><tr className="h-10" key={r.id}><td><button className="ai-link" onClick={()=>setSelected(r)}>{r.task}</button><small>{r.granularity.replaceAll("_"," ")}</small></td><td>{r.provider_name}<small>{r.account}</small></td><td>{r.person||"Unattributed"}<small>{r.team||"Unassigned"}</small></td><td>{r.usage_date}</td><td>{r.quantity==null?"Not reported":`${number(r.quantity)} ${r.unit||""}`}</td><td>{r.cost==null?"Not reported":money(r.cost,r.currency)}</td><td><Pill warn={r.cost_status==="estimated"}>{r.cost_status.replaceAll("_"," ")}</Pill></td></tr>)}</Table>:mode==="daily"?<Table headers={["Date","Records","Task runs","Usage","Value"]} empty={!data.daily.length}>{data.daily.map(d=><tr className="h-10" key={d.date}><td>{d.date}</td><td>{d.records}</td><td>{d.task_runs}</td><td data-sort-value={d.usage.length===1?d.usage[0].quantity:undefined}>{units(d.usage)}</td><td>{amounts(d.costs)}</td></tr>)}</Table>:<Table headers={["Routine","Provider / bot","Schedule","Runs / week","Usage share","Monthly allocation"]} empty={!data.routines.length}>{data.routines.map(r=><tr className="h-10" key={r.id}><td><span className="ai-routine-name"><button className="ai-link" onClick={()=>setSelected(r)}>{r.name}</button>{r.paused&&<Pill warn>Paused</Pill>}</span></td><td>{r.provider_name}<small>{r.bot}</small></td><td>{r.schedule||"Not reported"}</td><td>{r.runs_per_week||"—"}</td><td>{r.usage_share||"—"}</td><td>{r.monthly_projected_usd?`${r.allocation_is_upper_bound?"< ":""}${money(r.monthly_projected_usd)}`:"Not allocated"}</td></tr>)}</Table>}
      {mode!=="activity"&&<footer className="ai-table-footer"><span>{mode==="records"?`${data.total_records} records · 25 per page`:mode==="routines"?"Allocations are estimates, not measured task charges.":"Daily summaries are not individual task runs."}</span>{mode==="records"&&<div className="ai-actions"><button className="tdo-pager-btn" disabled={page===1||loading} onClick={()=>setPage(p=>p-1)}>Previous</button><Pill>{page}</Pill><button className="tdo-pager-btn" disabled={page*25>=data.total_records||loading} onClick={()=>setPage(p=>p+1)}>Next</button></div>}{mode==="routines"&&<button className="btn-secondary" onClick={()=>download("routines")}>Export routines</button>}</footer>}
     </section>
    </>}
    {view==="accounts"&&<><div className="ai-stats"><Stat label="Connected sources" value={data.connections.filter(c=>c.status==="connected").length} note={`${data.connections.length} configured sources`}/><Stat label="Usage value" value={amounts(costs)} note="Reported and estimated usage"/><Stat label="Fixed monthly plans" value={money(data.subscriptions.reduce((sum,s)=>sum+Number(s.monthly_usd),0))} note="Separate from usage valuation"/><Stat label="Reported accounts" value={data.accounts.length} note="Accounts matching current filters"/></div><div className="ai-actions mb-4"><button className="btn-secondary" onClick={()=>go("budgets")}><Wallet size={14}/>Budgets</button><button className="btn-secondary" onClick={()=>go("connections")}><Link2 size={14}/>Connections</button></div><section className="card ai-report"><div className="ai-section-head"><h2>Accounts & subscriptions</h2></div><Table columnControls headers={["Account","Providers","Records","Native usage","Usage value"]} empty={!data.accounts.length}>{data.accounts.map(a=><tr className="h-10" key={a.name}><td><strong>{a.name}</strong></td><td>{a.providers.join(", ")}</td><td>{a.records}</td><td data-sort-value={a.usage.length===1?a.usage[0].quantity:undefined}>{units(a.usage)}</td><td>{amounts(a.costs)}</td></tr>)}</Table></section><section className="card mt-4"><h2>Fixed plans & allocations</h2>{data.subscriptions.map(s=><div className="ai-plan" key={s.provider}><strong>{s.provider_name}</strong><span>{money(s.monthly_usd)} / month</span><Pill>Fixed subscription</Pill></div>)}<p className="ai-footnote">Fixed fees and routine allocations are shown separately to avoid counting the same spend twice.</p></section></>}
    {view==="budgets"&&<AIUsageBudgets data={data} month={month} currency={currency} loading={loading} filtered={Boolean(provider||team||query)}
     onSave={async budget=>{await api("/budgets",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(budget)});setNotice("Budget saved.");setRevision(v=>v+1)}} />}

    {view==="connections"&&<><div className="ai-banner"><div><strong>Reporting connections</strong><p>Viktor API and Google Sheets · credentials stay on the server.</p></div></div><div className="ai-connections">{data.connections.map(c=><section className="card" key={c.id}><div className="ai-section-head"><h2>{c.name}</h2><Pill good={c.status==="connected"&&!c.stale} warn={c.stale||c.status!=="connected"}>{c.stale?"Stale":c.status.replaceAll("_"," ")}</Pill></div><p>{c.message}</p><dl><dt>Source</dt><dd>{c.transport==="viktor_api"?"Viktor usage API":"Google Sheets"}</dd><dt>Last successful sync</dt><dd>{dateLabel(c.last_success_at)}</dd><dt>Records</dt><dd>{c.record_count}</dd></dl>{[...c.errors,...c.warnings].map((w,i)=><p key={i} className="ai-warning">{w}</p>)}<div className="ai-actions"><a className="btn-secondary" href={c.url} target="_blank" rel="noreferrer">Open source ↗</a><button className="btn-primary" disabled={busy} onClick={()=>action(()=>api("/refresh",{method:"POST"}),"Connections checked.")}>Check connection</button></div></section>)}</div></>}
    {view==="people"&&<><div className="ai-section-head"><div className="ai-segments">{["people","teams"].map(m=><button key={m} className={peopleMode===m?"active":""} onClick={()=>setPeopleMode(m)}>{m==="people"?"People & identities":"Teams"}</button>)}</div><button className="btn-primary" disabled={busy||people?.status==="pending"||!supportsViktor} onClick={()=>action(async()=>{const report=await api<PeopleReport>(`/people/${people?.users?"refresh":"load"}?period=${period}`,{method:"POST"});if(currentPeriod.current===period)setPeople(report)},"Person report requested.")}><RefreshCw size={13}/>{people?.status==="pending"?"Preparing report...":people?.users?"Refresh people":"Load person report"}</button></div>{peopleMode==="people"?<><div className="ai-stats"><Stat label="Reported identities" value={people?.users?.length??"—"} note="People and shared identities stay distinct"/><Stat label="Credits" value={people?.total_credits?number(people.total_credits):"—"} note="Selected person-report period"/><Stat label="Estimated value" value={people?.estimated_usd?money(people.estimated_usd):"—"} note="Separate breakdown; not added to daily totals"/><Stat label="Report status" value={<Pill warn={people?.stale||people?.partial} good={people?.status==="connected"&&!people.stale}>{people?.status?.replaceAll("_"," ")||"Loading"}</Pill>} note={people?.partial?"Partial attribution coverage":dateLabel(people?.updated_at)}/></div>{people?.message&&<div className="ai-message">{people.message}</div>}<section className="card ai-report"><Table headers={["Person / identity","Identity type","Threads","Credits","Estimated USD","Name source"]} empty={!visiblePeople.length}>{visiblePeople.map(p=><tr className="h-10" key={p.id}><td><strong>{p.name}</strong><small>{p.email||p.id}</small></td><td><Pill>{p.identity_kind.replaceAll("_"," ")}</Pill></td><td>{p.threads??"—"}</td><td>{number(p.credits)}</td><td>{money(p.estimated_usd)}</td><td>{p.name_source.replaceAll("_"," ")}</td></tr>)}</Table></section><p className="ai-footnote">{people?.coverage_note||"Load the Viktor person report to view source-reported identities. Team membership is shown only where a source supplies it."}</p></>:<section className="card ai-report"><Table headers={["Person / identity","Teams","Providers","Usage value"]} empty={!data.people.length}>{data.people.filter(p=>`${p.name} ${p.teams.join(" ")}`.toLowerCase().includes(query.toLowerCase())).map(p=><tr className="h-10" key={p.name}><td>{p.name}</td><td>{p.teams.join(", ")}</td><td>{p.providers.join(", ")}</td><td>{amounts(p.costs)}</td></tr>)}</Table><p className="ai-footnote p-4">Teams use the selected reporting window. Unassigned identities have no verified team mapping.</p></section>}</>}
   </>}
   <footer className="ai-footer"><span>AI Usages · Asia/Kolkata</span><span>Reported costs, estimates and fixed allocations remain distinct.</span></footer>
   </AIUsageTableToolbar.Provider>
  </main>
  {selected&&<div className="ai-modal-backdrop" onClick={()=>setSelected(null)}><section className="card ai-modal" role="dialog" aria-modal="true" aria-label="Usage source details" onClick={e=>e.stopPropagation()}><PopupHeader crumbs="AI usages" title={<h2 className="tm-ttl">{"task" in selected?selected.task:selected.name}</h2>} review={{ kind: "usage_source", label: "Usage source" }} actions={<button type="button" autoFocus aria-label="Close details" onClick={()=>setSelected(null)}><X size={18}/></button>} /><dl>{Object.entries(selected).filter(([key])=>key!=="id"&&key!=="source_reference").map(([key,value])=><div key={key}><dt>{key.replaceAll("_"," ")}</dt><dd>{value==null?"Not reported":String(value)}</dd></div>)}</dl><p className="ai-footnote">Source: {selected.source_reference}</p><button className="btn-secondary" onClick={()=>setSelected(null)}>Close</button></section></div>}
 </div>;
}
