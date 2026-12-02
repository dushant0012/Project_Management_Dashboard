import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, RefreshCw, Settings2 } from "lucide-react";
import { request } from "../../lib/api";
import type { ChecklistItem, Step, Op } from "../task_management/model";
import { type RecordToolContext, type ToolConfig, type ToolKind } from "./model";
import RecordAnalytics from "./RecordAnalytics";
import RecordWork from "./RecordWork";
import ToolSettings from "./ToolSettings";

type Snapshot = { tools: ToolConfig[]; layout_version: number; default_version: number; version: number; can_edit: boolean; people?: string[]; state: { steps: Step[]; checklist: ChecklistItem[] } };
const names = { analytics: "Analytics", checklist: "Checklist", subtasks: "Subtasks" };
export default function RecordTools({ context, label = "Overview", children, directAdd = false }: { context: RecordToolContext; label?: string; children?: ReactNode; directAdd?: boolean }) {
  const identity = { order: context.order || "", store: context.store || "", scope: context.scope || "record" };
  const identityKey = `${context.source}:${identity.scope}:${identity.store}:${identity.order}`;
  return <Tools key={identityKey} context={context} label={label} directAdd={directAdd}>{children}</Tools>;
}
function Tools({ context, label, children, directAdd }: { context: RecordToolContext; label: string; children?: ReactNode; directAdd: boolean }) {
  const identity = { order: context.order || "", store: context.store || "", scope: context.scope || "record" };
  const base = `/record-tools/${context.source}`;
  const [data, setData] = useState<Snapshot | null>(null);
  const [active, setActive] = useState("overview");
  const [editor, setEditor] = useState<ToolConfig | null>(null);
  const [applyAll, setApplyAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const openedAdd = useRef(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  const refresh = async () => {
    const ticket = ++generation.current;
    try {
      const next = await request<Snapshot>(`${base}/state?${new URLSearchParams(identity)}`, { cache: "no-store" });
      if (mounted.current && ticket === generation.current) { setData(next); setError(""); }
    } catch (failure) { if (mounted.current && ticket === generation.current) setError(failure instanceof Error ? failure.message : "Could not load record tools."); }
  };
  useEffect(() => {
    mounted.current = true; void refresh();
    const changed = () => { if (!pending.current) void refresh(); };
    window.addEventListener("record-tools-changed", changed);
    return () => { mounted.current = false; generation.current++; window.removeEventListener("record-tools-changed", changed); };
  }, []);
  const save = async (path: "layout" | "ops", payload: object) => {
    if (pending.current || !data?.can_edit) return false;
    pending.current = true; setBusy(true); setError(""); setNotice(""); generation.current++;
    try {
      const next = await request<Snapshot>(`${base}/${path}`, { method: path === "layout" ? "PUT" : "POST", body: JSON.stringify({ ...identity, ...payload }) });
      if (mounted.current) { setData({ ...next, people: data.people }); setNotice("Saved"); }
      window.dispatchEvent(new Event("record-tools-changed"));
      return true;
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : "Save failed. Refresh and try again."); return false; }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  };
  const defaults = (kind: ToolKind): ToolConfig => ({ kind, title: names[kind], placement: "tab", chart: "bar", group: context.fields.find(field => field.type === "text")?.key || "", metric: "count" });
  const tools = data?.tools || [];
  useEffect(() => {
    if (directAdd && data?.can_edit && !openedAdd.current) {
      openedAdd.current = true;
      setEditor(defaults((Object.keys(names) as ToolKind[]).find(kind => !data.tools.some(tool => tool.kind === kind)) || "analytics"));
    }
  }, [directAdd, data]);
  const current = tools.find(tool => tool.kind === active && tool.placement === "tab");
  const canEdit = Boolean(data?.can_edit && !busy);
  const show = (tool: ToolConfig) => <section key={tool.kind} className="space-y-4 rounded-xl border border-dark-border bg-dark-bg2 p-4">
    <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">{tool.title}</h3>{data?.can_edit && <button type="button" aria-label={`Configure ${tool.title}`} className="btn-secondary" disabled={busy} onClick={() => { setEditor(tool); setApplyAll(false); }}><Settings2 size={13} />Configure</button>}</div>
    {tool.kind === "analytics" ? <RecordAnalytics key={JSON.stringify(tool)} context={context} config={tool} /> : <RecordWork kind={tool.kind} state={data!.state} people={data?.people || []} canEdit={canEdit} run={ops => save("ops", { ops, expected_version: data!.version })} />}
  </section>;
  return <div className="min-w-0 space-y-4" aria-label="Record tools">
    {(!directAdd || tools.some(tool => tool.placement === "tab") || busy || Boolean(notice)) && <div className="flex flex-wrap items-center gap-2 border-b border-dark-border pb-3">
      {!directAdd && <button type="button" onClick={() => setActive("overview")} aria-pressed={!current} className={`rounded-lg px-3 py-2 text-xs font-semibold ${!current ? "bg-teal-600 text-white" : "bg-dark-bg3 text-dark-text2"}`}>{label}</button>}
      {tools.filter(tool => tool.placement === "tab").map(tool => <button key={tool.kind} type="button" onClick={() => setActive(tool.kind)} aria-pressed={active === tool.kind} className={`rounded-lg px-3 py-2 text-xs font-semibold ${active === tool.kind ? "bg-teal-600 text-white" : "bg-dark-bg3 text-dark-text2"}`}>{tool.title}</button>)}
      {!directAdd && data?.can_edit && <button type="button" className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-dashed border-indigo-300 bg-indigo-500/5 px-3 text-xs font-semibold text-indigo-600 transition-colors hover:bg-indigo-500/10 disabled:opacity-50" disabled={busy} onClick={() => { setEditor(defaults((Object.keys(names) as ToolKind[]).find(kind => !tools.some(tool => tool.kind === kind)) || "analytics")); setApplyAll(false); }}><Plus size={13} />Add tool</button>}
      {!directAdd && <button type="button" className="ml-auto rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3" aria-label="Refresh record tools" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} /></button>}
      {busy && <span role="status" className="text-xs text-dark-text3">Saving…</span>}{!busy && notice && <span role="status" className="text-xs text-emerald-600">{notice}</span>}
    </div>}
    {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-500/5 p-3 text-sm text-red-600">{error}</p>}
    {!data && !error && <p role="status" className="text-xs text-dark-text3">Loading tools…</p>}
    {editor && <ToolSettings value={editor} context={context} label={label} applyAll={applyAll} canEdit={canEdit}
      existing={tools.some(tool => tool.kind === editor.kind)} onChange={setEditor}
      onKind={kind => setEditor(tools.find(tool => tool.kind === kind) || defaults(kind))}
      onApplyAll={setApplyAll} onCancel={() => setEditor(null)}
      onSave={async () => {
        const next = [...tools.filter(tool => tool.kind !== editor.kind), editor];
        if (await save("layout", { tools: next, apply_to_all: applyAll, expected_version: applyAll ? data!.default_version : data!.layout_version, expected_layout_version: data!.layout_version })) {
          setActive(editor.placement === "tab" ? editor.kind : "overview"); setEditor(null);
        }
      }}
      onHide={async () => {
        if (await save("layout", { tools: tools.filter(tool => tool.kind !== editor.kind), expected_version: data!.layout_version })) setEditor(null);
      }} />}
    {directAdd ? (current ? show(current) : tools.filter(tool => tool.placement === "inline").map(show)) : current ? show(current) : <>{children}{tools.filter(tool => tool.placement === "inline").map(show)}</>}
    {directAdd && data && !data.can_edit && <p className="text-xs text-dark-text3">You do not have permission to add tools.</p>}
  </div>;
}
