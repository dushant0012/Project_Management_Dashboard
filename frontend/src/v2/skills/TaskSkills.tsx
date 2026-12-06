/**
 * The Skills tab on a task: the same kind of area as the Communication board's
 * skills, but saved on this one task. A task we did once becomes a skill here,
 * and a skill set to Daily / Weekly / Monthly becomes a routine — work that
 * never goes away. Ticking it off records this period's run; next period it is
 * due again, so nobody has to make the same task over and over.
 */
import { CalendarClock, Check, Pencil, Play, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { useGetWorkspaceQuery, useSaveWorkspaceMutation } from "../api/v2Api";
import type { Workspace } from "../types";
import { formatDate } from "../ui/format";
import { doneThisPeriod, dueText, periodKey, recentPeriods, ROUTINE_COLOR, ROUTINE_LABEL, ROUTINES, streak, type Routine } from "./routine";

type Skill = NonNullable<Workspace["skills"]>[number];

const STATUS: Record<string, [string, string]> = {
  draft: ["Draft", "bg-dark-bg3 text-dark-text2"],
  testing: ["Testing", "bg-amber-500/10 text-amber-700 dark:text-amber-300"],
  ready: ["Ready", "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"],
  need: ["Still to learn", "bg-red-500/10 text-red-700 dark:text-red-300"],
};

const card = "rounded-xl border border-dark-border bg-dark-bg2";
const h3 = "text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const input = "input-field h-8 w-full text-[15px]";

export function TaskSkills({ page, taskId, taskTitle, steps = [], canEdit }: {
  page: string;
  taskId: number;
  taskTitle: string;
  /** The task's subtasks, used when this task is saved as a skill. */
  steps?: string[];
  canEdit: boolean;
}) {
  const { data: ws, isLoading } = useGetWorkspaceQuery(page);
  const [saveWorkspace] = useSaveWorkspaceMutation();
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");

  const all = ws?.skills ?? [];
  const mine = all.filter((s) => s.taskId === taskId);
  const save = (list: Skill[]) => {
    setError("");
    void saveWorkspace({ page, data: { ...(ws ?? {}), skills: list } }).unwrap().catch(() => setError("Could not save. Try again."));
  };
  const patch = (title: string, p: Partial<Skill>) => save(all.map((s) => (s.taskId === taskId && s.title === title ? { ...s, ...p } : s)));
  const remove = (title: string) => {
    if (window.confirm(`Remove the skill “${title}”?`)) save(all.filter((s) => !(s.taskId === taskId && s.title === title)));
  };
  const add = (from: boolean) => {
    const base = from ? taskTitle : `New skill ${mine.length + 1}`;
    let title = base;
    for (let i = 2; all.some((s) => s.taskId === taskId && s.title === title); i += 1) title = `${base} ${i}`;
    save([...all, { title, taskId, skillStatus: "draft", priority: 2, routine: "none", runs: [], steps: from ? steps : [], stores: [] }]);
    setEditing(title);
  };
  // Ticking a routine off records this period; ticking again takes it back.
  const tick = (s: Skill) => {
    const routine = (s.routine ?? "none") as Routine;
    const key = periodKey(routine);
    const runs = s.runs ?? [];
    const next = runs.includes(key) ? runs.filter((r) => r !== key) : [...runs, key];
    patch(s.title, { runs: next, lastRun: runs.includes(key) ? s.lastRun : new Date().toISOString() });
  };

  if (isLoading) return <p className="p-4 text-[15px] text-dark-text3">Loading skills…</p>;

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-[15px] text-red-500">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[15px] text-dark-text3">
          Save how this task is done, then set it to Daily, Weekly or Monthly to make it a routine that never closes.
        </p>
        {canEdit && (
          <span className="ml-auto flex gap-2">
            <button type="button" onClick={() => add(true)} className="btn-secondary inline-flex h-8 items-center gap-1 whitespace-nowrap">
              <Plus size={13} /> Save this task as a skill
            </button>
            <button type="button" onClick={() => add(false)} className="btn-secondary inline-flex h-8 items-center gap-1 whitespace-nowrap">
              <Plus size={13} /> Blank skill
            </button>
          </span>
        )}
      </div>

      {mine.length === 0 && (
        <div className={`${card} px-4 py-10 text-center text-[15px] text-dark-text3`}>
          No skills saved on this task yet.
        </div>
      )}

      {mine.map((s) => (
        <SkillCard key={s.title} skill={s} canEdit={canEdit} editing={editing === s.title}
          onEdit={(on) => setEditing(on ? s.title : null)} onPatch={(p) => patch(s.title, p)} onRemove={() => remove(s.title)} onTick={() => tick(s)} />
      ))}
    </div>
  );
}

