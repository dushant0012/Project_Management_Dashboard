import ProductSelect from "../products/ProductSelect";
import { BarChart3, ChartNoAxesCombined, Check, CheckSquare, Layers, LayoutPanelTop, ListTodo, PanelsTopLeft, PieChart, Plus, X } from "lucide-react";
import type { RecordToolContext, ToolConfig, ToolKind } from "./model";

const choices = [
  { kind: "analytics", title: "Analytics", detail: "Visualize this order’s data", icon: BarChart3 },
  { kind: "checklist", title: "Checklist", detail: "Keep track of checks to complete", icon: CheckSquare },
  { kind: "subtasks", title: "Subtasks", detail: "Organize work and assign people", icon: ListTodo },
] as const;
const fieldClass = "mt-2 h-10 w-full rounded-lg border border-dark-border bg-dark-bg2 px-3 text-xs text-dark-text outline-none transition-colors focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10";
const secondary = "inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-dark-border bg-dark-bg2 px-4 text-xs font-medium text-dark-text2 transition-colors hover:bg-dark-bg3 disabled:opacity-50";

export default function ToolSettings({ value, context, label, applyAll, canEdit, existing, onChange, onKind, onApplyAll, onCancel, onSave, onHide }: {
  value: ToolConfig; context: RecordToolContext; label: string; applyAll: boolean; canEdit: boolean; existing: boolean;
  onChange: (value: ToolConfig) => void; onKind: (kind: ToolKind) => void; onApplyAll: (value: boolean) => void;
  onCancel: () => void; onSave: () => Promise<void>; onHide: () => Promise<void>;
}) {
  return <form aria-label="Tool settings" className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm" onSubmit={event => { event.preventDefault(); if (value.kind === "analytics" && !value.group) return; void onSave(); }}>
    <header className="flex items-start justify-between gap-4 border-b border-dark-border px-5 py-4">
      <div className="flex items-center gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-500"><Plus size={19} /></span><div><h3 className="text-sm font-semibold text-dark-text">{existing ? "Configure tool" : "Add a tool"}</h3><p className="mt-1 text-xs text-dark-text3">Choose what you want to work with in this popup.</p></div></div>
      <button type="button" aria-label="Close tool settings" onClick={onCancel} className="rounded-lg p-2 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"><X size={16} /></button>
    </header>
    <fieldset disabled={!canEdit} className="min-w-0 space-y-5 p-5 disabled:opacity-60">
      <div className="grid gap-3 sm:grid-cols-3" role="group" aria-label="Tool">
        {choices.map(({ kind, title, detail, icon: Icon }) => <button key={kind} type="button" aria-label={`Choose ${title}`} aria-pressed={value.kind === kind} onClick={() => onKind(kind)}
          className={`flex min-w-0 items-center gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${value.kind === kind ? "border-indigo-400 bg-indigo-500/[0.06] ring-1 ring-indigo-400/20" : "border-dark-border bg-dark-bg2 hover:border-indigo-300 hover:bg-dark-bg3/50"}`}>
          <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${value.kind === kind ? "bg-indigo-500/10 text-indigo-500" : "bg-dark-bg3 text-dark-text3"}`}><Icon size={19} /></span>
          <span className="min-w-0 flex-1"><span className="block text-xs font-semibold text-dark-text">{title}</span><span className="mt-1 block text-[11px] leading-relaxed text-dark-text3">{detail}</span></span>
          <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${value.kind === kind ? "border-indigo-500 bg-indigo-500 text-white" : "border-dark-border"}`}>{value.kind === kind && <Check size={10} strokeWidth={3} />}</span>
        </button>)}
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <label className="text-xs font-medium text-dark-text2">Tab title<input required maxLength={80} aria-label="Tool title" className={fieldClass} value={value.title} onChange={event => onChange({ ...value, title: event.target.value })} /></label>
        <div><p className="text-xs font-medium text-dark-text2">Show tool as</p><div className="mt-2 flex min-h-10 gap-1 rounded-lg border border-dark-border bg-dark-bg3/60 p-1" role="group" aria-label="Tool placement">
          {([{ key: "tab", title: "Separate tab", icon: PanelsTopLeft }, { key: "inline", title: `Inside ${label}`, icon: LayoutPanelTop }] as const).map(({ key, title, icon: Icon }) => <button key={key} type="button" aria-label={title} aria-pressed={value.placement === key} onClick={() => onChange({ ...value, placement: key })} className={`inline-flex min-w-0 flex-1 items-center justify-center gap-2 rounded-md px-3 py-1.5 text-xs transition-colors ${value.placement === key ? "bg-dark-bg2 font-semibold text-dark-text shadow-sm ring-1 ring-dark-border" : "text-dark-text3 hover:text-dark-text"}`}><Icon size={14} className="shrink-0" /><span className="truncate">{title}</span></button>)}
        </div></div>
      </div>
      {value.kind === "analytics" && <div className="space-y-4 rounded-xl border border-dark-border bg-dark-bg3/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-xs font-semibold text-dark-text">Chart settings</span><div className="flex gap-1 rounded-lg border border-dark-border bg-dark-bg2 p-1" role="group" aria-label="Default graph">
          {([{ key: "line", icon: ChartNoAxesCombined }, { key: "bar", icon: BarChart3 }, { key: "pie", icon: PieChart }] as const).map(({ key, icon: Icon }) => <button key={key} type="button" aria-label={`Default ${key} graph`} aria-pressed={value.chart === key} onClick={() => onChange({ ...value, chart: key })} className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs capitalize transition-colors ${value.chart === key ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3"}`}><Icon size={13} />{key}</button>)}
        </div></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-xs font-medium text-dark-text2">Group by · X axis<ProductSelect aria-label="Group field" className={fieldClass} value={value.group} onChange={event => onChange({ ...value, group: event.target.value })}><option value="">Choose a field</option>{context.fields.map(field => <option key={field.key} value={field.key}>{field.label}{field.type === "date" ? " (date)" : ""}</option>)}</ProductSelect></label>
          <label className="text-xs font-medium text-dark-text2">Measure · Y axis<ProductSelect aria-label="Metric field" className={fieldClass} value={value.metric} onChange={event => onChange({ ...value, metric: event.target.value })}><option value="count">Count records</option>{context.fields.filter(field => field.type === "number").map(field => <option key={field.key} value={field.key}>Sum: {field.label}</option>)}</ProductSelect></label>
        </div>
      </div>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-dark-text3"><span className="h-1.5 w-1.5 rounded-full bg-teal-500" /><span>Linked to</span><span className="rounded-md bg-dark-bg3 px-2 py-1 font-medium text-dark-text2">{context.scope === "page" ? "Current filtered records" : `Order #${context.order}${context.store ? ` · ${context.store}` : ""}`}</span></div>
      {context.scope !== "page" && <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-dark-border bg-dark-bg3/30 p-3.5">
        <Layers size={17} className="mt-0.5 shrink-0 text-dark-text3" /><span className="min-w-0 flex-1"><span className="block text-xs font-medium text-dark-text2">Use this layout for other {context.source.replaceAll("-", " ")} orders</span><span className="mt-1 block text-[11px] leading-relaxed text-dark-text3">Orders using the shared layout will get these tools. Each order keeps its own checklist and subtasks.</span></span>
        <input type="checkbox" aria-label="Use shared layout" checked={applyAll} onChange={event => onApplyAll(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600" />
      </label>}
    </fieldset>
    <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-dark-border bg-dark-bg3/30 px-5 py-3.5">
      {existing && <button type="button" disabled={!canEdit} className="mr-auto rounded-lg px-2 py-2 text-xs font-medium text-dark-text3 hover:bg-red-500/5 hover:text-red-500 disabled:opacity-50" title="Hide this tool; keep its saved data" onClick={() => void onHide()}>Hide tool</button>}
      <button type="button" className={secondary} onClick={onCancel}>Cancel</button>
      <button type="submit" disabled={!canEdit} className="inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-50"><Check size={14} />Save tool</button>
    </footer>
  </form>;
}
