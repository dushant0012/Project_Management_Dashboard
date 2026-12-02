import ColorableTable from "../table/ColorableTable";
import { WorkspaceConnectionsSkeleton } from "../loading/SopWorkspaceSkeletons";
import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Database, ExternalLink, History, Link2, Pencil, Plus, RefreshCw, Save, Sheet, Trash2, Webhook, X } from "lucide-react";
import { api } from "../../lib/api";

type Column = { name: string };
export type CustomPageConnectionKind = "sheet" | "api" | "webhook";
type Kind = CustomPageConnectionKind;
type Connection = Awaited<ReturnType<typeof api.customPages.listConnections>>[number];
type ConnectionCatalog = Awaited<ReturnType<typeof api.customPages.getConnectionCatalog>>;
type ManagedSyncHistoryEntry = {
  id: number;
  completed_at: string;
  duration_ms: number | null;
  status: "success" | "failed";
  row_count: number | null;
  error_message: string | null;
};
type ManagedSource = {
  onRefresh: () => Promise<void>;
  onEdit?: () => void;
  description?: string;
  lastSuccessfulRefresh?: string | null;
  syncHistory?: ManagedSyncHistoryEntry[];
};
type Draft = {
  id?: string; name: string; kind: Kind; enabled: boolean; schedule_minutes: number; sync_mode: "append" | "upsert" | "refresh";
  unique_key: string; secret: string; config: Record<string, any>;
};

const blankDraft = (sourceType: "sheet" | "database", kinds: Kind[]): Draft => ({
  name: kinds[0] === "sheet" ? (sourceType === "sheet" ? "Google Sheet refresh" : "Google Sheet import") : kinds[0] === "webhook" ? "Webhook inbox" : "API import",
  kind: kinds[0] || "api", enabled: true, schedule_minutes: 60, sync_mode: sourceType === "sheet" ? "refresh" : "upsert",
  unique_key: "", secret: "", config: { provider_id: "", tab_name: "Sheet1", new_tab_name: "", auth_type: "none", requests_per_minute: 60, records_path: "records", mapping: {} },
});

const formatUtcTimestamp = (value: string) => {
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC", year: "numeric", month: "short", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(date)} UTC`;
};

const formatDuration = (value: number | null) => {
  if (value === null) return "—";
  if (value < 1000) return `${value} ms`;
  const seconds = value / 1000;
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
};

