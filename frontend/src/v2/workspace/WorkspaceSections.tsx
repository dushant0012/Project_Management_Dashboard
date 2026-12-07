/**
 * The team workspace sections every page can have — what used to live on the
 * team's Communication board: the Plan (goal, numbers, big moves as tasks),
 * the Audits the bot runs, and the bot's Skills. All editable in place by
 * anyone who can edit the page; saved for everyone.
 */
import { Ban, Bot, CalendarClock, ChevronDown, Crown, Gauge, KeyRound, Palette, Pencil, Plus, Target, Trash2, X } from "lucide-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { BoardResponse, BoardTask } from "../../components/task_management/model";
import { PageTaskViews } from "../tasks/PageTaskViews";
import type { AuditCheck } from "../templates/audit/types";
import type { Workspace } from "../types";
import { formatDate, formatDateTime } from "../ui/format";
import { HealthBadge } from "../ui/StatusBadge";
import { useTopBlocks } from "../ui/topBlocks";
import { asRow, ItemBoard, ItemPopup, useItemView, ViewSwitch } from "./ItemViews";
import { doneThisPeriod, dueText, isLate, periodKey, recentPeriods, ROUTINE_COLOR, ROUTINE_LABEL, ROUTINES, streak, WEEKDAYS, whenText, type Routine } from "../skills/routine";
import { SkillSteps } from "../skills/SkillSteps";
import { SkillOverview, SkillWork, tickRuns } from "../skills/SkillEditor";

const card = "rounded-xl border border-dark-border bg-dark-bg2";
const h3 = "text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const input = "input-field h-8 w-full text-[15px]";

export interface Editable {
  canEdit: boolean;
  /** Saves the whole workspace; resolves when stored. */
  onSave: (ws: Workspace) => Promise<unknown>;
}

function SavedBy({ ws }: { ws: Workspace }) {
  if (!ws._updated_at) return null;
  return (
    <span className="text-[13px] text-dark-text3">
      Saved {formatDateTime(ws._updated_at)}
      {ws._updated_by && ws._updated_by !== "seed" ? ` by ${ws._updated_by}` : ""}
    </span>
  );
}

/* ── Plan ───────────────────────────────────────────────────── */

type Num = NonNullable<Workspace["numbers"]>[number];
type Stop = NonNullable<Workspace["stop"]>[number];

