/*
 * Audit · Connection — same layout as the other dashboards' Connections tab:
 * a diagnostics banner, one card per source (Google Sheet, Database), then the
 * shared sheet picker. "Sync now" pulls the connected sheet into app.db by ID;
 * the team's own fields (status, owner, dates, tags, subtasks) are never touched.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Database, ExternalLink, FileText, RefreshCw, Shield } from "lucide-react";
import { request } from "../../lib/api";
import { DashboardSheetConnectionManager, getDashboardSheetConnectionClient } from "../shipping-cost-control/ShippingConnectionManager";

type Run = { ok: number; read_rows: number; added: number; updated: number; unchanged: number; skipped: number; message: string; sheet_url: string | null; tab: string | null; actor: string | null; created_at: string };
type Status = { last_run: Run | null; db_rows: number; db_updated_at: string | null; revision: number; foreign?: { count: number; examples: string[] } };
type Conn = { sheet_url: string; tabs: { title: string; enabled: boolean }[]; is_default: boolean };

const client = getDashboardSheetConnectionClient("audit");
const when = (sql: string | null) => (sql ? new Date(sql.replace(" ", "T") + "Z").toLocaleString() : "—");

function Card({ icon, title, sub, live, desc, used, children }: { icon: ReactNode; title: string; sub: string; live: boolean; desc: string; used: string[]; children: ReactNode }) {
  return (
    <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
      <div className="flex items-center justify-between mb-4 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center shrink-0">{icon}</div>
          <div className="min-w-0"><h4 className="text-xs font-bold text-dark-text">{title}</h4><p className="text-[9px] text-dark-text3">{sub}</p></div>
        </div>
        <div className={`flex items-center gap-1 border text-[9px] px-2 py-0.5 rounded-full font-bold shrink-0 ${live ? "bg-indigo-500/10 text-indigo-400 border-indigo-500/20" : "bg-amber-500/10 text-amber-400 border-amber-500/20"}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${live ? "bg-indigo-400 animate-pulse" : "bg-amber-400"}`} />{live ? "Connected" : "Not connected"}
        </div>
      </div>
      <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">{desc}</p>
      <div className="mb-4">
        <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
        <div className="flex flex-wrap gap-1.5">{used.map((u) => <span key={u} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{u}</span>)}</div>
      </div>
      <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">{children}</div>
    </div>
  );
}

const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex justify-between items-center gap-3"><span className="text-dark-text3">{k}:</span><span className="text-dark-text2 font-semibold text-right break-all">{children}</span></div>
);

export function AuditConnection({ auditKey, label, canEdit, onSynced }: { auditKey: string; label: string; canEdit: boolean; onSynced: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [conn, setConn] = useState<Conn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const removeForeign = async () => {
    setBusy(true); setError("");
    try { await request(`/audits/${auditKey}/remove-foreign`, { method: "POST" }); onSynced(); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't remove them"); }
    finally { setBusy(false); setConfirming(false); load(); }
  };

  const load = useCallback(() => {
    void request<Status>(`/audits/${auditKey}/sync`).then(setStatus).catch(() => setStatus(null));
    void request<{ connections: Conn[] }>("/dashboard-sheet-connections/audit")
      .then((r) => setConn(r.connections.find((c) => c.is_default) ?? r.connections[0] ?? null)).catch(() => setConn(null));
  }, [auditKey]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { window.addEventListener("tdo:audit-updated", load); return () => window.removeEventListener("tdo:audit-updated", load); }, [load]);

  const sync = async () => {
    setBusy(true); setError("");
    try { await request(`/audits/${auditKey}/sync`, { method: "POST" }); onSynced(); }
    catch (e) { setError(e instanceof Error ? e.message : "Sync failed"); }
    finally { setBusy(false); load(); }
  };

  const run = status?.last_run;
  const tab = conn?.tabs.find((t) => t.enabled)?.title;
  return (
    <div className="space-y-4 mt-1">
      <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
        <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
          <p className="text-[11px] text-dark-text3 mt-0.5">
            This page reads the {label} audit checks from a Google Sheet into the dashboard database. Sync matches rows by ID: new IDs are added, changed sheet columns are updated, and status, owner, dates, tags and subtasks stay as your team set them.
          </p>
        </div>
        {canEdit && <button type="button" className="tm-btn sm shrink-0" disabled={busy || !conn} onClick={() => void sync()} title={conn ? "Read the sheet now" : "Connect a Google Sheet first"}>
          <RefreshCw size={14} className={busy ? "animate-spin" : ""} aria-hidden />{busy ? "Syncing…" : "Sync now"}
        </button>}
      </div>
      {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[11px] text-rose-300">{error}</div>}
      {status?.foreign && status.foreign.count > 0 && (
        // Left by an earlier sync of another audit's tab (e.g. SEO Audit): offer to take them out.
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[11.5px] text-amber-200">
          <span className="flex-1 min-w-[220px]">
            <b className="font-semibold">{status.foreign.count} checks here aren't {label}</b> (for example {status.foreign.examples.join(", ")}). They came from another audit's tab.
          </span>
          {canEdit && (confirming
            ? <span className="flex items-center gap-2">
                <span>Remove all {status.foreign.count}?</span>
                <button type="button" className="tm-btn sm" disabled={busy} onClick={() => void removeForeign()}>{busy ? "Removing…" : "Yes, remove"}</button>
                <button type="button" className="tm-btn ghost sm" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
              </span>
            : <button type="button" className="tm-btn sm" onClick={() => setConfirming(true)}>Remove them</button>)}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card icon={<FileText size={15} className="text-emerald-400" />} title="Google Sheets API" sub={`${label} audit`} live={!!conn}
          desc="Pulls ID, main category, subcategory, check, tool & where to look, what it means, pass criteria and priority from the audit sheet."
          used={["Audit checks", "Sync now"]}>
          <Row k="Audit Sheet">{conn
            ? <a href={conn.sheet_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 underline underline-offset-2">Open Sheet<ExternalLink size={10} /></a>
            : "Not connected"}</Row>
          <Row k="Tab">{tab || "—"}</Row>
          {canEdit && <div className="flex justify-end pt-1">
            <button type="button" className="tm-btn ghost sm" onClick={() => setPicking((v) => !v)}>{picking ? "Close" : conn ? "Change sheet" : "Connect sheet"}</button>
          </div>}
          <Row k="Last sync">{run ? `${when(run.created_at)}${run.actor ? ` · ${run.actor}` : ""}` : "Never"}</Row>
          <Row k="Result">{!run ? "—" : run.ok
            ? `${run.read_rows} read · ${run.added} added · ${run.updated} updated · ${run.unchanged} unchanged${run.skipped ? ` · ${run.skipped} without ID` : ""}`
            : <span className="text-rose-300">Failed: {run.message}</span>}</Row>
        </Card>
        <Card icon={<Database size={15} className="text-emerald-400" />} title="Dashboard Database" sub="app.db · audit_items" live={!!status}
          desc="Every check lives here. Edits save one field at a time and reach every open tab live, without a reload."
          used={["Sheet", "Grouping", "Board", "Pop-up"]}>
          <Row k="Checks stored">{status?.db_rows ?? "—"}</Row>
          <Row k="Last change">{when(status?.db_updated_at ?? null)}</Row>
          <Row k="Live updates">{status ? `On · revision ${status.revision}` : "—"}</Row>
        </Card>
      </div>

      {canEdit && picking && <div className="tm-conn"><DashboardSheetConnectionManager client={client} fallbackSheetUrl="" onChanged={() => { setPicking(false); load(); }} /></div>}
    </div>
  );
}