export function CustomPageConnections({ pageId, sourceType, columns, sources, onDataChanged, onAddSheet, allowedKinds, managedSource, mode = "manage", canEdit = true }: { managedSource?: ManagedSource; pageId: string; sourceType: "sheet" | "database"; columns: Column[]; sources: Array<{ id?: string; sheet_url: string; tab_name: string; label?: string }>; onDataChanged: () => void; onAddSheet?: (sheetUrl: string, tabNames: string[]) => Promise<void>; allowedKinds?: CustomPageConnectionKind[]; mode?: "manage" | "sync"; canEdit?: boolean }) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Connection | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [runs, setRuns] = useState<Record<string, any[]>>({});
  const [revealedWebhook, setRevealedWebhook] = useState<{ url: string; secret: string } | null>(null);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [newSheetUrl, setNewSheetUrl] = useState("");
  const [newSheetTabs, setNewSheetTabs] = useState<string[]>([]);
  const [loadingSheetTabs, setLoadingSheetTabs] = useState(false);
  const [catalog, setCatalog] = useState<ConnectionCatalog | null>(null);
  const requestedKinds: Kind[] = allowedKinds?.length ? allowedKinds.filter(kind => kind !== "webhook") : ["sheet", "api"];
  const availableKinds: Kind[] = requestedKinds.length ? requestedKinds : ["sheet", "api"];
  const visibleConnections = connections.filter(connection => availableKinds.includes(connection.kind));
  const sheetOnly = availableKinds.length === 1 && availableKinds[0] === "sheet";
  const uniqueSources = Array.from(new Map(sources.filter(source => source.sheet_url.trim()).map(source => [source.sheet_url.trim().replace(/\/$/, ""), source])).values());
  const shopifyCollectionSources = (catalog?.stores || []).filter(store => String(store.collections_url || "").trim());

  const discoverSheetTabs = async () => {
    const match = newSheetUrl.trim().match(/\/d\/([a-zA-Z0-9-_]{15,})/);
    if (!match) { setError("Enter a valid Google Sheet URL."); return; }
    if (uniqueSources.some(source => source.sheet_url.trim().replace(/\/$/, "") === newSheetUrl.trim().replace(/\/$/, ""))) { setError("This Google Sheet URL is already connected."); return; }
    setLoadingSheetTabs(true); setError("");
    try { const response = await api.customSheets.getTabs(match[1]); const tabs = response.tabs || []; setNewSheetTabs(tabs); if (!tabs.length) setError("No tabs were found in this Google Sheet."); }
    catch (requestError: any) { setError(requestError?.message || "Could not load this Google Sheet's tabs."); }
    finally { setLoadingSheetTabs(false); }
  };
  const addGoogleSheet = async () => {
    if (!canEdit || !onAddSheet || !newSheetUrl.trim() || !newSheetTabs.length) return;
    setSaving(true); setError("");
    try { await onAddSheet(newSheetUrl.trim(), newSheetTabs); setAddSheetOpen(false); setNewSheetUrl(""); setNewSheetTabs([]); onDataChanged(); }
    catch (requestError: any) { setError(requestError?.message || "Could not add this Google Sheet."); }
    finally { setSaving(false); }
  };

  const load = useCallback(async () => {
    if (managedSource) { setLoading(false); return; }
    setLoading(true); setError("");
    try { setConnections(await api.customPages.listConnections(pageId)); setLoaded(true); }
    catch (requestError: any) { setError(requestError?.message || "Could not load data connections."); }
    finally { setLoading(false); }
  }, [pageId, !!managedSource]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (managedSource) return; api.customPages.getConnectionCatalog().then(setCatalog).catch(() => undefined); }, []);

  const edit = (connection: Connection) => setDraft({
    id: connection.id, name: connection.name, kind: connection.kind, enabled: connection.enabled,
    schedule_minutes: connection.schedule_minutes, sync_mode: connection.sync_mode, unique_key: connection.unique_key || "", secret: "",
    config: {
      ...connection.config,
      new_tab_name: connection.config.new_tab_name || sources.find(source => source.id === connection.config.target_source_id)?.tab_name || "",
      mapping: { ...(connection.config.mapping || {}) },
    },
  });
  const providerFor = (connection: Connection | Draft) => catalog?.providers.find(provider => provider.id === connection.config?.provider_id);
  const updateKind = (kind: Kind) => setDraft(current => current ? ({
    ...current, kind, name: kind === "sheet" ? "Google Sheet import" : kind === "api" ? "API import" : "Webhook inbox",
    schedule_minutes: kind === "webhook" ? 0 : current.schedule_minutes,
    sync_mode: kind === "api" ? "append" : sourceType === "sheet" ? "refresh" : current.sync_mode,
    config: { ...current.config, new_tab_name: kind === "api" && sourceType === "sheet" ? (current.config.new_tab_name || "") : current.config.new_tab_name },
  }) : current);
  const save = async () => {
    if (!canEdit || !draft) return;
    setSaving(true); setError("");
    try {
      if (draft.kind === "api" && sourceType === "sheet" && !String(draft.config.new_tab_name || "").trim()) throw new Error("Enter a name for the new API tab.");
      const payload = { ...draft, unique_key: draft.unique_key || null };
      const result = draft.id
        ? await api.customPages.updateConnection(pageId, draft.id, payload)
        : await api.customPages.createConnection(pageId, payload);
      if (result.webhook_secret) setRevealedWebhook({ url: `${window.location.origin}${result.webhook_url}`, secret: result.webhook_secret });
      setDraft(null); await load(); onDataChanged();
    } catch (requestError: any) { setError(requestError?.message || "Could not save this connection."); }
    finally { setSaving(false); }
  };
  const runNow = async (connection: Connection) => {
    if (!canEdit || !connection.enabled) return;
    setRunningId(connection.id); setError("");
    try { await api.customPages.syncConnection(pageId, connection.id); await load(); onDataChanged(); }
    catch (requestError: any) { await load(); setError(requestError?.message || "Sync failed. Open history for details."); }
    finally { setRunningId(""); }
  };
  const toggleRuns = async (connectionId: string) => {
    if (runs[connectionId]) { setRuns(current => { const next = { ...current }; delete next[connectionId]; return next; }); return; }
    try { setRuns(current => ({ ...current, [connectionId]: [] })); const history = await api.customPages.connectionRuns(pageId, connectionId); setRuns(current => ({ ...current, [connectionId]: history })); }
    catch (requestError: any) { setError(requestError?.message || "Could not load sync history."); }
  };
  const remove = async () => {
    if (!canEdit || !deleteTarget) return;
    setDeleting(true);
    try { await api.customPages.deleteConnection(pageId, deleteTarget.id); setDeleteTarget(null); await load(); }
    catch (requestError: any) { setError(requestError?.message || "Could not delete connection."); }
    finally { setDeleting(false); }
  };

  const connectedSheets = (sourceType === "sheet" && uniqueSources.length > 0 && <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4"><div className="mb-3 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">Connected Google Sheets</div><div className="space-y-2">{uniqueSources.map((source, index) => <a key={source.sheet_url} href={source.sheet_url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-center gap-3 rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 hover:border-emerald-500/40"><Sheet size={14} className="shrink-0 text-emerald-400" /><span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-semibold text-dark-text">{`Google Sheet ${index + 1}`}</span><span className="block truncate text-[10px] text-dark-text3">{source.sheet_url}</span></span><ExternalLink size={12} className="shrink-0 text-emerald-400" /></a>)}</div></div>);
  if (managedSource) {
    const history = (managedSource.syncHistory || []).slice(0, 15);
    return <div className="space-y-4">
      {connectedSheets}
      <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <p className="text-xs text-dark-text2">{managedSource.description || "The four order queues refresh every minute. Team work is saved separately from the original sheet status."}</p>
        {managedSource.lastSuccessfulRefresh && <p className="mt-1.5 text-[11px] text-dark-text3">Last successful sync: <span className="font-semibold text-dark-text2">{formatUtcTimestamp(managedSource.lastSuccessfulRefresh)}</span></p>}
        <div className="mt-4 flex gap-2"><button className="btn-secondary" disabled={saving} onClick={async () => { setSaving(true); setError(""); try { await managedSource.onRefresh(); } catch (reason: any) { setError(reason?.message || "Refresh failed."); } finally { setSaving(false); } }}><RefreshCw size={14} className={saving ? "animate-spin" : ""} />{saving ? "Syncing" : "Refresh"}</button>{managedSource.onEdit && <button className="btn-secondary" onClick={managedSource.onEdit}><Pencil size={14} />Edit connection</button>}</div>
        {error && <p role="alert" className="mt-3 text-xs text-red-400">{error}</p>}
      </div>
      {mode === "sync" && <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2" aria-labelledby="managed-sync-history-title">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-500/10 text-indigo-400"><History size={15} aria-hidden="true" /></span>
            <div><h3 id="managed-sync-history-title" className="text-xs font-bold text-dark-text">Sync history</h3><p className="mt-0.5 text-[10px] text-dark-text3">Latest 15 Google Sheet refresh attempts</p></div>
          </div>
          <span className="rounded-full border border-dark-border bg-dark-bg px-2.5 py-1 text-[10px] font-semibold text-dark-text3">{history.length} recorded</span>
        </div>
        {history.length === 0 ? <div className="px-4 py-10 text-center"><History size={22} className="mx-auto text-dark-text3" /><p className="mt-2 text-xs font-semibold text-dark-text2">No syncs recorded yet</p><p className="mt-1 text-[10px] text-dark-text3">The next automatic or manual refresh will appear here.</p></div> : <div className="overflow-x-auto">
          <ColorableTable id="CustomPageConnections-1"><table className="w-full min-w-[720px] border-collapse text-left">
            <thead className="bg-dark-bg2 text-[10px] font-semibold text-dark-text3"><tr><th className="px-2 py-2.5">Synced at</th><th className="px-2 py-2.5">Result</th><th className="px-2 py-2.5 text-right">Duration</th><th className="px-2 py-2.5 text-right">Rows loaded</th><th className="px-2 py-2.5">Details</th></tr></thead>
            <tbody className="divide-y divide-dark-border/50">{history.map((run, index) => <tr key={run.id} className={index === 0 ? "bg-indigo-500/[0.035]" : ""}>
              <td className="whitespace-nowrap px-2 py-2 text-[11px] font-medium text-dark-text2">{formatUtcTimestamp(run.completed_at)}</td>
              <td className="px-2 py-2"><span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-semibold ${run.status === "success" ? "bg-emerald-500/10 text-emerald-400" : "bg-red-500/10 text-red-400"}`}><span className={`h-1.5 w-1.5 rounded-full ${run.status === "success" ? "bg-emerald-400" : "bg-red-400"}`} />{run.status === "success" ? "Synced" : "Failed"}</span></td>
              <td className="whitespace-nowrap px-2 py-2 text-right text-[11px] tabular-nums text-dark-text2">{formatDuration(run.duration_ms)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-right text-[11px] tabular-nums text-dark-text2">{run.row_count === null ? "—" : run.row_count.toLocaleString()}</td>
              <td className={`px-2 py-2 text-[11px] ${run.status === "success" ? "text-dark-text3" : "text-red-400"}`}>{run.status === "success" ? "All order queues updated" : run.error_message || "Previous data kept."}</td>
            </tr>)}</tbody>
          </table></ColorableTable>
        </div>}
      </section>}
    </div>;
  }
  return <div className="space-y-4">
    {connectedSheets}
    {!allowedKinds && <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="flex items-start gap-3"><div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${sourceType === "database" ? "bg-indigo-500/10" : "bg-emerald-500/10"}`}>{sourceType === "database" ? <Database size={16} className="text-indigo-400" /> : <Sheet size={16} className="text-emerald-400" />}</div><div className="min-w-0"><div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Current page source</div><h3 className="mt-0.5 text-xs font-bold text-dark-text">{sourceType === "database" ? "Application Database" : "Google Sheets"}</h3><p className="mt-1 text-[10px] leading-4 text-dark-text3">{sourceType === "database" ? `${columns.length} database columns. Connections below import records into this database and do not replace it.` : `${uniqueSources.length} live Google Sheet${uniqueSources.length === 1 ? "" : "s"}. Each URL appears once, regardless of its internal tabs.`}</p>{sourceType === "sheet" && <div className="mt-2 flex flex-wrap gap-2">{uniqueSources.map((source, index) => <a key={source.sheet_url} href={source.sheet_url} target="_blank" rel="noopener noreferrer" className="rounded-md border border-dark-border bg-dark-bg px-2 py-1 text-[10px] text-emerald-300 hover:border-emerald-500/30">{`Google Sheet ${index + 1}`}</a>)}</div>}</div></div></div>}
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4"><div className="flex gap-3"><Link2 size={17} className="mt-0.5 text-indigo-400" /><div><h3 className="text-xs font-semibold text-indigo-300">{mode === "sync" ? "Synchronization" : sheetOnly ? "Google Sheet Connections" : "Sheet and REST API Connections"}</h3><p className="mt-1 max-w-2xl text-[11px] text-dark-text3">{mode === "sync" ? "Run enabled sources now and review their latest execution history." : sheetOnly ? "Each Google Sheet URL is connected once with one selected tab." : sourceType === "database" ? "Import records from Google Sheets or REST APIs into the application database." : "Refresh existing Sheet sources or connect a REST API in its own newly created tab."}</p></div></div>{mode === "sync" ? <button type="button" onClick={() => { void load(); onDataChanged(); }} className="btn-primary"><RefreshCw size={12} />Refresh page data</button> : canEdit && <button type="button" onClick={() => sourceType === "sheet" && onAddSheet ? setAddSheetOpen(true) : setDraft(blankDraft(sourceType, availableKinds))} className="btn-primary"><Plus size={12} />{sourceType === "sheet" && onAddSheet ? "Add Google Sheet" : "Add Connection"}</button>}</div>
    {error && <div className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">{error}</div>}
    {loading && !loaded ? <WorkspaceConnectionsSkeleton /> : visibleConnections.length === 0 ? <div className="rounded-xl border border-dashed border-dark-border p-8 text-center"><Database size={24} className="mx-auto mb-2 text-dark-text3" /><div className="text-xs font-semibold">No automatic connections yet</div><p className="mt-1 text-[11px] text-dark-text3">{sourceType === "database" ? "Add a Google Sheet or REST API when this workspace needs an external data source." : "No Sheet refresh connection is configured."}</p></div> : <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{visibleConnections.map(connection => <div key={connection.id} className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
      <div className="flex items-start justify-between gap-3"><div className="flex min-w-0 gap-3"><div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-dark-bg3">{connection.kind === "sheet" ? <Sheet size={16} className="text-emerald-400" /> : connection.kind === "api" ? <Link2 size={16} className="text-indigo-400" /> : <Webhook size={16} className="text-amber-400" />}</div><div className="min-w-0"><div className="truncate text-xs font-bold">{connection.name}</div>{providerFor(connection) && <div className="mt-0.5 text-[9px] font-semibold uppercase text-indigo-300">{providerFor(connection)?.group.replace("_", " ")} · {providerFor(connection)?.label}</div>}<div className="mt-1 text-[10px] text-dark-text3">{connection.kind === "webhook" ? "Receives data instantly" : connection.schedule_minutes ? `Every ${connection.schedule_minutes} minutes` : "Manual sync only"}</div></div></div><span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold ${!connection.enabled ? "bg-slate-500/10 text-slate-400" : connection.last_status === "failed" ? "bg-red-500/10 text-red-400" : "bg-emerald-500/10 text-emerald-400"}`}>{!connection.enabled ? "Paused" : connection.last_status || "Ready"}</span></div>
      {typeof connection.config?.sheet_url === "string" && connection.config.sheet_url.trim() && <a href={connection.config.sheet_url} target="_blank" rel="noopener noreferrer" className="mt-3 flex min-w-0 items-center gap-2 rounded-lg border border-emerald-300/40 bg-emerald-50 px-3 py-2 text-[10px] font-semibold text-emerald-700 transition-colors hover:border-emerald-400 hover:bg-emerald-100 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/15"><Sheet size={12} className="shrink-0" /><span className="min-w-0 flex-1 truncate">Open attached Google Sheet</span><ExternalLink size={11} className="shrink-0" /></a>}
      {connection.config?.provider_id === "shopify.collections" && shopifyCollectionSources.length > 0 && <div className="mt-3 rounded-lg border border-indigo-300/40 bg-indigo-50 px-3 py-2 dark:border-indigo-500/25 dark:bg-indigo-500/10"><div className="mb-1.5 text-[9px] font-bold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">Shopify collection sources</div><div className="flex flex-wrap gap-1.5">{shopifyCollectionSources.map(store => <a key={store.value} href={store.collections_url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[10px] font-semibold text-indigo-700 transition-colors hover:border-indigo-400 hover:bg-indigo-100 dark:border-indigo-500/25 dark:bg-dark-bg2 dark:text-indigo-300 dark:hover:bg-indigo-500/15"><span className="max-w-36 truncate">{store.label || store.value.toUpperCase()}</span><ExternalLink size={10} className="shrink-0" /></a>)}</div></div>}
      {connection.last_error && <div className="mt-3 rounded-lg bg-red-500/10 p-2 text-[10px] text-red-400">{connection.last_error}</div>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-dark-border pt-3"><div className="text-[10px] text-dark-text3">{connection.last_run_at ? `Last run ${formatUtcTimestamp(connection.last_run_at)}` : "Not run yet"}</div><div className="flex flex-wrap gap-1.5">{canEdit && connection.kind !== "webhook" && <button type="button" disabled={Boolean(runningId) || !connection.enabled} onClick={() => void runNow(connection)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 text-[10px] font-bold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"><RefreshCw size={11} aria-hidden="true" />{runningId === connection.id ? "Syncing" : "Run now"}</button>}<button type="button" onClick={() => void toggleRuns(connection.id)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 text-[10px] font-bold text-dark-text2 transition-colors hover:border-slate-400"><History size={11} />History</button>{canEdit && mode === "manage" && <><button type="button" onClick={() => edit(connection)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-violet-300/60 bg-violet-50 px-3 text-[10px] font-bold text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300"><Pencil size={11} />Edit</button><button type="button" onClick={() => setDeleteTarget(connection)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-300/60 bg-red-50 px-3 text-[10px] font-bold text-red-600 transition-colors hover:bg-red-100 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"><Trash2 size={11} />Delete</button></>}</div></div>
      {runs[connection.id] && <div className="mt-3 space-y-2 border-t border-dark-border pt-3">{runs[connection.id].length === 0 ? <div className="text-[10px] text-dark-text3">No runs recorded.</div> : runs[connection.id].slice(0, 10).map(run => <div key={run.id} className="flex items-start justify-between gap-3 rounded-lg bg-dark-bg px-3 py-2 text-[10px]"><div><span className={run.status === "success" ? "text-emerald-400" : "text-red-400"}>{run.status}</span><span className="ml-2 text-dark-text3">{run.trigger_type} · read {run.rows_read}, added {run.rows_inserted}, updated {run.rows_updated}, skipped {run.rows_skipped}</span>{run.error_message && <div className="mt-1 text-red-400">{run.error_message}</div>}</div><span className="whitespace-nowrap text-dark-text3">{formatUtcTimestamp(run.started_at)}</span></div>)}</div>}
    </div>)}</div>}

    {canEdit && addSheetOpen && <><div className="fixed inset-y-0 z-[90] bg-slate-950/65 backdrop-blur-sm" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !saving && setAddSheetOpen(false)} /><div className="fixed inset-y-0 z-[91] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !saving && setAddSheetOpen(false)}><div className="w-full max-w-xl overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={event => event.stopPropagation()}><div className="flex items-center justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">Google Sheets</div><h2 className="mt-1 text-xs font-bold">Add another Google Sheet</h2></div><button type="button" disabled={saving} onClick={() => setAddSheetOpen(false)} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3"><X size={18} /></button></div><div className="space-y-4 p-5"><label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Google Sheet URL</span><div className="flex gap-2"><input type="url" value={newSheetUrl} onChange={event => { setNewSheetUrl(event.target.value); setNewSheetTabs([]); }} className="input-field h-10 min-w-0 flex-1" placeholder="https://docs.google.com/spreadsheets/d/..." /><button type="button" disabled={loadingSheetTabs || !newSheetUrl.trim()} onClick={() => void discoverSheetTabs()} className="btn-secondary h-10 shrink-0"><RefreshCw size={12} aria-hidden="true" />{loadingSheetTabs ? "Loading" : "Load tabs"}</button></div></label>{newSheetTabs.length > 0 && <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3"><div className="text-[11px] font-semibold text-emerald-300">{newSheetTabs.length} internal tab{newSheetTabs.length === 1 ? "" : "s"} found</div><div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">{newSheetTabs.map(tab => <span key={tab} className="rounded-md border border-dark-border bg-dark-bg px-2 py-1 text-[10px] text-dark-text2">{tab}</span>)}</div><p className="mt-2 text-[10px] leading-4 text-dark-text3">All tabs remain available to the page, but this spreadsheet appears only once in Connection. Use Customize to control which page tabs are visible.</p></div>}</div><div className="flex justify-end gap-2 border-t border-dark-border px-5 py-4"><button type="button" disabled={saving} onClick={() => setAddSheetOpen(false)} className="btn-secondary">Cancel</button><button type="button" disabled={saving || !newSheetUrl.trim() || !newSheetTabs.length} onClick={() => void addGoogleSheet()} className="btn-primary"><Plus size={12} />{saving ? "Adding..." : "Add Google Sheet"}</button></div></div></div></>}

    {canEdit && draft && <><div className="fixed inset-y-0 z-[90] bg-slate-950/65 backdrop-blur-sm" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} /><div className="fixed inset-y-0 z-[91] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}><div className="flex max-h-[calc(100vh-48px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
      <div className="flex items-center justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Simple setup</div><h2 className="mt-1 text-xs font-bold">{draft.id ? "Edit" : "Add"} Data Connection</h2></div><button type="button" disabled={saving} onClick={() => setDraft(null)} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3"><X size={18} /></button></div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {!draft.id && <div className={`grid gap-2 ${availableKinds.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>{availableKinds.map(kind => <button key={kind} type="button" onClick={() => updateKind(kind)} className={`rounded-xl border p-3 text-left transition-colors ${draft.kind === kind ? "border-indigo-500 bg-indigo-500/10" : "border-dark-border hover:border-indigo-500/40"}`}><div className="text-xs font-bold capitalize">{kind === "sheet" ? "Google Sheet" : "REST API"}</div><div className="mt-1 text-[10px] text-dark-text3">{kind === "sheet" ? "Scheduled Sheet sync" : sourceType === "sheet" ? "Create a new tab from API data" : "Pull JSON data"}</div></button>)}</div>}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Connection name</span><input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} className="input-field h-10 w-full" /></label>{draft.kind !== "webhook" && <label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Automatic sync</span><select value={draft.schedule_minutes} onChange={event => setDraft({ ...draft, schedule_minutes: Number(event.target.value) })} className="input-field h-10 w-full"><option value={0}>Manual only</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={1440}>Every day</option></select></label>}</div>
        {draft.kind === "sheet" && sourceType === "database" && <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><label className="md:col-span-2"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Google Sheet URL</span><input type="url" value={draft.config.sheet_url || ""} onChange={event => setDraft({ ...draft, config: { ...draft.config, sheet_url: event.target.value } })} className="input-field h-10 w-full" placeholder="https://docs.google.com/spreadsheets/d/..." /></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Sheet tab</span><input value={draft.config.tab_name || "Sheet1"} onChange={event => setDraft({ ...draft, config: { ...draft.config, tab_name: event.target.value } })} className="input-field h-10 w-full" /></label></div>}
        {draft.kind === "sheet" && sourceType === "sheet" && <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3 text-[11px] text-dark-text2">This refreshes all {uniqueSources.length} Google Sheet{uniqueSources.length === 1 ? "" : "s"} already configured on this page.</div>}
        {draft.kind === "api" && sourceType === "database" && <label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">API source</span><select value={draft.config.provider_id || ""} disabled={Boolean(draft.id && draft.config.provider_id)} onChange={event => { const provider = catalog?.providers.find(item => item.id === event.target.value); setDraft({ ...draft, name: provider ? `${provider.group === "google_sheets" ? "Google Sheets" : provider.group.toUpperCase()} · ${provider.label}` : "API import", unique_key: provider?.unique_key || "", sync_mode: "upsert", config: { ...draft.config, provider_id: event.target.value, store: draft.config.store || catalog?.stores[0]?.value || "tdo" } }); }} className="input-field h-10 w-full disabled:opacity-70"><option value="">Custom REST API</option>{catalog?.providers.map(provider => <option key={provider.id} value={provider.id}>{provider.group === "google_sheets" ? "Google Sheets" : provider.group.toUpperCase()} · {provider.label}</option>)}</select></label>}
        {draft.kind === "api" && draft.config.provider_id && <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-4"><div className="text-xs font-semibold text-indigo-300">{providerFor(draft)?.label}</div><p className="mt-1 text-[10px] text-dark-text3">{providerFor(draft)?.description}</p><label className="mt-3 block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Connected store</span><select value={draft.config.store || "tdo"} onChange={event => setDraft({ ...draft, config: { ...draft.config, store: event.target.value } })} className="input-field h-10 w-full">{catalog?.stores.map(store => <option key={store.value} value={store.value}>{store.label} ({store.value.toUpperCase()})</option>)}</select></label></div>}
        {draft.kind === "api" && !draft.config.provider_id && <div className="space-y-4"><label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">API URL</span><input type="url" value={draft.config.url || ""} onChange={event => setDraft({ ...draft, config: { ...draft.config, url: event.target.value } })} className="input-field h-10 w-full" placeholder="https://api.example.com/customers" /></label><div className="grid grid-cols-1 gap-4 md:grid-cols-3"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Records path</span><input value={draft.config.records_path || ""} onChange={event => setDraft({ ...draft, config: { ...draft.config, records_path: event.target.value } })} className="input-field h-10 w-full" placeholder="data.items (or blank)" /></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Authentication</span><select value={draft.config.auth_type || "none"} onChange={event => setDraft({ ...draft, config: { ...draft.config, auth_type: event.target.value } })} className="input-field h-10 w-full"><option value="none">None</option><option value="bearer">Bearer token</option><option value="api_key">API key</option></select></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Requests per minute</span><input type="number" min={1} max={600} value={draft.config.requests_per_minute || 60} onChange={event => setDraft({ ...draft, config: { ...draft.config, requests_per_minute: Number(event.target.value) } })} className="input-field h-10 w-full" /></label></div>{draft.config.auth_type !== "none" && <div className="grid grid-cols-1 gap-4 md:grid-cols-2">{draft.config.auth_type === "api_key" && <label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">API key header</span><input value={draft.config.api_key_header || "X-API-Key"} onChange={event => setDraft({ ...draft, config: { ...draft.config, api_key_header: event.target.value } })} className="input-field h-10 w-full" /></label>}<label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">{draft.config.auth_type === "bearer" ? "Bearer token" : "API key"}</span><input type="password" value={draft.secret} onChange={event => setDraft({ ...draft, secret: event.target.value })} className="input-field h-10 w-full" placeholder={draft.id ? "Leave blank to keep saved value" : "Paste credential"} /></label></div>}</div>}
        {draft.kind === "api" && !draft.config.provider_id && <div className="grid grid-cols-1 gap-4 md:grid-cols-3"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Pagination</span><select value={draft.config.pagination_mode || "none"} onChange={event => setDraft({ ...draft, config: { ...draft.config, pagination_mode: event.target.value } })} className="input-field h-10 w-full"><option value="none">Single response</option><option value="page">Page numbers</option></select></label>{draft.config.pagination_mode === "page" && <><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Page parameter</span><input value={draft.config.page_parameter || "page"} onChange={event => setDraft({ ...draft, config: { ...draft.config, page_parameter: event.target.value } })} className="input-field h-10 w-full" /></label><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Maximum pages</span><input type="number" min={1} max={100} value={draft.config.max_pages || 10} onChange={event => setDraft({ ...draft, config: { ...draft.config, max_pages: Number(event.target.value) } })} className="input-field h-10 w-full" /></label></>}</div>}
        {draft.kind === "api" && sourceType === "sheet" && <label className="block"><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">New tab name</span><input disabled={Boolean(draft.config.target_source_id)} value={draft.config.new_tab_name || ""} onChange={event => setDraft({ ...draft, config: { ...draft.config, new_tab_name: event.target.value } })} className="input-field h-10 w-full disabled:cursor-not-allowed disabled:opacity-65" placeholder="e.g. API Customers" /><span className="mt-1 block text-[10px] text-dark-text3">{draft.config.target_source_id ? "This connection already owns this Sheet tab. You can edit its API and sync settings above." : "A new Google Sheet tab will be created for this connection. API fields become its columns automatically."}</span></label>}
        {draft.kind === "webhook" && <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[11px] text-dark-text2">After saving, you will receive a webhook URL and secret once. The sending app must include the secret in <code>X-Webhook-Secret</code> and should send a unique <code>X-Event-ID</code>.</div>}
        {sourceType === "database" && !draft.config.provider_id && <><div className="grid grid-cols-1 gap-4 md:grid-cols-2"><label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Save behavior</span><select value={draft.sync_mode} onChange={event => setDraft({ ...draft, sync_mode: event.target.value as Draft["sync_mode"] })} className="input-field h-10 w-full"><option value="append">Add new rows, skip exact duplicates</option><option value="upsert">Update matching rows, add new rows</option></select></label>{draft.sync_mode === "upsert" && <label><span className="mb-1 block text-[10px] font-semibold uppercase text-dark-text3">Unique column</span><select value={draft.unique_key} onChange={event => setDraft({ ...draft, unique_key: event.target.value })} className="input-field h-10 w-full"><option value="">Select column</option>{columns.map(column => <option key={column.name} value={column.name}>{column.name}</option>)}</select></label>}</div><div><div className="mb-2 text-[10px] font-semibold uppercase text-dark-text3">Match incoming fields</div><p className="mb-3 text-[10px] text-dark-text3">Leave blank when names already match. For API or webhook nested values, use dots such as <code>customer.email</code>.</p><div className="grid grid-cols-1 gap-3 md:grid-cols-2">{columns.map(column => <label key={column.name}><span className="mb-1 block text-[10px] text-dark-text3">{column.name}</span><input value={draft.config.mapping?.[column.name] || ""} onChange={event => setDraft({ ...draft, config: { ...draft.config, mapping: { ...(draft.config.mapping || {}), [column.name]: event.target.value } } })} className="input-field h-9 w-full" placeholder={column.name} /></label>)}</div></div></>}
        <label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} className="accent-indigo-500" />Connection is active</label>
      </div>
      <div className="flex justify-end gap-3 border-t border-dark-border px-5 py-4"><button type="button" disabled={saving} onClick={() => setDraft(null)} className="btn-secondary">Cancel</button><button type="button" disabled={saving || !draft.name.trim() || (draft.kind === "api" && sourceType === "sheet" && !String(draft.config.new_tab_name || "").trim())} onClick={() => void save()} className="btn-primary"><Save size={12} />{saving ? "Saving..." : "Save Connection"}</button></div>
    </div></div></>}

    {revealedWebhook && <><div className="fixed inset-y-0 z-[94] bg-slate-950/70" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} /><div className="fixed inset-y-0 z-[95] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}><div className="w-full max-w-2xl rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl"><h2 className="text-xs font-bold">Webhook is ready</h2><p className="mt-1 text-[11px] text-amber-300">Copy the secret now. For security, it will not be shown again.</p><div className="mt-4 space-y-3">{[["Webhook URL", revealedWebhook.url], ["X-Webhook-Secret", revealedWebhook.secret]].map(([label, value]) => <div key={label}><div className="mb-1 text-[10px] uppercase text-dark-text3">{label}</div><div className="flex gap-2"><input readOnly value={value} className="input-field h-10 min-w-0 flex-1 font-mono text-xs" /><button type="button" onClick={() => void navigator.clipboard.writeText(value)} className="btn-secondary">Copy</button></div></div>)}</div><div className="mt-5 flex justify-end"><button type="button" onClick={() => setRevealedWebhook(null)} className="btn-primary">I saved it</button></div></div></div></>}
    {canEdit && deleteTarget && <><div className="fixed inset-y-0 z-[96] bg-slate-950/65 backdrop-blur-sm" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !deleting && setDeleteTarget(null)} /><div className="fixed inset-y-0 z-[97] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !deleting && setDeleteTarget(null)}><div role="alertdialog" aria-modal="true" aria-labelledby="delete-connection-title" className="w-full max-w-md overflow-hidden rounded-2xl border border-red-200 bg-white shadow-2xl dark:border-red-500/25 dark:bg-dark-bg2" onMouseDown={event => event.stopPropagation()}><div className="flex gap-3 p-5"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-300"><AlertTriangle size={19} /></span><div className="min-w-0"><h2 id="delete-connection-title" className="text-xs font-bold text-slate-900 dark:text-dark-text">Delete this connection?</h2><p className="mt-1 text-[11px] leading-5 text-slate-500 dark:text-dark-text3"><span className="font-semibold text-slate-700 dark:text-dark-text2">{deleteTarget.name}</span> will stop syncing. Existing table data will remain.</p></div></div><div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-4 dark:border-dark-border dark:bg-dark-bg3/50"><button type="button" disabled={deleting} onClick={() => setDeleteTarget(null)} className="btn-secondary">Cancel</button><button type="button" disabled={deleting} onClick={() => void remove()} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-bold text-white shadow-sm transition-colors hover:bg-red-700 disabled:opacity-50"><Trash2 size={12} />{deleting ? "Deleting..." : "Delete connection"}</button></div></div></div></>}
  </div>;
}