export function PlanSection({ ws, board, connectionKey, planTasks, page, canEdit, onSave }: { ws: Workspace; board?: BoardResponse; connectionKey: string; planTasks: BoardTask[]; page: string } & Editable) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Workspace>(ws);
  const [saving, setSaving] = useState(false);
  const topBlock = useTopBlocks(page);
  useEffect(() => {
    if (!editing) setDraft(ws);
  }, [ws, editing]);
  // The goal and number cards stay hidden unless switched on in the AI master template (always shown while editing).
  const showTop = editing || topBlock("plan");

  const team = (editing ? draft : ws).team ?? {};
  const numbers = (editing ? draft : ws).numbers ?? [];
  const stop = (editing ? draft : ws).stop ?? [];
  const setTeam = (k: string, v: string) => setDraft({ ...draft, team: { ...draft.team, [k]: v } });
  const setNum = (i: number, patch: Partial<Num>) => setDraft({ ...draft, numbers: numbers.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const setStop = (i: number, patch: Partial<Stop>) => setDraft({ ...draft, stop: stop.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const save = async () => {
    setSaving(true);
    try {
      await onSave(draft);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <SavedBy ws={ws} />
        {canEdit && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="btn-secondary h-8 ml-auto">
            <Pencil size={13} /> Edit plan
          </button>
        )}
        {editing && (
          <span className="ml-auto flex gap-2">
            <button type="button" onClick={() => setEditing(false)} className="btn-secondary h-8">
              Cancel
            </button>
            <button type="button" disabled={saving} onClick={() => void save()} className="btn-primary h-8">
              {saving ? "Saving…" : "Save"}
            </button>
          </span>
        )}
      </div>

      {showTop && (
      <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
        <div className={`${card} bg-gradient-to-br from-indigo-50/70 via-dark-bg2 to-violet-50/40 p-4 dark:from-indigo-500/10 dark:to-violet-500/5`}>
          <div className={`${h3} mb-1 flex items-center gap-1.5`}>
            <Target size={13} className="text-indigo-500" /> Goal
          </div>
          {editing ? (
            <>
              <textarea value={draft.goal ?? ""} onChange={(e) => setDraft({ ...draft, goal: e.target.value })} rows={2} className="input-field w-full text-[15px] font-semibold" placeholder="What this team is here to achieve" />
              <textarea value={team.direction ?? ""} onChange={(e) => setTeam("direction", e.target.value)} rows={3} className="input-field mt-2 w-full text-[15px]" placeholder="Our direction right now: who does what, what comes first" />
            </>
          ) : (
            <>
              <p className="text-[17px] font-semibold text-dark-text">{ws.goal || <span className="text-dark-text3">No goal written yet.</span>}</p>
              {team.direction && <p className="mt-2 text-[15px] text-dark-text2">{team.direction}</p>}
            </>
          )}
        </div>
        <div className={`${card} space-y-2 p-4`}>
          <div className={h3}>Team</div>
          {editing ? (
            <>
              <TeamInput icon={<Bot size={14} className="text-teal-600" />} role="Runs it" value={team.bot ?? ""} onChange={(v) => setTeam("bot", v)} />
              <TeamInput icon={<Palette size={14} className="text-violet-500" />} role="Design" value={team.lead ?? ""} onChange={(v) => setTeam("lead", v)} />
              <TeamInput icon={<Crown size={14} className="text-amber-500" />} role="Says Yes" value={team.owner ?? ""} onChange={(v) => setTeam("owner", v)} />
            </>
          ) : (
            <>
              {team.bot && <Person icon={<Bot size={14} className="text-teal-600" />} role="Runs it" name={team.bot} />}
              {team.lead && <Person icon={<Palette size={14} className="text-violet-500" />} role="Design" name={team.lead} />}
              {team.owner && <Person icon={<Crown size={14} className="text-amber-500" />} role="Says Yes" name={team.owner} />}
            </>
          )}
        </div>
      </div>
      )}

      {showTop && (numbers.length > 0 || editing) && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
          {numbers.map((n, i) => (
            <div key={i} className={`${card} px-4 py-3`} title={n.note}>
              {editing ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1">
                    <input value={n.label} onChange={(e) => setNum(i, { label: e.target.value })} className={input} placeholder="What we measure" />
                    <button type="button" onClick={() => setDraft({ ...draft, numbers: numbers.filter((_, j) => j !== i) })} className="rounded p-1 text-dark-text3 hover:text-red-500" aria-label="Remove number">
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="flex gap-1">
                    <input value={n.now} onChange={(e) => setNum(i, { now: e.target.value })} className={input} placeholder="Now" />
                    <input value={n.target} onChange={(e) => setNum(i, { target: e.target.value })} className={input} placeholder="Target" />
                  </div>
                  <input value={n.note ?? ""} onChange={(e) => setNum(i, { note: e.target.value })} className={input} placeholder="Source / note" />
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 text-[15px] font-medium text-dark-text3">
                    <Gauge size={13} /> {n.label}
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold tabular-nums text-dark-text">{n.now}</span>
                    <span className="text-[15px] text-dark-text3">target {n.target}</span>
                  </div>
                  {n.note && <div className="mt-0.5 truncate text-[13px] text-dark-text3">{n.note}</div>}
                </>
              )}
            </div>
          ))}
          {editing && (
            <button type="button" onClick={() => setDraft({ ...draft, numbers: [...numbers, { label: "", now: "", target: "", note: "" }] })} className={`${card} flex items-center justify-center gap-1 border-dashed px-4 py-3 text-[15px] text-dark-text3 hover:text-dark-text`}>
              <Plus size={14} /> Add a number
            </button>
          )}
        </div>
      )}

      {board ? (
        <PageTaskViews
          board={board}
          connectionKey={connectionKey}
          tasks={planTasks}
          newTaskStyle={`Audit: ${page}:plan:new`}
          storageKey={`v2:${page}:plan`}
          toolbar={<span className="text-[15px] font-semibold text-dark-text">Big moves and take-overs</span>}
          emptyText="No plan items yet. Press “New task” to add the first big move."
        />
      ) : (
        <div className={`${card} px-4 py-10 text-center text-[15px] text-dark-text3`}>Loading the plan…</div>
      )}

      {(stop.length > 0 || editing) && (
        <div className={`${card} p-4`}>
          <div className={`${h3} mb-2 flex items-center gap-1.5`}>
            <Ban size={13} className="text-red-500" /> We stopped doing
          </div>
          <ul className="grid gap-2 md:grid-cols-2">
            {stop.map((s, i) => (
              <li key={i} className="rounded-lg bg-dark-bg px-3 py-2">
                {editing ? (
                  <div className="space-y-1">
                    <div className="flex items-center gap-1">
                      <input value={s.t} onChange={(e) => setStop(i, { t: e.target.value })} className={input} placeholder="What we stopped" />
                      <button type="button" onClick={() => setDraft({ ...draft, stop: stop.filter((_, j) => j !== i) })} className="rounded p-1 text-dark-text3 hover:text-red-500" aria-label="Remove">
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <input value={s.why} onChange={(e) => setStop(i, { why: e.target.value })} className={input} placeholder="Why" />
                  </div>
                ) : (
                  <>
                    <div className="text-[15px] font-medium text-dark-text">{s.t}</div>
                    <div className="text-[15px] text-dark-text3">{s.why}</div>
                  </>
                )}
              </li>
            ))}
            {editing && (
              <li>
                <button type="button" onClick={() => setDraft({ ...draft, stop: [...stop, { t: "", why: "" }] })} className="flex h-full w-full items-center justify-center gap-1 rounded-lg border border-dashed border-dark-border px-3 py-2 text-[15px] text-dark-text3 hover:text-dark-text">
                  <Plus size={14} /> Add one
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

function Person({ icon, role, name }: { icon: ReactNode; role: string; name: string }) {
  return (
    <div className="flex items-center gap-2 text-[15px]">
      <span className="grid h-7 w-7 place-items-center rounded-full bg-dark-bg3">{icon}</span>
      <span className="font-medium text-dark-text">{name}</span>
      <span className="text-dark-text3">· {role}</span>
    </div>
  );
}

function TeamInput({ icon, role, value, onChange }: { icon: ReactNode; role: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-[15px]">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-dark-bg3">{icon}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} className={input} placeholder={role} />
      <span className="shrink-0 text-dark-text3">{role}</span>
    </label>
  );
}

/* ── Audits ─────────────────────────────────────────────────── */

type AuditItem = NonNullable<Workspace["audits"]>[number];

const AUDIT_STATUS: Record<string, [string, string]> = {
  active: ["Running", "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"],
  planned: ["Not started", "bg-dark-bg3 text-dark-text3"],
  paused: ["Paused", "bg-amber-500/10 text-amber-700 dark:text-amber-300"],
  needs: ["Needs access", "bg-red-500/10 text-red-700 dark:text-red-300"],
};
const FREQ: Record<string, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
const newId = () => `au-${Date.now().toString(36)}`;

export function AuditsSection({ ws, checks, canEdit, onSave, page = "page", context = "Audits" }: { ws: Workspace; checks: AuditCheck[]; page?: string; context?: string } & Editable) {
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [view, setView] = useItemView(`v2:${page}:audits:view`, "audit");
  const [popupId, setPopupId] = useState<string | null>(null);
  const [popupEdit, setPopupEdit] = useState(false);
  const audits = [...(ws.audits ?? [])].sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2));
  const save = (list: AuditItem[]) => void onSave({ ...ws, audits: list });
  const patch = (id: string, p: Partial<AuditItem>) => save((ws.audits ?? []).map((a) => (a.id === id ? { ...a, ...p } : a)));
  const remove = (id: string) => {
    if (window.confirm("Remove this audit from the list?")) {
      save((ws.audits ?? []).filter((a) => a.id !== id));
      setPopupId(null);
    }
  };
  const openPopup = (id: string) => {
    setPopupEdit(false);
    setPopupId(id);
  };
  const statusOf = (a: AuditItem) => (AUDIT_STATUS[a.status ?? "planned"] ? a.status ?? "planned" : "planned");
  const statusPill = (a: AuditItem) => {
    const [label, tone] = AUDIT_STATUS[statusOf(a)];
    return canEdit ? (
      <select value={statusOf(a)} onClick={(e) => e.stopPropagation()} onChange={(e) => patch(a.id, { status: e.target.value })} className={`rounded-full border-0 px-2 py-0.5 text-[13px] font-semibold ${tone}`}>
        {Object.entries(AUDIT_STATUS).map(([k, [l]]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    ) : (
      <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${tone}`}>{label}</span>
    );
  };
  const freqText = (a: AuditItem) => FREQ[a.freq ?? ""] ?? a.freq ?? "–";
  const lastRunText = (a: AuditItem) => (a.lastRun ? formatDate(a.lastRun, true) : "Never");
  const auditParts = (a: AuditItem) => (
    <div className="space-y-3 text-[15px]">
      {a.find && <Line label="What it could find" text={a.find} />}
      {a.checks && <Line label="What it checks" text={a.checks} />}
      {a.where && <Line label="Where" text={a.where} />}
      <Line label="How often" text={freqText(a)} />
      <Line label="Last run" text={lastRunText(a)} />
      {a.needs && <Line label="What it needs" text={a.needs} />}
      {a.lastResult && a.lastResult.length > 0 && (
        <div>
          <div className={h3}>Last result</div>
          <ul className="ml-4 list-disc text-dark-text2">{a.lastResult.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      )}
    </div>
  );
  const auditForm = (a: AuditItem) => (
    <div className="grid gap-2 text-[15px] md:grid-cols-2">
      <input value={a.name} onChange={(e) => patch(a.id, { name: e.target.value })} className={`${input} md:col-span-2`} placeholder="Audit name" />
      <input value={a.find ?? ""} onChange={(e) => patch(a.id, { find: e.target.value })} className={`${input} md:col-span-2`} placeholder="What it could find" />
      <select value={a.freq ?? "weekly"} onChange={(e) => patch(a.id, { freq: e.target.value })} className={input}>
        <option value="daily">Daily</option>
        <option value="weekly">Weekly</option>
        <option value="monthly">Monthly</option>
        <option value="Before each send">Before each send</option>
      </select>
      <input type="date" value={a.lastRun ?? ""} onChange={(e) => patch(a.id, { lastRun: e.target.value })} className={input} />
      <input value={a.needs ?? ""} onChange={(e) => patch(a.id, { needs: e.target.value })} className={`${input} md:col-span-2`} placeholder="Accounts or access it needs" />
      <textarea value={a.checks ?? ""} onChange={(e) => patch(a.id, { checks: e.target.value })} rows={2} className="input-field w-full text-[15px]" placeholder="What it checks" />
      <textarea value={a.where ?? ""} onChange={(e) => patch(a.id, { where: e.target.value })} rows={2} className="input-field w-full text-[15px]" placeholder="Where" />
      <textarea value={(a.lastResult ?? []).join("\n")} onChange={(e) => patch(a.id, { lastResult: e.target.value.split("\n").filter(Boolean) })} rows={3} className="input-field w-full text-[15px] md:col-span-2" placeholder="Last result, one line each" />
      <select value={a.priority ?? 2} onChange={(e) => patch(a.id, { priority: Number(e.target.value) })} className={input}>
        <option value={1}>High priority</option>
        <option value={2}>Medium priority</option>
        <option value={3}>Low priority</option>
      </select>
    </div>
  );
  const add = () => {
    const id = newId();
    save([...(ws.audits ?? []), { id, name: "New audit", freq: "weekly", status: "planned", priority: 2 }]);
    setEditing(id);
    setOpen(id);
  };

  return (
    <div className="space-y-4">
      <div className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-3">
          <div>
            <div className="text-[15px] font-semibold text-dark-text">Audits the bot runs</div>
            <div className="text-[15px] text-dark-text3">Biggest money first. What an audit finds shows up as a finding on the right campaign or flow, with a task.</div>
          </div>
          <span className="ml-auto flex items-center gap-3">
            <SavedBy ws={ws} />
            <ViewSwitch value={view} onChange={setView} />
            {canEdit && (
              <button type="button" onClick={add} className="btn-secondary h-8">
                <Plus size={13} /> Add audit
              </button>
            )}
          </span>
        </div>
        {view === "list" && (
          <table className="w-full text-[15px]">
            <thead className="bg-dark-bg">
              <tr>
                {["Audit", "How often", "Last run", "Status"].map((h) => (
                  <th key={h} className="px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {audits.map((a) => (
                <tr key={a.id} onClick={() => openPopup(a.id)} className="cursor-pointer border-t border-dark-border/70 hover:bg-dark-bg3/60">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-dark-text">{a.name}</div>
                    {a.find && <div className="text-[15px] text-dark-text3">{a.find}</div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-dark-text2">{freqText(a)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-dark-text2">{lastRunText(a)}</td>
                  <td className="px-4 py-2.5">{statusPill(a)}</td>
                </tr>
              ))}
              {audits.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-dark-text3">No audits listed yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
        {view === "board" && (
          <div className="p-3">
            <ItemBoard
              columns={Object.entries(AUDIT_STATUS).map(([key, [label, tone]]) => ({ key, label, tone }))}
              items={audits}
              columnOf={statusOf}
              title={(a) => a.name}
              meta={(a) => `${freqText(a)} · last run ${lastRunText(a)}`}
              onOpen={(a) => openPopup(a.id)}
              keyOf={(a) => a.id}
            />
          </div>
        )}
        {view === "audit" && (
        <table className="w-full text-[15px]">
          <thead className="bg-dark-bg">
            <tr>
              {["Audit · what it could find", "How often", "Last run", "What it needs", "Status", ""].map((h) => (
                <th key={h} className="px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {audits.map((a) => {
              const [label, tone] = AUDIT_STATUS[a.status ?? "planned"] ?? AUDIT_STATUS.planned;
              const isOpen = open === a.id;
              const isEdit = editing === a.id;
              return (
                <Fragment key={a.id}>
                  <tr onClick={() => !isEdit && setOpen(isOpen ? null : a.id)} className={`border-t border-dark-border/70 ${isEdit ? "" : "cursor-pointer hover:bg-dark-bg3/60"}`}>
                    <td className="px-4 py-2.5">
                      {isEdit ? (
                        <div className="space-y-1">
                          <input value={a.name} onChange={(e) => patch(a.id, { name: e.target.value })} className={input} placeholder="Audit name" />
                          <input value={a.find ?? ""} onChange={(e) => patch(a.id, { find: e.target.value })} className={input} placeholder="What it could find" />
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-1.5 font-medium text-dark-text">
                            <ChevronDown size={14} className={`text-dark-text3 transition-transform ${isOpen ? "" : "-rotate-90"}`} />
                            {a.name}
                          </div>
                          {a.find && <div className="pl-5 text-[15px] text-dark-text3">{a.find}</div>}
                        </>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-dark-text2">
                      {isEdit ? (
                        <select value={a.freq ?? "weekly"} onChange={(e) => patch(a.id, { freq: e.target.value })} className={input}>
                          <option value="daily">Daily</option>
                          <option value="weekly">Weekly</option>
                          <option value="monthly">Monthly</option>
                          <option value="Before each send">Before each send</option>
                        </select>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <CalendarClock size={13} className="text-dark-text3" />
                          {FREQ[a.freq ?? ""] ?? a.freq ?? "–"}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-dark-text2">
                      {isEdit ? <input type="date" value={a.lastRun ?? ""} onChange={(e) => patch(a.id, { lastRun: e.target.value })} className={input} /> : a.lastRun ? formatDate(a.lastRun, true) : "Never"}
                    </td>
                    <td className="max-w-[320px] px-4 py-2.5 text-[15px] text-dark-text2">
                      {isEdit ? (
                        <input value={a.needs ?? ""} onChange={(e) => patch(a.id, { needs: e.target.value })} className={input} placeholder="Accounts or access it needs" />
                      ) : (
                        <>
                          {a.status === "needs" && <KeyRound size={12} className="mr-1 inline text-red-500" />}
                          {a.needs ?? "–"}
                        </>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {canEdit ? (
                        <select value={a.status ?? "planned"} onClick={(e) => e.stopPropagation()} onChange={(e) => patch(a.id, { status: e.target.value })} className={`rounded-full border-0 px-2 py-0.5 text-[13px] font-semibold ${tone}`}>
                          {Object.entries(AUDIT_STATUS).map(([k, [l]]) => (
                            <option key={k} value={k}>
                              {l}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${tone}`}>{label}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-right">
                      {canEdit && (
                        <span className="inline-flex gap-1" onClick={(e) => e.stopPropagation()}>
                          <button type="button" onClick={() => setEditing(isEdit ? null : a.id)} className="rounded p-1 text-dark-text3 hover:text-dark-text" aria-label={isEdit ? "Done" : "Edit"}>
                            {isEdit ? <X size={14} /> : <Pencil size={14} />}
                          </button>
                          <button type="button" onClick={() => remove(a.id)} className="rounded p-1 text-dark-text3 hover:text-red-500" aria-label="Remove">
                            <Trash2 size={14} />
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                  {(isOpen || isEdit) && (
                    <tr className="bg-dark-bg/60">
                      <td colSpan={6} className="px-10 py-3 text-[15px]">
                        {isEdit ? (
                          <div className="grid gap-2 md:grid-cols-2">
                            <label className="block">
                              <span className={h3}>What it checks</span>
                              <textarea value={a.checks ?? ""} onChange={(e) => patch(a.id, { checks: e.target.value })} rows={2} className="input-field w-full text-[15px]" />
                            </label>
                            <label className="block">
                              <span className={h3}>Where</span>
                              <textarea value={a.where ?? ""} onChange={(e) => patch(a.id, { where: e.target.value })} rows={2} className="input-field w-full text-[15px]" />
                            </label>
                            <label className="block md:col-span-2">
                              <span className={h3}>Last result · one line each</span>
                              <textarea value={(a.lastResult ?? []).join("\n")} onChange={(e) => patch(a.id, { lastResult: e.target.value.split("\n").filter(Boolean) })} rows={3} className="input-field w-full text-[15px]" />
                            </label>
                            <label className="block">
                              <span className={h3}>Priority</span>
                              <select value={a.priority ?? 2} onChange={(e) => patch(a.id, { priority: Number(e.target.value) })} className={input}>
                                <option value={1}>High</option>
                                <option value={2}>Medium</option>
                                <option value={3}>Low</option>
                              </select>
                            </label>
                          </div>
                        ) : (
                          <>
                            {a.checks && <Line label="What it checks" text={a.checks} />}
                            {a.where && <Line label="Where" text={a.where} />}
                            {a.lastResult && a.lastResult.length > 0 && (
                              <div className="mt-2">
                                <div className={h3}>Last result</div>
                                <ul className="ml-4 list-disc text-dark-text2">{a.lastResult.map((r) => <li key={r}>{r}</li>)}</ul>
                              </div>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {audits.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-dark-text3">
                  No audits listed yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        )}
      </div>

      <ItemPopup
        rows={audits.map((a) => asRow(a.id, a.name))}
        openId={popupId}
        page={page}
        context={context}
        kind="Audit"
        onOpen={openPopup}
        onClose={() => { setPopupId(null); setPopupEdit(false); }}
        subtitle={(r) => {
          const a = audits.find((x) => x.id === r.id);
          return a ? statusPill(a) : null;
        }}
        render={(r) => {
          const a = audits.find((x) => x.id === r.id);
          if (!a) return null;
          return (
            <div className="space-y-4">
              {canEdit && (
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setPopupEdit((e) => !e)} className="btn-secondary inline-flex h-8 items-center gap-1">
                    {popupEdit ? <><X size={13} /> Done</> : <><Pencil size={13} /> Edit</>}
                  </button>
                  <button type="button" onClick={() => remove(a.id)} className="btn-secondary inline-flex h-8 items-center gap-1 text-red-600">
                    <Trash2 size={13} /> Remove
                  </button>
                </div>
              )}
              {popupEdit ? auditForm(a) : auditParts(a)}
            </div>
          );
        }}
      />

      <div className={`${card} overflow-hidden`}>
        <div className="border-b border-dark-border px-4 py-3">
          <div className="text-[15px] font-semibold text-dark-text">Automatic checks on this page</div>
          <div className="text-[15px] text-dark-text3">Run on every campaign and flow each time the data refreshes. These set the Problem / Needs attention status.</div>
        </div>
        <ul>
          {checks.map((c) => {
            const fix = typeof c.fix === "function" ? null : c.fix;
            return (
              <li key={c.key} className="flex flex-wrap items-start gap-3 border-t border-dark-border/70 px-4 py-2.5 first:border-t-0">
                <HealthBadge health={c.severity} />
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-medium text-dark-text">{c.label}</div>
                  {fix && fix.length > 0 && <div className="text-[15px] text-dark-text3">Fix: {fix[0]}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function Line({ label, text }: { label: string; text: string }) {
  return (
    <div className="mb-1">
      <span className="font-semibold text-dark-text">{label}: </span>
      <span className="text-dark-text2">{text}</span>
    </div>
  );
}

/* ── Skills ─────────────────────────────────────────────────── */

type Skill = NonNullable<Workspace["skills"]>[number];

const SKILL_STATUS: Record<string, [string, string]> = {
  draft: ["Draft", "bg-dark-bg3 text-dark-text2"],
  testing: ["Testing", "bg-amber-500/10 text-amber-700 dark:text-amber-300"],
  ready: ["Ready", "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"],
  need: ["Still to learn", "bg-red-500/10 text-red-700 dark:text-red-300"],
};

export function SkillsSection({ ws, canEdit, onSave, page = "page", context = "Skills", allStores = [], people = [] }: { ws: Workspace; page?: string; context?: string; allStores?: string[]; people?: string[] } & Editable) {
  const [view, setView] = useItemView(`v2:${page}:skills:view`, "list");
  const [openTitle, setOpenTitle] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const skills = [...(ws.skills ?? [])].sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2));
  const save = (list: Skill[]) => void onSave({ ...ws, skills: list });
  const patch = (title: string, p: Partial<Skill>) => save((ws.skills ?? []).map((s) => (s.title === title ? { ...s, ...p } : s)));
  const remove = (title: string) => {
    if (window.confirm(`Remove the skill “${title}”?`)) {
      save((ws.skills ?? []).filter((s) => s.title !== title));
      setOpenTitle(null);
    }
  };
  const add = () => {
    const title = `New skill ${(ws.skills?.length ?? 0) + 1}`;
    save([...(ws.skills ?? []), { title, skillStatus: "draft", priority: 2, steps: [], stores: [] }]);
    setEditing(title);
    setOpenTitle(title);
  };
  const open = (title: string) => {
    setEditing(null);
    setOpenTitle(title);
  };
  const toggle = (title: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });

  const statusPill = (s: Skill) => {
    const [label, tone] = SKILL_STATUS[s.skillStatus ?? "draft"] ?? SKILL_STATUS.draft;
    return canEdit ? (
      <select value={s.skillStatus ?? "draft"} onClick={(e) => e.stopPropagation()} onChange={(e) => patch(s.title, { skillStatus: e.target.value })} className={`rounded-full border-0 px-2 py-0.5 text-[13px] font-semibold ${tone}`}>
        {Object.entries(SKILL_STATUS).map(([k, [l]]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    ) : (
      <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${tone}`}>{label}</span>
    );
  };
  const stores = (s: Skill) =>
    s.stores && s.stores.length > 0 ? (
      <span className="flex flex-nowrap gap-1 whitespace-nowrap">
        {s.stores.map((st) => (
          <span key={st} className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[13px] font-bold text-indigo-700 dark:text-indigo-300">
            {st}
          </span>
        ))}
      </span>
    ) : (
      <span className="text-dark-text3">–</span>
    );
  const lastRun = (s: Skill) => (s.lastRun ? `Last run ${formatDate(s.lastRun, true)}` : "Not run yet");
  // The skill's sub-sections, shown in the Audit view and the pop-up.
  const parts = (s: Skill) => (
    <div className="space-y-3 text-[15px]">
      {(s.summary || s.why) && <Line label="What it does" text={s.summary || s.why || ""} />}
      {s.ask && <Line label="Say" text={`“${s.ask}”`} />}
      {s.steps && s.steps.length > 0 && (
        <div>
          <div className={h3}>Steps · who does what</div>
          <div className="mt-1"><SkillSteps steps={s.steps} canEdit={canEdit} onChange={(next) => patch(s.title, { steps: next })} /></div>
        </div>
      )}
      {s.rules && s.rules.length > 0 && (
        <div>
          <div className={h3}>Rules</div>
          <ul className="ml-5 mt-1 list-disc text-dark-text2">{s.rules.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {!s.summary && !s.why && !s.ask && !s.steps?.length && !s.rules?.length && <p className="text-dark-text3">Nothing written for this skill yet.</p>}
    </div>
  );
  const form = (s: Skill) => (
    <div className="space-y-2 text-[15px]">
      <input value={s.title} onChange={(e) => { patch(s.title, { title: e.target.value }); setEditing(e.target.value); setOpenTitle(e.target.value); }} className="input-field h-8 w-full text-[17px] font-semibold" placeholder="Skill name" />
      <input value={(s.stores ?? []).join(", ")} onChange={(e) => patch(s.title, { stores: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} className={input} placeholder="Stores, e.g. TDO, KOS" />
      <textarea value={s.summary ?? s.why ?? ""} onChange={(e) => patch(s.title, { summary: e.target.value })} rows={2} className="input-field w-full text-[15px]" placeholder="What it does" />
      <input value={s.ask ?? ""} onChange={(e) => patch(s.title, { ask: e.target.value })} className={input} placeholder="What to say to run it" />
      <SkillSteps steps={s.steps} canEdit={canEdit} onChange={(next) => patch(s.title, { steps: next })} />
      <textarea value={(s.rules ?? []).join("\n")} onChange={(e) => patch(s.title, { rules: e.target.value.split("\n").filter(Boolean) })} rows={2} className="input-field w-full text-[15px]" placeholder="Rules, one per line" />
    </div>
  );
  const th = "px-4 py-2 text-left text-[13px] font-semibold uppercase tracking-wide text-dark-text3";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <SavedBy ws={ws} />
        <span className="ml-auto flex items-center gap-2">
          <ViewSwitch value={view} onChange={setView} />
          {canEdit && (
            <button type="button" onClick={add} className="btn-secondary h-8">
              <Plus size={13} /> Add skill
            </button>
          )}
        </span>
      </div>

      <Routines skills={skills} canEdit={canEdit} onTick={(title, runs, lastRun) => patch(title, { runs, lastRun })} onOpen={open} />

      {skills.length === 0 && <div className={`${card} px-4 py-10 text-center text-[15px] text-dark-text3`}>No skills yet.</div>}

      {skills.length > 0 && view === "list" && (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-[15px]">
            <thead className="bg-dark-bg">
              <tr>
                {["Skill", "How often", "Stores", "Status", "Last run"].map((h) => <th key={h} className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {skills.map((s) => (
                <tr key={s.title} onClick={() => open(s.title)} className="cursor-pointer border-t border-dark-border/70 hover:bg-dark-bg3/60">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-dark-text">{s.title}</span>
                      {s.taskId && <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[13px] font-semibold text-indigo-700 dark:text-indigo-300">from task #{s.taskId}</span>}
                      {s.routine && s.routine !== "none" && (
                        <span className="rounded-full px-2 py-0.5 text-[13px] font-semibold text-white" style={{ background: ROUTINE_COLOR[s.routine as Routine] }}>{ROUTINE_LABEL[s.routine as Routine]}</span>
                      )}
                    </div>
                    {(s.summary || s.why) && <div className="max-w-[380px] truncate text-[15px] text-dark-text3">{s.summary || s.why}</div>}
                  </td>
                  <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <select value={s.routine ?? "none"} disabled={!canEdit} onChange={(e) => patch(s.title, { routine: e.target.value as Routine })}
                        className="h-7 rounded-md border border-dark-border bg-transparent px-1.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60 disabled:opacity-60" aria-label="How often">
                        {ROUTINES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                      </select>
                      {s.routine === "weekly" && (
                        <select value={s.weekday ?? 1} disabled={!canEdit} onChange={(e) => patch(s.title, { weekday: Number(e.target.value) })}
                          className="h-7 rounded-md border border-dark-border bg-transparent px-1.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60" aria-label="Day of the week">
                          {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
                        </select>
                      )}
                      {s.routine === "monthly" && (
                        <select value={s.monthday ?? 1} disabled={!canEdit} onChange={(e) => patch(s.title, { monthday: Number(e.target.value) })}
                          className="h-7 rounded-md border border-dark-border bg-transparent px-1.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60" aria-label="Day of the month">
                          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>Day {d}</option>)}
                        </select>
                      )}
                      {s.routine === "once" && (
                        <input type="date" value={s.on ?? ""} disabled={!canEdit} onChange={(e) => patch(s.title, { on: e.target.value })}
                          className="h-7 rounded-md border border-dark-border bg-transparent px-1.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60" aria-label="Date" />
                      )}
                      {s.routine && s.routine !== "none" && <span className="text-[13px] text-dark-text3">{dueText(s)}</span>}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">{stores(s)}</td>
                  <td className="px-4 py-2.5">{statusPill(s)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-dark-text2">{lastRun(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {skills.length > 0 && view === "board" && (
        <ItemBoard
          columns={Object.entries(SKILL_STATUS).map(([key, [label, tone]]) => ({ key, label, tone }))}
          items={skills}
          columnOf={(s) => (SKILL_STATUS[s.skillStatus ?? "draft"] ? s.skillStatus ?? "draft" : "draft")}
          title={(s) => s.title}
          meta={(s) => (s.stores?.length ? s.stores.join(", ") : lastRun(s))}
          onOpen={(s) => open(s.title)}
          keyOf={(s) => s.title}
        />
      )}

      {skills.length > 0 && view === "audit" && (
        <div className={`${card} overflow-hidden`}>
          {skills.map((s) => {
            const isOpen = expanded.has(s.title);
            return (
              <div key={s.title} className="border-t border-dark-border/70 first:border-t-0">
                <div onClick={() => toggle(s.title)} className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-2.5 hover:bg-dark-bg3/60">
                  <ChevronDown size={14} className={`text-dark-text3 transition-transform ${isOpen ? "" : "-rotate-90"}`} />
                  <span className="font-medium text-dark-text">{s.title}</span>
                  {stores(s)}
                  <span className="ml-auto flex items-center gap-3">
                    {statusPill(s)}
                    <button type="button" onClick={(e) => { e.stopPropagation(); open(s.title); }} className="text-[15px] font-semibold text-dark-accent">Open</button>
                  </span>
                </div>
                {isOpen && <div className="bg-dark-bg/60 px-10 py-3">{parts(s)}</div>}
              </div>
            );
          })}
        </div>
      )}

      <ItemPopup
        rows={skills.map((s) => asRow(s.title, s.title))}
        openId={openTitle}
        page={page}
        context={context}
        kind="Skill"
        onOpen={open}
        onClose={() => { setOpenTitle(null); setEditing(null); }}
        subtitle={(r) => {
          const s = skills.find((x) => x.title === r.id);
          return s ? <span className="flex flex-wrap items-center gap-1.5">{statusPill(s)}{stores(s)}</span> : null;
        }}
        third={(r) => {
          const s = skills.find((x) => x.title === r.id);
          return s ? { label: "Skill", content: <SkillWork skill={s} people={people} canEdit={canEdit} onPatch={(p) => patch(s.title, p)} /> } : undefined;
        }}
        render={(r) => {
          const s = skills.find((x) => x.title === r.id);
          if (!s) return null;
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <input value={s.title} disabled={!canEdit}
                  onChange={(e) => { patch(s.title, { title: e.target.value }); setOpenTitle(e.target.value); }}
                  className="input-field h-9 flex-1 text-[17px] font-semibold" placeholder="Skill name" />
                <span className="text-[13px] text-dark-text3">{lastRun(s)}</span>
                {canEdit && (
                  <button type="button" onClick={() => remove(s.title)} className="btn-secondary inline-flex h-9 items-center gap-1 text-red-600">
                    <Trash2 size={13} /> Remove
                  </button>
                )}
              </div>
              <SkillOverview skill={s} stores={allStores} canEdit={canEdit}
                onPatch={(p) => patch(s.title, p)}
                onTick={() => patch(s.title, tickRuns(s))} />
            </div>
          );
        }}
      />
    </div>
  );
}

/* ── Routines: skills set to run daily, weekly or monthly ─────── */

/** Work that never goes away: one row per routine, ticked off each period. */
function Routines({ skills, canEdit, onTick, onOpen }: {
  skills: Skill[]; canEdit: boolean;
  onTick: (title: string, runs: string[], lastRun: string | undefined) => void;
  onOpen: (title: string) => void;
}) {
  const bands: Routine[] = ["daily", "weekly", "monthly", "once"];
  const live = skills.filter((s) => s.routine && s.routine !== "none");
  if (live.length === 0) return null;
  return (
    <div className="space-y-2">
      {bands.map((band) => {
        const list = live.filter((s) => s.routine === band);
        if (!list.length) return null;
        return (
          <div key={band} className={`${card} overflow-hidden`}>
            <div className="flex items-center gap-2 border-b border-dark-border px-4 py-2">
              <span className="rounded-full px-2 py-0.5 text-[13px] font-bold uppercase tracking-wide text-white" style={{ background: ROUTINE_COLOR[band] }}>{ROUTINE_LABEL[band]}</span>
              <span className="ml-auto text-[13px] text-dark-text3">{list.length}</span>
            </div>
            {list.map((s) => {
              const done = doneThisPeriod(s.runs, band);
              const run = streak(s.runs, band);
              return (
                <div key={s.title} className="flex flex-wrap items-center gap-3 border-t border-dark-border/70 px-4 py-2.5 first:border-t-0">
                  <button type="button" onClick={() => onOpen(s.title)} className="text-left font-medium text-dark-text hover:underline">{s.title}</button>
                  <span className="text-[13px] text-dark-text3">{whenText(s)}</span>
                  {s.taskId && <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[13px] font-semibold text-indigo-700 dark:text-indigo-300">task #{s.taskId}</span>}
                  <span className="flex gap-1">
                    {(band === "once" ? [] : recentPeriods(band, band === "daily" ? 7 : 6)).map((pd, i, l) => {
                      const hit = (s.runs ?? []).includes(pd.key);
                      return <span key={pd.key} className={`inline-flex h-6 min-w-[26px] items-center justify-center rounded-md px-1.5 text-[13px] font-semibold ${hit ? "bg-emerald-500 text-white" : "bg-dark-bg3 text-dark-text3"} ${i === l.length - 1 ? "ring-2 ring-dark-accent" : ""}`}>{pd.label}</span>;
                    })}
                  </span>
                  {run > 1 && <span className="text-[13px] text-dark-text3">🔥 {run} in a row</span>}
                  <span className="ml-auto flex items-center gap-3">
                    <span className={`text-[13px] font-semibold ${done ? "text-emerald-600 dark:text-emerald-400" : isLate(s) ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400"}`}>{dueText(s)}</span>
                    {canEdit && (
                      <button type="button"
                        onClick={() => {
                          const key = periodKey(band);
                          const runs = s.runs ?? [];
                          onTick(s.title, runs.includes(key) ? runs.filter((r) => r !== key) : [...runs, key], runs.includes(key) ? s.lastRun : new Date().toISOString());
                        }}
                        className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[13px] font-semibold ${done ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-dark-accent text-white"}`}>
                        {done ? "Done" : "Mark done"}
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
