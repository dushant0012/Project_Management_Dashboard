import { useEffect, useState } from "react";
import { ExternalLink, Plus, RefreshCw, Save, Sheet, Trash2 } from "lucide-react";
import { api } from "../../lib/api";

export type SavedSheetTab = { title: string; label: string; enabled: boolean; show_as_tab: boolean };
export type DashboardSheetConnection = { id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: SavedSheetTab[] };
export type DiscoveredSheetTab = { title: string; label?: string; enabled?: boolean; show_as_tab?: boolean; headers?: string[]; empty?: boolean };
export type SheetConnectionManagerClient = {
  getConnections: () => Promise<{ connections: DashboardSheetConnection[]; can_manage: boolean }>;
  discoverConnection: (sheetUrl: string) => Promise<{ spreadsheet_id: string; sheet_url: string; tabs: DiscoveredSheetTab[] }>;
  saveConnection: (payload: { connection_id?: string; name: string; sheet_url: string; tabs: SavedSheetTab[] }) => Promise<{ id: string; connections: DashboardSheetConnection[] }>;
  deleteConnection: (connectionId: string) => Promise<unknown>;
};
type Connection = DashboardSheetConnection;
type DiscoveredTab = DiscoveredSheetTab;
type Editor = { connectionId: string; name: string; sheetUrl: string; tabs: DiscoveredTab[] };

const editorFrom = (connection?: Connection): Editor => ({ connectionId: connection?.id || "", name: connection?.name || "", sheetUrl: connection?.sheet_url || "", tabs: (connection?.tabs || []).map(tab => ({ ...tab })) });
const sheetId = (value: string) => value.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/)?.[1] || value.trim();

export type ConnectionRefreshExpectation = { connectionId: string; visibleTabTitles: string[] };

