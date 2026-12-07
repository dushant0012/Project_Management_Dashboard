/**
 * One skill, edited in one place. A skill is a way of working, not a job to
 * be done: it has no tasks, no files and no activity. What it has is who it
 * is for (the stores), when it runs (daily, weekly, monthly or one date),
 * what it does, and its steps — who does each one, bot or person.
 */
import { CalendarClock, Check, Play } from "lucide-react";
import type { Skill } from "../types";
import { SkillSteps } from "./SkillSteps";
import { doneThisPeriod, dueText, isLate, periodKey, recentPeriods, ROUTINE_COLOR, ROUTINE_LABEL, ROUTINES, routineOf, streak, WEEKDAYS, whenText, type Routine } from "./routine";

export const SKILL_STATUS: Record<string, [string, string]> = {
  draft: ["Draft", "bg-dark-bg3 text-dark-text2"],
  testing: ["Testing", "bg-amber-500/10 text-amber-700 dark:text-amber-300"],
  ready: ["Ready", "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"],
  need: ["Still to learn", "bg-red-500/10 text-red-700 dark:text-red-300"],
};

const h3 = "text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const box = "input-field h-9 w-full text-[15px]";

/** Ticking a routine off records this period; ticking again takes it back. */
export function tickRuns(s: Skill): { runs: string[]; lastRun: string | undefined } {
  const key = periodKey(routineOf(s));
  const runs = s.runs ?? [];
  return runs.includes(key)
    ? { runs: runs.filter((r) => r !== key), lastRun: s.lastRun }
    : { runs: [...runs, key], lastRun: new Date().toISOString() };
}

