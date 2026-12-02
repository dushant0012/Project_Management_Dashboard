import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { Database, Loader2, Plus, RefreshCw, Sheet, Trash2, X } from "lucide-react";
import { api } from "../../lib/api";

type DraftColumn = { id: string; name: string };
type DiscoveredTab = { title: string; headers: string[]; empty?: boolean };
type SheetConnection = { id: string; name: string; sheet_url: string };

const newColumn = (): DraftColumn => ({ id: crypto.randomUUID(), name: "" });

export function AddShippingTabModal({ open, connections, onClose, onCreated }: {
  open: boolean; connections: SheetConnection[]; onClose: () => void; onCreated: (tabKey: string, label?: string) => void | Promise<void>;
}) {
  const [connectionId, setConnectionId] = useState("");
  const [source, setSource] = useState<"existing" | "new" | "database">("existing");
  const [name, setName] = useState("");
  const [existingTitle, setExistingTitle] = useState("");
  const [tabs, setTabs] = useState<DiscoveredTab[]>([]);
  const [columns, setColumns] = useState<DraftColumn[]>([{ id: "name", name: "Name" }]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selectedConnection = connections.find(item => item.id === connectionId) || connections[0];

  const discover = async () => {
    if (!selectedConnection?.sheet_url) return;
    setLoading(true); setError("");
    try {
      const result = await api.shippingCostControl.discoverConnection(selectedConnection.sheet_url);
      setTabs(result.tabs);
      setExistingTitle(current => result.tabs.some(tab => tab.title === current) ? current : (result.tabs[0]?.title || ""));
    } catch (requestError: any) { setError(requestError?.message || "Could not fetch worksheets."); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    if (!open) return;
    setConnectionId(current => connections.some(item => item.id === current) ? current : (connections[0]?.id || "")); setSource("existing"); setName(""); setError("");
    void discover();
  }, [open, connectionId, connections.length]);

  if (!open) return null;
  const save = async () => {
    if (source === "database") {
      const label = name.trim() || "Database";
      setSaving(true); setError("");
      try { await onCreated("database", label); onClose(); }
      catch (requestError: any) { setError(requestError?.message || "Could not create the database tab."); }
      finally { setSaving(false); }
      return;
    }
    const displayName = name.trim() || (source === "existing" ? existingTitle : "");
    if (!displayName || (source === "existing" && !existingTitle)) return;
    const headers = columns.map(column => column.name.trim()).filter(Boolean);
    if (source === "new" && !headers.length) { setError("Add at least one column."); return; }
    setSaving(true); setError("");
    try {
      const result = await api.shippingCostControl.createTab({ connection_id: selectedConnection?.id, name: displayName, source, existing_title: existingTitle, columns: headers });
      await onCreated(`${result.id || selectedConnection?.id}:${result.tab.title}`);
      onClose();
    } catch (requestError: any) { setError(requestError?.message || "Could not add the tab."); }
    finally { setSaving(false); }
  };

  // Portalled to <body>: inside the page it sat under the sticky header and the side panels stayed undimmed (tester BUG-187).
  return createPortal(<div className="theme-overlay fixed inset-0 z-[10050] flex items-center justify-center p-4" onMouseDown={onClose}>
    <div role="dialog" aria-modal="true" className="flex max-h-[calc(100vh-32px)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={event => event.stopPropagation()}>
      <div className="flex items-start justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-bold uppercase tracking-wider text-dark-accent">Shipping Cost Control</div><h2 className="mt-1 text-xs font-bold">Add dashboard tab</h2><p className="mt-1 text-xs text-dark-text3">Link a worksheet, create a Sheet tab, or add a database workspace.</p></div><button type="button" onClick={onClose} className="rounded-lg p-2 text-dark-text3 hover:text-rose-400"><X size={18} /></button></div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {error && <div role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-400">{error}</div>}
        {source !== "database" && <label className="block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Google Sheet connection</span><select value={connectionId} onChange={event => setConnectionId(event.target.value)} className="input-field h-10 w-full"><option value="">Select a connected spreadsheet…</option>{connections.map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}</select></label>}
        <div className="grid gap-3 sm:grid-cols-3">{(["existing", "new", "database"] as const).map(option => <button key={option} type="button" onClick={() => { setSource(option); if (option === "database" && !name.trim()) setName("Database"); }} className={`rounded-xl border p-4 text-left transition-colors ${source === option ? "border-indigo-500 bg-indigo-500/10" : "border-dark-border bg-dark-bg hover:bg-dark-bg3"}`}><div className="flex items-center gap-2 text-xs font-bold">{option === "database" ? <Database size={16} /> : <Sheet size={16} />}{option === "existing" ? "Existing worksheet" : option === "new" ? "New worksheet" : "Database table"}</div><p className="mt-1 text-[10px] text-dark-text3">{option === "existing" ? "Link a tab already in Google Sheets." : option === "new" ? "Create a new worksheet and columns." : "Create an application-database workspace."}</p></button>)}</div>
        {source === "existing" ? <section className="space-y-3"><div className="flex items-center justify-between"><label className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">Worksheet</label><button type="button" disabled={loading} onClick={() => void discover()} className="btn-secondary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap"><RefreshCw size={12} className={loading ? "animate-spin" : ""} />Refresh</button></div><select value={existingTitle} onChange={event => { setExistingTitle(event.target.value); if (!name) setName(event.target.value); }} className="input-field h-10 w-full"><option value="">Select a worksheet…</option>{tabs.map(tab => <option key={tab.title} value={tab.title}>{tab.title}{tab.empty || !tab.headers.length ? " (empty)" : ` · ${tab.headers.length} columns`}</option>)}</select></section> : source === "new" ? <section className="space-y-3"><label className="block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Worksheet name</span><input autoFocus value={name} onChange={event => setName(event.target.value)} maxLength={100} placeholder="e.g. Shipping Follow-ups" className="input-field h-10 w-full" /></label><div className="flex items-center justify-between"><div><h3 className="text-xs font-bold">Initial columns</h3><p className="text-[10px] text-dark-text3">These headers are written to row 1 of the new worksheet.</p></div><button type="button" onClick={() => setColumns(current => [...current, newColumn()])} className="btn-secondary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap"><Plus size={12} />Column</button></div><div className="space-y-2">{columns.map((column, index) => <div key={column.id} className="flex items-center gap-2 rounded-lg border border-dark-border bg-dark-bg p-2"><span className="w-5 text-center text-[10px] text-dark-text3">{index + 1}</span><input value={column.name} onChange={event => setColumns(current => current.map(item => item.id === column.id ? { ...item, name: event.target.value } : item))} placeholder="Column name" className="input-field h-9 min-w-0 flex-1" /><button type="button" disabled={columns.length === 1} onClick={() => setColumns(current => current.filter(item => item.id !== column.id))} className="rounded-lg p-2 text-dark-text3 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30"><Trash2 size={14} /></button></div>)}</div></section> : <label className="block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Dashboard tab name</span><input autoFocus value={name} onChange={event => setName(event.target.value)} maxLength={100} placeholder="Database" className="input-field h-10 w-full" /></label>}
        {source === "existing" && <label className="block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-dark-text3">Dashboard tab name</span><input value={name} onChange={event => setName(event.target.value)} maxLength={100} placeholder={existingTitle || "Display name"} className="input-field h-10 w-full" /></label>}
      </div>
      <div className="flex justify-end gap-2 border-t border-dark-border px-5 py-4"><button type="button" disabled={saving} onClick={onClose} className="btn-secondary">Cancel</button><button type="button" disabled={saving || !(name.trim() || (source === "existing" && existingTitle))} onClick={() => void save()} className="btn-primary">{saving ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}{saving ? "Adding…" : "Add tab"}</button></div>
    </div>
  </div>, document.body);
}
