/**
 * The team's own flag, beside Priority. The column's name, the choices and
 * their emojis are all typed in by the team ("Farzan's flag": 🔥 Fire,
 * ⏰ Today, 🧊 When free…), saved with the page's look, so one person can keep
 * their own list of what matters without touching the built-in priorities.
 *
 * A task's flag is kept as a tag, "flag: <name>", so it travels with the task
 * everywhere Task Management already shows tags.
 */
import { Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { BoardTask, Op } from "../../components/task_management/model";
import type { PageLook } from "../types";

export interface FlagOption { label: string; color: string }
export interface CustomFlag { label: string; options: FlagOption[] }

export const FLAG_PREFIX = "flag:";
/** What the column is called until the team renames it. */
export const DEFAULT_FLAG: CustomFlag = {
  label: "Custom",
  options: [
    { label: "🔥 Fire", color: "#e2445c" },
    { label: "⏰ Today", color: "#fdab3d" },
    { label: "👀 Watching", color: "#579bfc" },
    { label: "🧊 When free", color: "#c4c4c4" },
  ],
};

export const flagOf = (look: PageLook | undefined): CustomFlag => {
  const saved = (look as { customFlag?: CustomFlag } | undefined)?.customFlag;
  return saved && saved.options?.length ? saved : DEFAULT_FLAG;
};

/** The flag set on a task, or "" when it has none. */
export const taskFlag = (t: BoardTask): string => {
  const tag = (t.tags ?? []).find((x) => x.toLowerCase().startsWith(FLAG_PREFIX));
  return tag ? tag.slice(FLAG_PREFIX.length).trim() : "";
};

/** Ops that take off whatever flag a task has and put the new one on (empty clears it). */
export const setFlagOps = (t: BoardTask, value: string): Op[] => [
  ...(t.tags ?? []).filter((x) => x.toLowerCase().startsWith(FLAG_PREFIX)).map((x) => ({ target: "tags" as const, op: "delete" as const, value: x })),
  ...(value ? [{ target: "tags" as const, op: "add" as const, value: `${FLAG_PREFIX} ${value}` }] : []),
];

export const flagColor = (flag: CustomFlag, value: string) => flag.options.find((o) => o.label === value)?.color ?? "#c4c4c4";

/** The flag as a coloured pill, for cards and pop-up headers. */
export function FlagPill({ flag, value }: { flag: CustomFlag; value: string }) {
  if (!value) return null;
  return (
    <span className="rounded-full px-2 py-0.5 text-[13px] font-semibold text-white" style={{ background: flagColor(flag, value) }}>
      {value}
    </span>
  );
}

/** The cell in the task sheet: pick one of the team's own flags. */
export function FlagCell({ flag, value, canEdit, onChange, className }: {
  flag: CustomFlag; value: string; canEdit: boolean; onChange: (v: string) => void; className: string;
}) {
  return (
    <select value={value} disabled={!canEdit} onChange={(e) => onChange(e.target.value)} className={className} aria-label={flag.label}
      style={value ? { color: flagColor(flag, value), fontWeight: 600 } : undefined}>
      <option value="">— {flag.label}</option>
      {[...new Set([value, ...flag.options.map((o) => o.label)].filter(Boolean))].map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

/** Customize: name the column and write your own flags, with your own emojis. */
export function FlagEditor({ value, onClose, onSave }: {
  value: CustomFlag; onClose: () => void; onSave: (next: CustomFlag) => void;
}) {
  const [label, setLabel] = useState(value.label);
  const [options, setOptions] = useState<FlagOption[]>(value.options.length ? value.options : DEFAULT_FLAG.options);
  const set = (i: number, p: Partial<FlagOption>) => setOptions(options.map((o, n) => (n === i ? { ...o, ...p } : o)));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Edit my flags">
      <div className="w-full max-w-lg rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-xl">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="text-[17px] font-semibold text-dark-text">My flags</h2>
          <button type="button" onClick={onClose} className="ml-auto text-dark-text3 hover:text-dark-text" aria-label="Close"><X size={16} /></button>
        </div>
        <p className="mb-3 text-[15px] text-dark-text3">Name the column and write your own flags. Put any emoji you like straight in the name. They show on the sheet, the cards and the pop-up.</p>

        <label className="mb-3 block">
          <span className="text-[13px] font-semibold uppercase tracking-wide text-dark-text3">Column name</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} className="input-field mt-1 h-9 w-full text-[15px]" placeholder="e.g. Farzan's flag" />
        </label>

        <div className="space-y-2">
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <input type="color" value={o.color} onChange={(e) => set(i, { color: e.target.value })} className="h-8 w-9 cursor-pointer rounded border border-dark-border bg-transparent p-0.5" aria-label="Colour" />
              <input value={o.label} onChange={(e) => set(i, { label: e.target.value })} className="input-field h-8 flex-1 text-[15px]" placeholder="🔥 Fire" />
              <button type="button" onClick={() => setOptions(options.filter((_, n) => n !== i))} className="btn-secondary inline-flex h-8 items-center px-2 text-red-600" aria-label="Remove"><Trash2 size={13} /></button>
            </div>
          ))}
        </div>

        <button type="button" onClick={() => setOptions([...options, { label: "", color: "#579bfc" }])} className="btn-secondary mt-2 inline-flex h-8 items-center gap-1 text-[15px]">
          <Plus size={13} /> Add a flag
        </button>

        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary h-9">Cancel</button>
          <button type="button" className="btn-primary h-9"
            onClick={() => { onSave({ label: label.trim() || "Custom", options: options.filter((o) => o.label.trim()).map((o) => ({ label: o.label.trim(), color: o.color })) }); onClose(); }}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