function SkillCard({ skill: s, canEdit, editing, onEdit, onPatch, onRemove, onTick }: {
  skill: Skill; canEdit: boolean; editing: boolean;
  onEdit: (on: boolean) => void; onPatch: (p: Partial<Skill>) => void; onRemove: () => void; onTick: () => void;
}) {
  const routine = (s.routine ?? "none") as Routine;
  const [statusLabel, statusTone] = STATUS[s.skillStatus ?? "draft"] ?? STATUS.draft;
  const isRoutine = routine !== "none";
  const done = doneThisPeriod(s.runs, routine);
  const run = streak(s.runs, routine);

  return (
    <div className={card}>
      <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-2.5">
        <span className="text-[17px] font-semibold text-dark-text">{s.title}</span>
        <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${statusTone}`}>{statusLabel}</span>
        {isRoutine && (
          <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[13px] font-semibold text-white" style={{ background: ROUTINE_COLOR[routine] }}>
            <CalendarClock size={12} /> {ROUTINE_LABEL[routine]}
          </span>
        )}
        {isRoutine && <span className={`text-[13px] font-semibold ${done ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>{dueText(routine, s.runs)}</span>}
        {isRoutine && run > 1 && <span className="text-[13px] text-dark-text3">🔥 {run} in a row</span>}
        <span className="ml-auto flex items-center gap-2">
          {canEdit && isRoutine && (
            <button type="button" onClick={onTick} className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[13px] font-semibold ${done ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-dark-accent text-white"}`}>
              {done ? <><Check size={13} /> Done</> : <><Play size={13} /> Mark done</>}
            </button>
          )}
          {canEdit && (
            <>
              <button type="button" onClick={() => onEdit(!editing)} className="btn-secondary inline-flex h-8 items-center gap-1">
                {editing ? <><X size={13} /> Done</> : <><Pencil size={13} /> Edit</>}
              </button>
              <button type="button" onClick={onRemove} className="btn-secondary inline-flex h-8 items-center gap-1 text-red-600">
                <Trash2 size={13} /> Remove
              </button>
            </>
          )}
        </span>
      </div>

      <div className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[13px] font-semibold text-dark-text3">How often</label>
          <select value={routine} disabled={!canEdit} onChange={(e) => onPatch({ routine: e.target.value as Routine })} className="input-field h-8 w-[150px] text-[15px]">
            {ROUTINES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
          <label className="ml-2 text-[13px] font-semibold text-dark-text3">Status</label>
          <select value={s.skillStatus ?? "draft"} disabled={!canEdit} onChange={(e) => onPatch({ skillStatus: e.target.value })} className="input-field h-8 w-[150px] text-[15px]">
            {Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <span className="text-[13px] text-dark-text3">{s.lastRun ? `Last run ${formatDate(s.lastRun, true)}` : "Not run yet"}</span>
        </div>

        {isRoutine && (
          <div className="flex flex-wrap items-center gap-1">
            {recentPeriods(routine, routine === "daily" ? 7 : routine === "weekly" ? 6 : 6).map((p, i, list) => {
              const hit = (s.runs ?? []).includes(p.key);
              const now = i === list.length - 1;
              return (
                <span key={p.key} title={p.key.slice(1)}
                  className={`inline-flex h-6 min-w-[26px] items-center justify-center rounded-md px-1.5 text-[13px] font-semibold ${hit ? "bg-emerald-500 text-white" : "bg-dark-bg3 text-dark-text3"} ${now ? "ring-2 ring-dark-accent" : ""}`}>
                  {p.label}
                </span>
              );
            })}
            <span className="ml-2 text-[13px] text-dark-text3">{ROUTINES.find((r) => r.key === routine)?.every}</span>
          </div>
        )}

        {editing ? (
          <div className="space-y-2">
            <input value={s.title} onChange={(e) => onPatch({ title: e.target.value })} className="input-field h-8 w-full text-[17px] font-semibold" placeholder="Skill name" />
            <textarea value={s.summary ?? ""} onChange={(e) => onPatch({ summary: e.target.value })} rows={2} className="input-field w-full text-[15px]" placeholder="What it does" />
            <input value={s.ask ?? ""} onChange={(e) => onPatch({ ask: e.target.value })} className={input} placeholder="What to say to run it" />
            <textarea value={(s.steps ?? []).join("\n")} onChange={(e) => onPatch({ steps: e.target.value.split("\n").filter(Boolean) })} rows={4} className="input-field w-full text-[15px]" placeholder="Steps, one per line" />
            <textarea value={(s.rules ?? []).join("\n")} onChange={(e) => onPatch({ rules: e.target.value.split("\n").filter(Boolean) })} rows={2} className="input-field w-full text-[15px]" placeholder="Rules, one per line" />
            <input value={(s.stores ?? []).join(", ")} onChange={(e) => onPatch({ stores: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} className={input} placeholder="Stores, e.g. TDO, KOS" />
          </div>
        ) : (
          <div className="space-y-3 text-[15px]">
            {s.summary && <div><div className={h3}>What it does</div><p className="mt-0.5 text-dark-text2">{s.summary}</p></div>}
            {s.ask && <div><div className={h3}>Say</div><p className="mt-0.5 text-dark-text2">“{s.ask}”</p></div>}
            {(s.steps?.length ?? 0) > 0 && (
              <div>
                <div className={h3}>How it works · {s.steps!.length} steps</div>
                <ol className="ml-5 mt-1 list-decimal space-y-0.5 text-dark-text2">{s.steps!.map((x) => <li key={x}>{x}</li>)}</ol>
              </div>
            )}
            {(s.rules?.length ?? 0) > 0 && (
              <div>
                <div className={h3}>Rules</div>
                <ul className="ml-5 mt-1 list-disc text-dark-text2">{s.rules!.map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            )}
            {(s.stores?.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-1">
                {s.stores!.map((st) => <span key={st} className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[13px] font-bold text-indigo-700 dark:text-indigo-300">{st}</span>)}
              </div>
            )}
            {!s.summary && !s.ask && !s.steps?.length && !s.rules?.length && <p className="text-dark-text3">Nothing written for this skill yet. Press Edit.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
