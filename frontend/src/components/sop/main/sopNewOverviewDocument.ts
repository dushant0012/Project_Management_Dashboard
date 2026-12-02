import { buildMainDocument, type MainTheme, type MainWorkspace } from "./sopMainDocument";

// This input is the separately imported developer-kit document, never Main's
// template. Adapt only its department navigation/search to the requested panels.
// Every source popup, workflow, report, guide, footer and introductory block stays.
export function scopeNewOverviewDocument(html: string): string {
  // The host performs authenticated reads; no credentials enter the iframe.
  html = html.replace(/^async function refreshAbandoned\(\).*$/m, original => original.replace('function refreshAbandoned()', 'function refreshAbandonedDirect()') + `
async function refreshAbandoned(force=true,silent=false){
    if(!window.__SOP_MAIN__||window.parent===window)return refreshAbandonedDirect();
    if(abandonedState.busy)return;
    abandonedState.busy=true;abandonedState.error='';if(!silent)renderAbandonedPerformance();
    window.parent.postMessage({channel:window.__SOP_MAIN__.channel,type:'refresh-abandoned',force},'*');
  }`);
  html = html.replace("queueMicrotask(refreshAbandoned)", "queueMicrotask(()=>refreshAbandoned(false))");
  html = html.replace(/<details class="op-details"><summary>Update from the Abandoned CSV<\/summary>.*?<\/details>/g, "");
  // Surface freshness beside the counters rather than only below the report.
  html = html.replace(/function renderAbandonedPerformance\(\)\{[\s\S]*?(?=function abandonedGoogleTable)/, report => report.replace('<div class="op-today"><strong>Today', `<div role="status" class="op-data-note"><strong>\${abandonedState.busy?'Syncing from Google Sheets — figures below are the last saved data.':abandonedState.error?'Sync failed — showing saved data.':data.mode==='Authenticated sheet sync'?'Synced from Google Sheets':'Saved snapshot — not yet synced'}</strong><p>Auto-sync every 15 seconds while this report is open. Last successful sync / snapshot: \${esc(data.loadedAt||'Unknown')} · Latest checkout date: \${esc(data.records.map(r=>r.date).filter(Boolean).sort().at(-1)||'Unknown')}</p>\${abandonedState.error?'<p class="op-error">'+esc(abandonedState.error)+'</p>':''}</div><div class="op-today"><strong>Today`));
  const replacements = [
    ["let state={department:'all',view:", "let state={department:DATA.libraryDepartments[0],view:"],
    ["return(state.department==='all'||s.department===state.department)", "return DATA.libraryDepartments.includes(s.department)&&(state.department==='all'||s.department===state.department)"],
    ["$('department-nav').innerHTML=btn('all','All procedures','grid',SOP.length,state.view==='library'&&state.department==='all')+DEPTS.map(", "$('department-nav').innerHTML=DEPTS.filter(d=>DATA.libraryDepartments.includes(d.name)).map("],
    ["$('reference-nav').innerHTML=REFS.map(", "$('reference-nav').innerHTML=[].map("],
    ["new Set(SOP.map(s=>s.owner))", "new Set(SOP.filter(s=>DATA.libraryDepartments.includes(s.department)).map(s=>s.owner))"],
  ];
  for (const [source, replacement] of replacements) {
    if (!html.includes(source)) throw new Error("New Overview source document changed. Recheck its department integration.");
    html = html.replaceAll(source, replacement);
  }
  return html;
}

export function buildNewOverviewDocument(html: string, css: string, bridge: string, theme: MainTheme, canEdit: boolean, workspace: MainWorkspace | null, channel: string): string {
  // Personal assignments/screenshots remain editable; saved report snapshots
  // must not override newer shared Sheet data on the next page load.
  const currentWorkspace = workspace ? { ...workspace, data: { ...workspace.data } } : null;
  if (currentWorkspace) delete currentWorkspace.data.abandoned;
  return buildMainDocument(scopeNewOverviewDocument(html), css, bridge, theme, canEdit, currentWorkspace, channel, true);
}
