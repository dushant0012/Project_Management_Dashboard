/**
 * A skill's steps, laid out like a task's subtasks: one line each, with who
 * does it (the bot, a person, someone's yes, a login we need), where it is,
 * and how long it should take. Skills and tasks read the same way on purpose.
 */
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { SkillStep } from "../types";

export const DOERS: { key: NonNullable<SkillStep["doer"]>; label: string }[] = [
  { key: "bot", label: "🤖 Bot" },
  { key: "person", label: "👤 Person" },
  { key: "approval", label: "🙋 Approval" },
  { key: "access", label: "🔑 Access needed" },
];
export const DOER_LABEL: Record<string, string> = Object.fromEntries(DOERS.map((d) => [d.key, d.label]));

export const STEP_STATUSES: NonNullable<SkillStep["status"]>[] = ["Open", "Working on it", "Stuck", "Done"];
const STATUS_EMOJI: Record<string, string> = { Open: "⚪", "Working on it": "🔨", Stuck: "🚧", Done: "✅" };

/** Old skills kept their steps as plain lines; read both and always hand back steps. */
export function readSteps(steps: (string | SkillStep)[] | undefined): SkillStep[] {
  return (steps ?? []).map((s, i) =>
    typeof s === "string" ? { id: `s${i}`, text: s, doer: guessDoer(s), status: "Open" as const } : { status: "Open" as const, ...s, id: s.id || `s${i}` },
  );
}

/** A line that already starts with one of our markers says who does it. */
function guessDoer(text: string): SkillStep["doer"] {
  const t = text.trim().toLowerCase();
  if (t.startsWith("🔑") || t.startsWith("access")) return "access";
  if (t.startsWith("🙋") || t.startsWith("approve")) return "approval";
  if (t.startsWith("👤") || t.startsWith("person")) return "person";
  return "bot";
}

export const newStepId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const cell = "h-8 max-w-full rounded-md border border-transparent bg-transparent px-1.5 text-[15px] text-dark-text outline-none hover:border-dark-border focus:border-dark-accent/60 disabled:opacity-60";
const th = "whitespace-nowrap border-b border-dark-border bg-dark-bg3/60 px-3 py-2 text-left text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const td = "border-b border-dark-border/60 px-3 py-1.5 text-[15px] text-dark-text2";

export function SkillSteps({ steps, people = [], canEdit, onChange }: {
  steps: (string | SkillStep)[] | undefined;
  /** Names to offer for a person or an approver. */
  people?: string[];
  canEdit: boolean;
  onChange: (next: SkillStep[]) => void;
}) {
  const list = readSteps(steps);
  const [draft, setDraft] = useState("");
  const set = (id: string, p: Partial<SkillStep>) => onChange(list.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const add = () => {
    if (!draft.trim()) return;
    onChange([...list, { id: newStepId(), text: draft.trim(), doer: "bot", status: "Open" }]);
    setDraft("");
  };
  const move = (id: string, by: number) => {
    const i = list.findIndex((s) => s.id === id);
    const to = i + by;
    if (i < 0 || to < 0 || to >= list.length) return;
    const next = [...list];
    const [row] = next.splice(i, 1);
    next.splice(to, 0, row);
    onChange(next);
  };
  const done = list.filter((s) => s.status === "Done").length;

  return (
    <div className="overflow-hidden rounded-xl border border-dark-border">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th className={`${th} w-8`}>#</th>
            <th className={th}>Step{list.length > 0 && <span className="ml-2 font-normal normal-case tracking-normal text-dark-text3">{done}/{list.length} done</span>}</th>
            <th className={`${th} w-[150px]`}>Who does it</th>
            <th className={`${th} w-[150px]`}>Name</th>
            <th className={`${th} w-[140px]`}>Status</th>
            <th className={`${th} w-[90px]`}>Minutes</th>
            {canEdit && <th className={`${th} w-[70px]`}><span className="sr-only">Move</span></th>}
          </tr>
        </thead>
        <tbody>
          {list.map((s, i) => (
            <tr key={s.id} className={`hover:bg-dark-bg3/40 ${s.status === "Done" ? "opacity-60" : ""}`}>
              <td className={`${td} text-dark-text3 tabular-nums`}>{i + 1}</td>
              <td className={td}>
                <input value={s.text} disabled={!canEdit} onChange={(e) => set(s.id, { text: e.target.value })} className={`${cell} w-full`} aria-label={`Step ${i + 1}`} />
              </td>
              <td className={td}>
                <select value={s.doer ?? "bot"} disabled={!canEdit} onChange={(e) => set(s.id, { doer: e.target.value as SkillStep["doer"] })} className={cell} aria-label="Who does it">
                  {DOERS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                </select>
              </td>
              <td className={td}>
                <input value={s.who ?? ""} disabled={!canEdit} list="skill-people" onChange={(e) => set(s.id, { who: e.target.value })} placeholder={s.doer === "bot" ? "—" : "Who?"} className={`${cell} w-full`} aria-label="Name" />
              </td>
              <td className={td}>
                <select value={s.status ?? "Open"} disabled={!canEdit} onChange={(e) => set(s.id, { status: e.target.value as SkillStep["status"] })} className={cell} aria-label="Status">
                  {STEP_STATUSES.map((x) => <option key={x} value={x}>{STATUS_EMOJI[x]} {x}</option>)}
                </select>
              </td>
              <td className={td}>
                <input type="number" min={0} value={s.minutes ?? ""} disabled={!canEdit} onChange={(e) => set(s.id, { minutes: e.target.value === "" ? undefined : Number(e.target.value) })} placeholder="—" className={`${cell} w-[70px] tabular-nums`} aria-label="Minutes" />
              </td>
              {canEdit && (
                <td className={`${td} whitespace-nowrap`}>
                  <span className="flex items-center gap-0.5 text-dark-text3">
                    <button type="button" onClick={() => move(s.id, -1)} disabled={i === 0} className="rounded p-1 hover:bg-dark-bg3 disabled:opacity-30" title="Move up" aria-label="Move up"><GripVertical size={13} className="rotate-90" /></button>
                    <button type="button" onClick={() => onChange(list.filter((x) => x.id !== s.id))} className="rounded p-1 text-red-600 hover:bg-dark-bg3" title="Remove" aria-label="Remove step"><Trash2 size={13} /></button>
                  </span>
                </td>
              )}
            </tr>
          ))}
          {list.length === 0 && (
            <tr><td colSpan={canEdit ? 7 : 6} className="px-3 py-6 text-center text-[15px] text-dark-text3">No steps yet.</td></tr>
          )}
        </tbody>
      </table>
      <datalist id="skill-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
      {canEdit && (
        <div className="flex items-center gap-2 border-t border-dark-border bg-dark-bg/40 px-3 py-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Add a step, then Enter" className="h-8 flex-1 rounded-md border border-dark-border bg-transparent px-2 text-[15px] text-dark-text outline-none focus:border-dark-accent/60" />
          <button type="button" onClick={add} className="btn-secondary inline-flex h-8 items-center gap-1"><Plus size={13} /> Add</button>
        </div>
      )}
    </div>
  );
}