export function SkillOverview({ skill: s, stores = [], canEdit, onPatch, onTick }: {
  skill: Skill;
  /** The stores this page knows about, to tick the ones the skill runs on. */
  stores?: string[];
  canEdit: boolean;
  onPatch: (p: Partial<Skill>) => void;
  onTick: () => void;
}) {
  const routine = routineOf(s);
  const isRoutine = routine !== "none";
  const repeats = isRoutine && routine !== "once";
  const done = doneThisPeriod(s.runs, routine);
  const run = streak(s.runs, routine);
  const on = s.stores ?? [];
  const toggleStore = (st: string) => onPatch({ stores: on.includes(st) ? on.filter((x) => x !== st) : [...on, st] });

  return (
    <div className="space-y-5">
      {/* When it runs, and where it stands right now. */}
      <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className={h3}>When it runs</span>
          {isRoutine && (
            <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[13px] font-semibold text-white" style={{ background: ROUTINE_COLOR[routine] }}>
              <CalendarClock size={12} /> {ROUTINE_LABEL[routine]}
            </span>
          )}
          {isRoutine && <span className={`text-[13px] font-semibold ${done ? "text-emerald-600 dark:text-emerald-400" : isLate(s) ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400"}`}>{dueText(s)}</span>}
          {repeats && run > 1 && <span className="text-[13px] text-dark-text3">🔥 {run} in a row</span>}
          {canEdit && isRoutine && (
            <button type="button" onClick={onTick} className={`ml-auto inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[13px] font-semibold ${done ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-dark-accent text-white"}`}>
              {done ? <><Check size={13} /> Done</> : <><Play size={13} /> Mark done</>}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="text-[13px] font-semibold text-dark-text3">How often
            <select value={routine} disabled={!canEdit} onChange={(e) => onPatch({ routine: e.target.value as Routine })} className={`${box} mt-1 w-[170px]`}>
              {ROUTINES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </label>
          {routine === "weekly" && (
            <label className="text-[13px] font-semibold text-dark-text3">Day of the week
              <select value={s.weekday ?? 1} disabled={!canEdit} onChange={(e) => onPatch({ weekday: Number(e.target.value) })} className={`${box} mt-1 w-[150px]`}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </select>
            </label>
          )}
          {routine === "monthly" && (
            <label className="text-[13px] font-semibold text-dark-text3">Day of the month
              <select value={s.monthday ?? 1} disabled={!canEdit} onChange={(e) => onPatch({ monthday: Number(e.target.value) })} className={`${box} mt-1 w-[130px]`}>
                {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>Day {d}</option>)}
              </select>
            </label>
          )}
          {routine === "once" && (
            <label className="text-[13px] font-semibold text-dark-text3">Date it has to be done
              <input type="date" value={s.on ?? ""} disabled={!canEdit} onChange={(e) => onPatch({ on: e.target.value })} className={`${box} mt-1 w-[170px]`} />
            </label>
          )}
          <label className="text-[13px] font-semibold text-dark-text3">How ready it is
            <select value={s.skillStatus ?? "draft"} disabled={!canEdit} onChange={(e) => onPatch({ skillStatus: e.target.value })} className={`${box} mt-1 w-[160px]`}>
              {Object.entries(SKILL_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <span className="pb-2 text-[13px] text-dark-text3">{isRoutine ? whenText(s) : "Runs when someone asks for it"}</span>
        </div>

        {repeats && (
          <div className="mt-3 flex flex-wrap items-center gap-1">
            {recentPeriods(routine, routine === "daily" ? 7 : 6).map((p, i, list) => {
              const hit = (s.runs ?? []).includes(p.key);
              return (
                <span key={p.key} title={p.key.slice(1)}
                  className={`inline-flex h-6 min-w-[28px] items-center justify-center rounded-md px-1.5 text-[13px] font-semibold ${hit ? "bg-emerald-500 text-white" : "bg-dark-bg3 text-dark-text3"} ${i === list.length - 1 ? "ring-2 ring-dark-accent" : ""}`}>
                  {p.label}
                </span>
              );
            })}
          </div>
        )}
      </section>

      {/* Which stores it is for. */}
      <section>
        <div className={`${h3} mb-1`}>Stores it runs on</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {stores.map((st) => (
            <button key={st} type="button" disabled={!canEdit} onClick={() => toggleStore(st)}
              className={`rounded-full px-2.5 py-1 text-[13px] font-bold ${on.includes(st) ? "bg-indigo-500 text-white" : "bg-dark-bg3 text-dark-text3 hover:text-dark-text"}`}>
              {st}
            </button>
          ))}
          {stores.length === 0 && (
            <input value={on.join(", ")} disabled={!canEdit} onChange={(e) => onPatch({ stores: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} className={`${box} max-w-xs`} placeholder="Stores, e.g. TDO, KOS" />
          )}
          {stores.length > 0 && on.length === 0 && <span className="text-[13px] text-dark-text3">Every store</span>}
        </div>
      </section>

      {/* What it is. */}
      <section className="space-y-2">
        <div>
          <div className={`${h3} mb-1`}>What it does</div>
          <textarea value={s.summary ?? s.why ?? ""} disabled={!canEdit} onChange={(e) => onPatch({ summary: e.target.value })} rows={2} className="input-field w-full text-[15px]" placeholder="One or two lines on what this skill does" />
        </div>
        <div>
          <div className={`${h3} mb-1`}>What to say to run it</div>
          <input value={s.ask ?? ""} disabled={!canEdit} onChange={(e) => onPatch({ ask: e.target.value })} className={box} placeholder="e.g. Run the $39 & Under email" />
        </div>
      </section>

      <section>
        <div className={`${h3} mb-1`}>Rules</div>
        <textarea value={(s.rules ?? []).join("\n")} disabled={!canEdit} onChange={(e) => onPatch({ rules: e.target.value.split("\n").filter(Boolean) })} rows={3} className="input-field w-full text-[15px]" placeholder="One rule per line" />
      </section>
    </div>
  );
}

/** The 3rd tab of a skill: its steps, where a record would show its tasks. */
export function SkillWork({ skill: s, people = [], canEdit, onPatch }: {
  skill: Skill; people?: string[]; canEdit: boolean; onPatch: (p: Partial<Skill>) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-[15px] text-dark-text3">
        The steps of this skill, like a task's subtasks — but they belong to the skill, so they run again every time it runs. {whenText(s) || "Set when it runs on the Overview."}
      </p>
      <SkillSteps steps={s.steps} people={people} canEdit={canEdit} onChange={(next) => onPatch({ steps: next })} />
    </div>
  );
}