export function DashboardSheetConnectionManager({ client, fallbackSheetUrl = "", onChanged = () => undefined }: { client: SheetConnectionManagerClient; fallbackSheetUrl?: string; onChanged?: (expectation?: ConnectionRefreshExpectation) => void | Promise<void> }) {
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [editor, setEditor] = useState<Editor>(() => ({ ...editorFrom(), sheetUrl: fallbackSheetUrl }));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    const result = await client.getConnections();
    const items = result.connections || [];
    setCanManage(result.can_manage); setConnections(items); setEditor(editorFrom(items[0]));
  };
  useEffect(() => { load().catch(reason => {
    const isEmptyNotFound = reason?.status === 404 && String(reason?.message || "").trim().toLowerCase() === "not found";
    if (!isEmptyNotFound) setError(reason?.message || "Could not load connection settings.");
  }).finally(() => setLoading(false)); }, []);

  const duplicateConnection = (spreadsheetId: string) => connections.find(item => item.spreadsheet_id === spreadsheetId && item.id !== editor.connectionId);
  const discover = async () => {
    if (!editor.sheetUrl.trim()) return;
    const localDuplicate = duplicateConnection(sheetId(editor.sheetUrl));
    if (localDuplicate) { setError(`This Google Sheet is already connected as “${localDuplicate.name}”.`); setMessage(""); return; }
    setTesting(true); setError(""); setMessage("");
    try {
      const result = await client.discoverConnection(editor.sheetUrl);
      const duplicate = duplicateConnection(result.spreadsheet_id);
      if (duplicate) { setEditor(current => ({ ...current, tabs: [] })); setError(`This Google Sheet is already connected as “${duplicate.name}”.`); return; }
      const prior = new Map(editor.tabs.map(tab => [tab.title, tab]));
      setEditor(current => ({ ...current, sheetUrl: result.sheet_url, tabs: result.tabs.map(tab => ({ ...tab, label: prior.get(tab.title)?.label || tab.title, enabled: prior.get(tab.title)?.enabled ?? true, show_as_tab: prior.get(tab.title)?.show_as_tab ?? true })) }));
      setMessage(`${result.tabs.length} worksheet${result.tabs.length === 1 ? "" : "s"} found. Select the worksheets to show as dashboard tabs.`);
    } catch (reason: any) { setError(reason?.message || "Could not read that Google Sheet."); }
    finally { setTesting(false); }
  };
  const save = async () => {
    if (!editor.name.trim() || !editor.sheetUrl.trim() || !editor.tabs.length) return;
    const duplicate = duplicateConnection(sheetId(editor.sheetUrl));
    if (duplicate) { setError(`This Google Sheet is already connected as “${duplicate.name}”.`); return; }
    setSaving(true); setError(""); setMessage("");
    try {
      const result = await client.saveConnection({ connection_id: editor.connectionId, name: editor.name.trim(), sheet_url: editor.sheetUrl, tabs: editor.tabs.map(({ title, enabled, show_as_tab }) => ({ title, label: title, enabled: Boolean(enabled), show_as_tab: Boolean(show_as_tab) })) });
      const items = result.connections || [];
      const activeConnection = items.find(item => item.is_default);
      if (!activeConnection || activeConnection.id !== result.id) throw new Error("The Sheet was saved, but the server did not activate it as the default connection.");
      setConnections(items); setEditor(editorFrom(activeConnection));
      await onChanged({ connectionId: activeConnection.id, visibleTabTitles: activeConnection.tabs.filter(tab => tab.enabled && tab.show_as_tab).map(tab => tab.title) });
      setMessage("Google Sheet connection saved as default. Only its selected worksheet tabs are now shown on the dashboard.");
    } catch (reason: any) { setError(reason?.message || "Could not save the Sheet connection."); }
    finally { setSaving(false); }
  };
  const remove = async (connection: Connection) => {
    if (!window.confirm(`Remove the “${connection.name}” connection? The Google Sheet itself will not be deleted.`)) return;
    setSaving(true); setError("");
    try { await client.deleteConnection(connection.id); await load(); setMessage("Connection removed."); onChanged(); }
    catch (reason: any) { setError(reason?.message || "Could not remove the connection."); }
    finally { setSaving(false); }
  };
  const selectConnection = (connection?: Connection) => { setEditor(editorFrom(connection)); setError(""); setMessage(""); };

  if (loading) return <div className="card text-xs text-dark-text3">Loading connection settings…</div>;
  const selectedConnection = connections.find(item => item.id === editor.connectionId);
  return <div className="max-w-6xl space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-accent/25 bg-dark-accent/5 px-4 py-3"><div className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-dark-accent/10 text-dark-accent"><Sheet size={17} /></span><div><h2 className="text-xs font-semibold">Google Sheet connections</h2><p className="text-[10px] text-dark-text3">Connect spreadsheets and select which worksheets appear in this dashboard.</p></div></div>{canManage && <button type="button" onClick={() => selectConnection()} className="btn-primary h-9"><Plus size={13} />Add Sheet</button>}</div>
    {error && <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">{error}</div>}
    {message && <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">{message}</div>}
    <div className="grid gap-3 lg:grid-cols-[260px_1fr]">
      <aside className="rounded-xl border border-dark-border bg-dark-bg p-2"><div className="px-2 py-1.5 text-[9px] font-bold uppercase tracking-wider text-dark-text3">Connected sheets</div><div className="space-y-1">{connections.map(connection => <button key={connection.id} type="button" onClick={() => selectConnection(connection)} className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${editor.connectionId === connection.id ? "border-indigo-500 bg-indigo-500/10" : "border-transparent hover:bg-dark-bg2"}`}><Sheet size={14} className="shrink-0 text-indigo-400" /><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{connection.name}</span><span className="block text-[9px] text-dark-text3">{connection.tabs.filter(tab => tab.enabled && tab.show_as_tab).length} visible tabs</span></span>{connection.is_default && <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[8px] font-bold text-indigo-400">DEFAULT</span>}</button>)}{!connections.length && <p className="py-6 text-center text-xs text-dark-text3">No connected Sheets.</p>}</div></aside>
      <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg"><div className="flex items-center justify-between border-b border-dark-border px-4 py-3"><div><h3 className="text-xs font-semibold">{editor.connectionId ? "Edit connection" : "New Google Sheet"}</h3><p className="text-[9px] text-dark-text3">Saving makes this the default Sheet. Only its selected worksheet tabs will appear on the dashboard.</p></div>{editor.connectionId && <div className="flex gap-1"><a href={editor.sheetUrl} target="_blank" rel="noreferrer" title="Open Google Sheet" className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-indigo-400"><ExternalLink size={14} /></a>{canManage && !selectedConnection?.is_default && <button type="button" onClick={() => selectedConnection && void remove(selectedConnection)} title="Remove connection" className="rounded-lg p-2 text-dark-text3 hover:bg-red-500/10 hover:text-red-400"><Trash2 size={14} /></button>}</div>}</div>
        {canManage ? <div className="space-y-3 p-4"><div className="grid items-end gap-2 md:grid-cols-[180px_1fr_auto]"><label><span className="mb-1 block text-[9px] font-bold uppercase text-dark-text3">Name</span><input value={editor.name} onChange={event => setEditor(current => ({ ...current, name: event.target.value }))} placeholder="Vendor shipping" className="input-field h-9 w-full" /></label><label><span className="mb-1 block text-[9px] font-bold uppercase text-dark-text3">Google Sheet URL</span><input type="url" value={editor.sheetUrl} onChange={event => { setEditor(current => ({ ...current, sheetUrl: event.target.value, tabs: [] })); setError(""); }} placeholder="Paste Google Sheet URL" className="input-field h-9 w-full" /></label><button type="button" disabled={testing || !editor.sheetUrl.trim()} onClick={() => void discover()} className="btn-secondary h-9 whitespace-nowrap inline-flex items-center gap-1.5"><RefreshCw size={12} className={testing ? "animate-spin" : ""} />{testing ? "Checking…" : "Discover"}</button></div>
          {editor.tabs.length > 0 && <div className="overflow-hidden rounded-lg border border-dark-border"><div className="grid grid-cols-[1fr_72px_88px] border-b border-dark-border bg-dark-bg2 px-3 py-2 text-[8px] font-bold uppercase tracking-wider text-dark-text3"><span>Worksheet</span><span className="text-center">Use</span><span className="text-center">Show tab</span></div><div className="max-h-60 overflow-y-auto">{editor.tabs.map(tab => <div key={tab.title} className="grid grid-cols-[1fr_72px_88px] items-center border-b border-dark-border px-3 py-2 last:border-0"><span className="min-w-0 truncate text-xs font-medium">{tab.title}</span><label className="flex justify-center"><input type="checkbox" checked={tab.enabled} onChange={event => setEditor(current => ({ ...current, tabs: current.tabs.map(item => item.title === tab.title ? { ...item, enabled: event.target.checked, show_as_tab: event.target.checked && item.show_as_tab } : item) }))} /></label><label className="flex justify-center"><input type="checkbox" disabled={!tab.enabled} checked={tab.show_as_tab} onChange={event => setEditor(current => ({ ...current, tabs: current.tabs.map(item => item.title === tab.title ? { ...item, show_as_tab: event.target.checked } : item) }))} /></label></div>)}</div></div>}
          <div className="flex items-center justify-between gap-3"><span className="text-[9px] text-dark-text3">{editor.tabs.length ? `${editor.tabs.filter(tab => tab.enabled && tab.show_as_tab).length} dashboard tabs selected` : "Discover the URL to select worksheets."}</span><button type="button" disabled={saving || testing || !editor.name.trim() || !editor.sheetUrl.trim() || !editor.tabs.length} onClick={() => void save()} className="btn-primary h-9"><Save size={12} />{saving ? "Saving…" : "Save"}</button></div></div> : <p className="p-4 text-xs text-dark-text3">Only an administrator can change connections.</p>}
      </section>
    </div>
  </div>;
}

const shippingConnectionClient: SheetConnectionManagerClient = {
  getConnections: api.shippingCostControl.getConnection,
  discoverConnection: api.shippingCostControl.discoverConnection,
  saveConnection: api.shippingCostControl.saveConnection,
  deleteConnection: api.shippingCostControl.deleteConnection,
};

const dashboardConnectionClients = new Map<string, SheetConnectionManagerClient>();

export function getDashboardSheetConnectionClient(dashboardId: string): SheetConnectionManagerClient {
  const existing = dashboardConnectionClients.get(dashboardId);
  if (existing) return existing;
  const client: SheetConnectionManagerClient = {
    getConnections: () => api.dashboardSheetConnections.get(dashboardId),
    discoverConnection: (sheetUrl) => api.dashboardSheetConnections.discover(dashboardId, sheetUrl),
    saveConnection: (payload) => api.dashboardSheetConnections.save(dashboardId, payload),
    deleteConnection: (connectionId) => api.dashboardSheetConnections.delete(dashboardId, connectionId),
  };
  dashboardConnectionClients.set(dashboardId, client);
  return client;
}

export function getShippingSheetConnectionClient(): SheetConnectionManagerClient {
  return shippingConnectionClient;
}

export function ShippingConnectionManager({ fallbackSheetUrl, spreadsheetId: _spreadsheetId, onChanged }: { fallbackSheetUrl: string; spreadsheetId: string; onChanged: (expectation?: ConnectionRefreshExpectation) => void | Promise<void> }) {
  return <DashboardSheetConnectionManager client={shippingConnectionClient} fallbackSheetUrl={fallbackSheetUrl} onChanged={onChanged} />;
}
