/**
 * Subtasks that collect the work data a manager needs, in the pop-up template:
 * who does each step (bot, a person, an approval), how long it should take and
 * how long it took (with a timer), flags, priority, notes, where to do it, the
 * roadblock that stopped it and each report on it. Every subtask opens in the
 * same pop-up as everything else. The data is the task's own Task Management
 * steps, so the end-of-day report can be written from it.
 */
import { AlertTriangle, Clock, ExternalLink, Flag, Link2, ListChecks, MessageSquare, Pencil, Play, Plus, Square, ThumbsUp } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { assigneeChoices, newClientId, STEP_PRIORITIES, STEP_STATUSES, type BoardResponse, type Step } from "../../components/task_management/model";
import { tasksForProduct } from "../../components/custom-pages/productTaskTabsModel";
import { errorMessage, useApplyOpsMutation, useCreateTaskMutation, useGetBoardConnectionQuery, useGetBoardQuery, useGetTaskQuery } from "../../store/taskManagementApi";
import { Popup } from "../popup/Popup";
import { MainTaskLink } from "./MainTask";
import { Segmented } from "../ui/Controls";
import { asRow } from "../workspace/ItemViews";

type Roadblock = { reason: string; waiting_on?: string | null; opened_at?: string; opened_by?: string | null; resolved_at?: string | null; resolution?: string | null; minutes_lost?: number | null };
type Signoff = { who: string; decision: "waiting" | "approved" | "no" | "need_info" | "done"; comment: string; at: string };
type Report = { id: string; at?: string; by?: string | null; text: string; qty?: number | null; minutes?: number | null; proof?: string | null };
type WorkStep = Step & { planned_minutes?: number | null; actual_minutes?: number | null; timer_started_at?: string | null; doer?: "bot" | "human" | "approval" | null; approver?: string | null; flags?: string[]; where_url?: string | null; roadblock?: Roadblock | null; reports?: Report[]; why?: string | null; how?: string | null; signoffs?: Signoff[] };

const FLAGS = ["Urgent", "Needs review", "Customer issue", "Waiting on vendor", "Bug", "Good idea"];
const DOER: Record<string, [string, string]> = {
  bot: ["Bot", "bg-teal-500/10 text-teal-700 dark:text-teal-300"],
  human: ["Person", "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"],
  approval: ["Needs approval", "bg-amber-500/10 text-amber-700 dark:text-amber-300"],
};
const PRIO_EMOJI: Record<string, string> = { Urgent: "🔥", High: "🔴", Medium: "🟡", Low: "🟢" };
const prio = (p?: string | null) => (p && PRIO_EMOJI[p] ? `${PRIO_EMOJI[p]} ${p}` : "–");
/** "Who does it" is one choice: the bot, or the person it's assigned to. */
const whoValue = (s: WorkStep) => (s.doer === "bot" ? "bot" : s.assignee ?? "");
const whoChange = (v: string): Record<string, unknown> => (v === "bot" ? { doer: "bot", assignee: null } : v ? { doer: "human", assignee: v } : { doer: null, assignee: null });
const whoLabel = (s: WorkStep) => (s.doer === "bot" ? "🤖 Bot" : s.assignee ? `👤 ${s.assignee}` : "–");
const STATUS_TONE: Record<string, string> = { Open: "bg-slate-400", "Working on it": "bg-indigo-500", Stuck: "bg-red-500", Done: "bg-emerald-500" };
/** One emoji per status, so a sheet can be read without reading it. */
const STATUS_EMOJI: Record<string, string> = { Open: "⚪", "Working on it": "🔨", Stuck: "🚧", Done: "✅" };
const statusLabel = (s: string) => `${STATUS_EMOJI[s] ?? "⚪"} ${s}`;
const box = "h-9 w-full rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60 disabled:opacity-60";
const mins = (n?: number | null) => (n == null ? "–" : n >= 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n} min`);
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
const minutesSince = (iso?: string | null) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)) : 0);


/** Dummy subtasks for a record with no real task yet (nothing is saved). */
const ago = (m: number) => new Date(Date.now() - m * 60000).toISOString().replace(/\.\d+Z$/, "Z");
function sampleSteps(title: string): WorkStep[] {
  return [
    { id: "d1", text: `Check stock and photos for ${title}`, status: "Done", priority: "High", assignee: "Shweta", doer: "human", planned_minutes: 30, actual_minutes: 25, flags: ["Needs review"], reports: [{ id: "r1", at: ago(300), by: "Shweta", text: "Checked 12 styles, 2 need new photos", qty: 12, minutes: 25 }] } as WorkStep,
    { id: "d2", text: "Bot writes the new product titles", status: "Done", priority: "Medium", doer: "bot", planned_minutes: 10, actual_minutes: 6, reports: [{ id: "r2", at: ago(200), by: "Bot", text: "Wrote 12 titles", qty: 12, minutes: 6 }] } as WorkStep,
    { id: "d3", text: "Update prices on all stores", status: "Working on it", priority: "High", assignee: "Farzan", doer: "human", planned_minutes: 45, actual_minutes: 20, timer_started_at: ago(12), flags: ["Urgent"] } as WorkStep,
    { id: "d4", text: "Order 2 missing sizes from vendor", status: "Stuck", priority: "Medium", assignee: "Prabhdeep", doer: "human", planned_minutes: 20, actual_minutes: 15, flags: ["Waiting on vendor"], roadblock: { reason: "Vendor has not replied about sizes", waiting_on: "Vendor", opened_at: ago(600), opened_by: "Prabhdeep" } } as WorkStep,
    { id: "d5", text: "Approve the final listing", status: "Open", priority: "Medium", approver: "Frank", doer: "approval", planned_minutes: 10 } as WorkStep,
  ];
}

/** Subtasks for a pop-up whose record has a task by style; with no task, dummy subtasks. */
export function RecordSubtasks({ style, title, taskId: fixedId }: { style: string; title: string; taskId?: number }) {
  const { data: connection } = useGetBoardConnectionQuery(undefined);
  const connectionKey = connection?.connection_key ?? "";
  const { currentData: board } = useGetBoardQuery(connectionKey, { skip: !connectionKey });
  const mine = useMemo(() => tasksForProduct(board?.tasks ?? [], style), [board?.tasks, style]);
  const [picked] = useState<number | null>(null);
  const taskId = fixedId ?? (picked && mine.some((t) => t.id === picked) ? picked : mine[0]?.id);
  if (!board) return <p className="p-4 text-[15px] text-dark-text3">Loading…</p>;
  // The task's one main place, worked out from its style ("Audit: <page>:<row>").
  const page = /^audit:\s*([^:]+):/i.exec(style)?.[1] ?? "";
  // Made-up subtasks belong to the template preview only: a real record with no task says so.
  if (!taskId) return page === "template" ? <SampleSubtasks title={title} board={board} /> : <NoTaskYet title={title} style={style} board={board} connectionKey={connectionKey} />;
  // Everything in one area: a record with several tasks shows them all, one under
  // the other, instead of chips you have to click between.
  const shown = fixedId ? mine.filter((t) => t.id === taskId) : mine;
  return (
    <div className="space-y-5">
      {(shown.length ? shown : [{ id: taskId, image_label: title }]).map((t) => (
        <section key={t.id} className="space-y-2">
          {shown.length > 1 && (
            <div className="flex items-center gap-2 border-b border-dark-border pb-1.5">
              <h3 className="min-w-0 flex-1 truncate text-[17px] font-semibold text-dark-text" title={t.image_label}>{t.image_label}</h3>
              {page && <MainTaskLink page={page} taskId={t.id} />}
            </div>
          )}
          {shown.length <= 1 && page && <div className="flex justify-end"><MainTaskLink page={page} taskId={t.id} /></div>}
          <SubtaskWork taskId={t.id} board={board} connectionKey={connectionKey} />
        </section>
      ))}
    </div>
  );
}

/** A real record with no task yet: nothing made up, just the one button that starts it. */
function NoTaskYet({ title, style, board, connectionKey }: { title: string; style: string; board: BoardResponse; connectionKey: string }) {
  const [createTask, { isLoading }] = useCreateTaskMutation();
  const [error, setError] = useState("");
  const list = board.lists.find((l) => /^to\s?do$/i.test(l.title))?.title ?? board.lists[0]?.title ?? "TODO";
  return (
    <div className="rounded-xl border border-dashed border-dark-border p-8 text-center">
      <p className="text-[15px] text-dark-text3">No task on {title} yet.</p>
      {board.me.can_create && (
        <button
          type="button"
          disabled={isLoading}
          onClick={() => void createTask({ connectionKey, label: title, style, board_list: list }).unwrap().catch((e) => setError(errorMessage(e)))}
          className="btn-primary mt-3 h-9"
        >
          {isLoading ? "Starting…" : "Start a task for this"}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-[15px] text-red-500">{error}</p>}
    </div>
  );
}

function SampleSubtasks({ title, board }: { title: string; board: BoardResponse }) {
  const [steps, setSteps] = useState<WorkStep[]>(() => sampleSteps(title));
  return (
    <div className="space-y-2">
      <SubtaskList
        steps={steps}
        can
        people={assigneeChoices(board)}
        me={board.me.name}
        error=""
        onUpdate={(path, v) => setSteps((all) => patchAt(all, path, (s) => ({ ...s, ...v } as WorkStep)))}
        onAdd={(text, parent) => setSteps((all) => {
          const item = { id: newClientId("s"), text, status: "Open" } as WorkStep;
          return parent ? patchAt(all, [parent], (s) => ({ ...s, subtasks: [...((s.subtasks as WorkStep[] | undefined) ?? []), item] } as WorkStep)) : [...all, item];
        })}
      />
    </div>
  );
}

export function SubtaskWork({ taskId, board, connectionKey }: { taskId: number; board: BoardResponse; connectionKey: string }) {
  const { currentData: detail } = useGetTaskQuery(taskId, { pollingInterval: 20_000, skipPollingIfUnfocused: true });
  const [applyOps] = useApplyOpsMutation();
  const [error, setError] = useState("");
  const steps = (detail?.steps ?? []) as WorkStep[];
  return (
    <SubtaskList
      steps={steps}
      taskTitle={detail?.task.image_label ?? undefined}
      can={board.me.can_edit}
      people={assigneeChoices(board)}
      me={board.me.name}
      error={error}
      onUpdate={(path, value) =>
        void applyOps({ connectionKey, id: taskId, ops: [{ target: "steps", op: "update", path, value }] })
          .unwrap()
          .then(() => setError(""))
          .catch((e) => setError(errorMessage(e)))
      }
      onAdd={(text, parent) =>
        applyOps({ connectionKey, id: taskId, ops: [{ target: "steps", op: "add", ...(parent ? { path: [parent] } : {}), value: { id: newClientId("s"), text } }] })
          .unwrap()
          .then(() => setError(""))
          .catch((e) => setError(errorMessage(e)))
      }
    />
  );
}

function SubtaskList({ steps, taskTitle, can, people, me, error, onUpdate, onAdd }: { steps: WorkStep[]; taskTitle?: string; can: boolean; people: string[]; me: string; error: string; onUpdate: (path: string[], v: Record<string, unknown>) => void; onAdd: (text: string, parent?: string) => unknown }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [newText, setNewText] = useState("");
  const [view, setViewState] = useState<SubtaskView>(() => {
    try {
      const v = localStorage.getItem("v2:subtask-view");
      return v === "board" || v === "list" ? v : "sheet";
    } catch {
      return "sheet";
    }
  });
  const setView = (v: SubtaskView) => { setViewState(v); try { localStorage.setItem("v2:subtask-view", v); } catch { /* private mode */ } };
  const update = (step: WorkStep, v: Record<string, unknown>) => onUpdate([step.id], v);
  const add = () => {
    if (!newText.trim()) return;
    void Promise.resolve(onAdd(newText.trim())).then(() => setNewText(""));
  };

  const open = steps.find((s) => s.id === openId) ?? null;

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-[15px] text-red-500">{error}</p>}
      <div className="flex justify-end">
        <Segmented options={[{ key: "sheet", label: "Sheet" }, { key: "board", label: "Board" }, { key: "list", label: "List" }]} value={view} onChange={setView} />
      </div>
      {view === "sheet" && <SubtaskSheet steps={steps} onOpen={setOpenId} />}
      {view === "board" && <SubtaskBoard steps={steps} onOpen={setOpenId} />}
      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        {view === "list" && steps.map((s, i) => {
          const status = s.status ?? (s.done ? "Done" : "Open");
          const [dl, dt] = DOER[s.doer ?? ""] ?? [];
          const running = Boolean(s.timer_started_at);
          return (
            <div key={s.id} onClick={() => setOpenId(s.id)} className="flex cursor-pointer flex-wrap items-center gap-3 border-t border-dark-border/70 px-3 py-2.5 first:border-t-0 hover:bg-dark-bg3/60">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_TONE[status] ?? "bg-slate-400"}`} title={status} />
              <span className="w-5 text-[13px] text-dark-text3">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium text-dark-text">{s.text}</span>
                <span className="block truncate text-[13px] text-dark-text3">{[s.assignee, s.approver && `approves: ${s.approver}`, s.due_date && `due ${s.due_date}`].filter(Boolean).join(" · ") || "Not assigned"}</span>
              </span>
              {dl && <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${dt}`}>{dl}</span>}
              {(s.flags ?? []).slice(0, 2).map((f) => <span key={f} className="rounded-full bg-dark-bg3 px-2 py-0.5 text-[13px] text-dark-text2">{f}</span>)}
              {s.roadblock && !s.roadblock.resolved_at && <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2 py-0.5 text-[13px] font-semibold text-red-700 dark:text-red-300"><AlertTriangle size={11} /> Roadblock</span>}
              <span className={`w-28 text-right text-[15px] tabular-nums ${running ? "font-semibold text-indigo-600 dark:text-indigo-300" : "text-dark-text3"}`}>
                {mins((s.actual_minutes ?? 0) + (running ? minutesSince(s.timer_started_at) : 0))} / {mins(s.planned_minutes)}
              </span>
              <span className="w-12 text-right text-[13px] text-dark-text3">{s.reports?.length ? `${s.reports.length} rep.` : ""}</span>
            </div>
          );
        })}
        {steps.length === 0 && <p className="px-4 py-8 text-center text-[15px] text-dark-text3">No subtasks yet. Add the first step below.</p>}
        {can && (
          <div className="flex gap-2 border-t border-dark-border p-2">
            <input value={newText} onChange={(e) => setNewText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Add a step (e.g. Pick 6 new arrivals)" className={box} />
            <button type="button" onClick={add} className="btn-primary inline-flex h-9 items-center gap-1"><Plus size={14} /> Add</button>
          </div>
        )}
      </div>

      <Popup
        ctx={open ? { page: "subtask", row: asRow(open.id, open.text), fields: [], range: { start: "", end: "" }, extras: {} } : null}
        tabs={[
          {
            key: "overview",
            label: "Overview",
            render: () =>
              open ? (
                <StepPage
                  step={open}
                  place={{ task: taskTitle, n: steps.findIndex((x) => x.id === open.id) + 1, of: steps.length }}
                  people={people}
                  me={me}
                  can={can}
                  onChange={(v) => update(open, v)}
                  onChild={(child, v) => onUpdate([open.id, child.id], v)}
                  onAddChild={(text) => onAdd(text, open.id)}
                />
              ) : null,
          },
        ]}
        sequence={steps.map((s) => asRow(s.id, s.text))}
        context="Subtasks"
        kindOf={() => "Subtask"}
        noReview
        onOpen={(r) => setOpenId(r.id)}
        onClose={() => setOpenId(null)}
        noOverviewPins
      />
    </div>
  );
}

/** Change one step anywhere in the tree (a sub-step's path is [parent, child]). */
function patchAt(list: WorkStep[], path: string[], fn: (s: WorkStep) => WorkStep): WorkStep[] {
  const [head, ...rest] = path;
  return list.map((s) => (s.id !== head ? s : rest.length ? ({ ...s, subtasks: patchAt((s.subtasks as WorkStep[] | undefined) ?? [], rest, fn) } as WorkStep) : fn(s)));
}

const chip = "h-7 rounded-md border border-dark-border bg-dark-bg px-1.5 text-[15px] text-dark-text outline-none hover:border-indigo-400 focus:border-indigo-500 disabled:opacity-60";
const mini = "h-7 w-full rounded-md border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text outline-none placeholder:text-dark-text3 focus:border-indigo-500";
const card = "rounded-xl border border-dark-border bg-dark-bg2 p-3";
/** One fact in the facts row: a soft pill holding a borderless control. */
const pill = "inline-flex h-8 items-center gap-1 rounded-lg border border-dark-border bg-dark-bg2 px-2 text-[15px] text-dark-text hover:border-indigo-400";
const bare = "h-7 bg-transparent text-[15px] text-dark-text outline-none disabled:opacity-60";
const head = "mb-2 flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-wide text-dark-text3";

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{label}</span>
      {children}
    </label>
  );
}

/** Who each line of the plan belongs to, read from the tag it starts with. */
const PLAN_TAGS: { key: string; emoji: string; label: string; match: RegExp }[] = [
  { key: "bot", emoji: "🤖", label: "Bot does it", match: /^(🤖|bot\b)/i },
  { key: "access", emoji: "🔑", label: "Access needed", match: /^(🔑|access\b)/i },
  { key: "approval", emoji: "🙋", label: "Someone must say yes", match: /^(🙋|approve|approval\b)/i },
  { key: "person", emoji: "👤", label: "A person does it", match: /^(👤|person\b)/i },
];

const planLines = (how: string) => how.split("\n").map((l) => l.trim()).filter(Boolean);
const tagOf = (line: string) => PLAN_TAGS.find((t) => t.match.test(line));

function HowItWillBeDone({ how, setHow, step, can, onChange, onAddChild }: {
  how: string; setHow: (v: string) => void; step: WorkStep; can: boolean;
  onChange: (v: Record<string, unknown>) => void; onAddChild: (text: string) => unknown;
}) {
  const [editing, setEditing] = useState(false);
  const lines = planLines(how);
  const children = (step.subtasks as WorkStep[] | undefined) ?? [];
  const already = new Set(children.map((c) => c.text.trim()));
  const toAdd = lines.filter((l) => !already.has(l));
  const save = () => { setEditing(false); if (how !== (step.how ?? "")) onChange({ how }); };
  return (
    <section className={card}>
      <div className={head}>
        <ListChecks size={13} /> How it will be done
        <span className="ml-auto flex items-center gap-2">
          {can && lines.length > 0 && toAdd.length > 0 && (
            <button type="button" onClick={() => toAdd.forEach((l) => onAddChild(l))} className="rounded-md bg-indigo-500 px-2 py-0.5 text-[13px] font-semibold normal-case tracking-normal text-white hover:bg-indigo-600">
              Make {toAdd.length} sub-step{toAdd.length === 1 ? "" : "s"} from this
            </button>
          )}
          {can && (
            <button type="button" onClick={() => (editing ? save() : setEditing(true))} className="text-[13px] font-semibold normal-case tracking-normal text-indigo-600 hover:underline dark:text-indigo-300">
              {editing ? "Save" : "Edit"}
            </button>
          )}
        </span>
      </div>
      {editing || !lines.length ? (
        <>
          <textarea
            rows={7}
            value={how}
            disabled={!can}
            autoFocus={editing}
            onChange={(e) => setHow(e.target.value)}
            onBlur={save}
            placeholder={"One line per move. Start a line with 🤖, 🔑, 🙋 or 👤:\n🤖 Bot: what the bot does on its own\n🔑 Access needed: the key or login it still has to be given\n🙋 Approve: what a person has to say yes to, and who\n👤 Person: the part a person does by hand"}
            className={`${mini} h-auto py-1.5 leading-relaxed`}
          />
          <p className="mt-1 text-[13px] text-dark-text3">Each line can become its own sub-step, so the parts the bot can do and the parts it needs you for are separate.</p>
        </>
      ) : (
        <ol className="space-y-1.5">
          {lines.map((line, i) => {
            const tag = tagOf(line);
            const body = tag ? line.replace(/^(\S+)\s*/, "") : line;
            return (
              <li key={`${i}-${line}`} className="flex gap-2 text-[15px] text-dark-text">
                <span className="w-5 shrink-0 text-center" title={tag?.label ?? "Step"}>{tag?.emoji ?? `${i + 1}.`}</span>
                <span className="min-w-0 flex-1">{body}</span>
                {already.has(line) && (() => { const c = children.find((x) => x.text.trim() === line); const st = c ? c.status ?? (c.done ? "Done" : "Open") : "Open"; return <span className="shrink-0 whitespace-nowrap text-[13px] text-dark-text3">{statusLabel(st)}</span>; })()}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Flagged on top so nobody wonders: this is the one place the work is reported. */
function MainTaskStrip({ place }: { place?: { task?: string; n: number; of: number } }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500 px-2.5 py-0.5 font-bold uppercase tracking-wide text-white">⭐ Main task</span>
      <span className="text-dark-text3">All the work on this is reported here.</span>
      {place && place.n > 0 && (
        <span className="ml-auto min-w-0 truncate text-dark-text2" title={place.task}>
          {place.task && <><span className="font-semibold text-dark-text">{place.task}</span> → </>}step {place.n} of {place.of}
        </span>
      )}
    </div>
  );
}

/** Everything about one subtask on one page: details, time, flags, sub-steps, notes, roadblock and reports. */
function StepPage({ step, place, people, me, can, onChange, onChild, onAddChild }: { step: WorkStep; place?: { task?: string; n: number; of: number }; people: string[]; me: string; can: boolean; onChange: (v: Record<string, unknown>) => void; onChild: (child: WorkStep, v: Record<string, unknown>) => void; onAddChild: (text: string) => unknown }) {
  const [text, setText] = useState(step.text);
  const [notes, setNotes] = useState(step.notes ?? "");
  const [where, setWhere] = useState(step.where_url ?? "");
  const [sub, setSub] = useState("");
  const [why, setWhy] = useState(step.why ?? "");
  const [how, setHow] = useState(step.how ?? "");
  const [renaming, setRenaming] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    setText(step.text);
    setNotes(step.notes ?? "");
    setWhere(step.where_url ?? "");
    setWhy(step.why ?? "");
    setHow(step.how ?? "");
  }, [step.id, step.text, step.notes, step.where_url, step.why, step.how]);
  useEffect(() => {
    if (!step.timer_started_at) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [step.timer_started_at]);
  const running = Boolean(step.timer_started_at);
  const spent = (step.actual_minutes ?? 0) + (running ? minutesSince(step.timer_started_at) : 0);
  const plan = step.planned_minutes ?? 0;
  const pct = plan ? Math.min(100, (spent / plan) * 100) : 0;
  const over = plan > 0 && spent > plan;
  const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.round(Number(v))));
  const status = step.status ?? (step.done ? "Done" : "Open");
  const children = (step.subtasks as WorkStep[] | undefined) ?? [];
  const peopleFor = (current?: string | null) => [...new Set([current ?? "", ...people])].filter(Boolean);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-3 lg:col-span-2">
        <MainTaskStrip place={place} />
      </div>
      <div className="min-w-0 space-y-3">
        {renaming && (
          <input
            value={text}
            autoFocus
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            onBlur={() => { if (text.trim() && text !== step.text) onChange({ text: text.trim() }); setRenaming(false); }}
            className={`${mini} h-8 text-[15px] font-semibold`}
          />
        )}

        {/* The facts in one row, no labels: status, priority, who, approver, due, time, link. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={pill} title="Status">
            <select value={status} disabled={!can} onChange={(e) => onChange({ status: e.target.value })} className={bare} aria-label="Status">{STEP_STATUSES.map((x) => <option key={x} value={x}>{statusLabel(x)}</option>)}</select>
          </span>
          <span className={pill} title="Priority">
            <select value={step.priority ?? ""} disabled={!can} onChange={(e) => onChange({ priority: e.target.value || null })} className={bare} aria-label="Priority"><option value="">⚪ No priority</option>{STEP_PRIORITIES.map((x) => <option key={x} value={x}>{prio(x)}</option>)}</select>
          </span>
          <span className={pill} title="Who does it">
            <select value={whoValue(step)} disabled={!can} onChange={(e) => onChange(whoChange(e.target.value))} className={bare} aria-label="Who does it">
              <option value="">👤 Nobody yet</option>
              <option value="bot">🤖 Bot</option>
              {peopleFor(step.assignee).map((p) => <option key={p} value={p}>👤 {p}</option>)}
            </select>
          </span>
          <span className={pill} title="Who approves">
            <select value={step.approver ?? ""} disabled={!can} onChange={(e) => onChange({ approver: e.target.value || null })} className={bare} aria-label="Who approves"><option value="">🙋 No approver</option>{peopleFor(step.approver).map((p) => <option key={p} value={p}>🙋 {p}</option>)}</select>
          </span>
          <span className={pill} title="Due">
            📅<input type="date" value={step.due_date ?? ""} disabled={!can} onChange={(e) => onChange({ due_date: e.target.value || null })} className={`${bare} w-[128px]`} aria-label="Due" />
          </span>
          <span className={`${pill} gap-1.5`} title="Time: worked of planned">
            ⏱
            <input type="number" min={0} defaultValue={spent || ""} key={`a${step.id}${step.actual_minutes}${running}`} disabled={!can || running} onBlur={(e) => num(e.target.value) !== (step.actual_minutes ?? null) && onChange({ actual_minutes: num(e.target.value) })} className={`${bare} w-10 text-right font-semibold tabular-nums ${over ? "text-red-600 dark:text-red-300" : running ? "text-indigo-600 dark:text-indigo-300" : ""}`} aria-label="Minutes worked" placeholder="0" />
            <span className="text-dark-text3">of</span>
            <input type="number" min={0} defaultValue={step.planned_minutes ?? ""} key={`p${step.id}${step.planned_minutes}`} disabled={!can} onBlur={(e) => num(e.target.value) !== (step.planned_minutes ?? null) && onChange({ planned_minutes: num(e.target.value) })} className={`${bare} w-10 text-right tabular-nums`} aria-label="Minutes planned" placeholder="–" />
            <span className="text-dark-text3">min</span>
            <span className="h-1.5 w-14 overflow-hidden rounded-full bg-dark-bg3"><span className={`block h-full rounded-full ${over ? "bg-red-500" : "bg-indigo-500"}`} style={{ width: `${over ? 100 : pct}%` }} /></span>
            {running ? (
              <button type="button" disabled={!can} onClick={() => onChange({ actual_minutes: spent, timer_started_at: null })} title="Stop the timer" className="grid h-6 w-6 place-items-center rounded-full bg-red-500 text-white hover:bg-red-600"><Square size={9} fill="currentColor" /></button>
            ) : (
              <button type="button" disabled={!can} onClick={() => onChange({ timer_started_at: nowIso(), ...(status === "Open" ? { status: "Working on it" } : {}) })} title="Start the timer" className="grid h-6 w-6 place-items-center rounded-full bg-indigo-500 text-white hover:bg-indigo-600"><Play size={9} fill="currentColor" /></button>
            )}
          </span>
          <span className={`${pill} min-w-[150px] flex-1`} title="Where to do it">
            🔗<input value={where} disabled={!can} onChange={(e) => setWhere(e.target.value)} onBlur={() => where !== (step.where_url ?? "") && (where === "" || /^https?:\/\//i.test(where)) && onChange({ where_url: where || null })} placeholder="Where to do it (link)" className={`${bare} min-w-0 flex-1`} aria-label="Where to do it" />
            {step.where_url && <a href={step.where_url} target="_blank" rel="noreferrer" title="Open" className="text-dark-text3 hover:text-dark-text"><ExternalLink size={12} /></a>}
          </span>
        </div>

        {/* Working on it or Stuck: say what's in the way. Open and Done need nothing more. */}
        {(status === "Working on it" || status === "Stuck") && !(step.roadblock && !step.roadblock.resolved_at) && can && (
          <WhatsInTheWay stuck={status === "Stuck"} me={me} onChange={onChange} />
        )}

        {/* What it is: short. */}
        <label className="block">
          <span className="text-[13px] font-semibold uppercase tracking-wide text-dark-text3">What it is</span>
          <textarea
            rows={2}
            value={why}
            disabled={!can}
            onChange={(e) => setWhy(e.target.value)}
            onBlur={() => why !== (step.why ?? "") && onChange({ why })}
            placeholder="What this step is and why it needs doing"
            className={`${mini} mt-0.5 h-auto py-1.5`}
          />
        </label>

        {/* How it will be done: the real plan — one line per move, saying who does
            it, what access is needed and where a person has to say yes. Each line
            can become a sub-step. */}
        <HowItWillBeDone how={how} setHow={setHow} step={step} can={can} onChange={onChange} onAddChild={onAddChild} />

        <div className="flex flex-wrap items-center gap-1">
          {FLAGS.map((f) => {
            const on = (step.flags ?? []).includes(f);
            return (
              <button key={f} type="button" disabled={!can} aria-pressed={on} onClick={() => onChange({ flags: on ? (step.flags ?? []).filter((x) => x !== f) : [...(step.flags ?? []), f] })} className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[13px] ${on ? "border-indigo-500 bg-indigo-500 text-white" : "border-dark-border text-dark-text3 hover:text-dark-text"}`}>
                <Flag size={10} /> {f}
              </button>
            );
          })}
          {can && !renaming && <button type="button" onClick={() => setRenaming(true)} title="Rename this subtask" className="ml-auto inline-flex h-6 items-center gap-1 rounded-full px-2 text-[13px] text-dark-text3 hover:text-dark-text"><Pencil size={10} /> Rename</button>}
        </div>

        {/* Sub-steps: a small sheet, each with the same basics */}
        <div className={card}>
          <div className={head}><ListChecks size={12} /> Sub-steps {children.length > 0 && <span className="tabular-nums">· {children.filter((c) => (c.status ?? (c.done ? "Done" : "Open")) === "Done").length}/{children.length}</span>}</div>
          {children.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[15px]">
                <thead>
                  <tr className="text-left text-[13px] uppercase tracking-wide text-dark-text3">
                    <th className="w-6 pb-1" /><th className="pb-1 font-semibold">Sub-step</th><th className="pb-1 font-semibold">Status</th><th className="pb-1 font-semibold">Priority</th><th className="pb-1 font-semibold">Who</th><th className="pb-1 font-semibold">Due</th><th className="pb-1 font-semibold">Min</th>
                  </tr>
                </thead>
                <tbody>
                  {children.map((c) => {
                    const cs = c.status ?? (c.done ? "Done" : "Open");
                    const done = cs === "Done";
                    const set = (v: Record<string, unknown>) => onChild(c, v);
                    return (
                      <tr key={c.id} className="border-t border-dark-border/60 align-middle">
                        <td className="py-1"><input type="checkbox" checked={done} disabled={!can} onChange={() => set({ status: done ? "Open" : "Done" })} className="accent-indigo-500" /></td>
                        <td className={`max-w-[220px] truncate py-1 pr-2 ${done ? "text-dark-text3 line-through" : "text-dark-text"}`} title={c.text}>{c.text}</td>
                        <td className="py-1 pr-1">
                          <select value={cs} disabled={!can} onChange={(e) => set({ status: e.target.value })} className={`${chip} h-6 w-[132px]`}>{STEP_STATUSES.map((x) => <option key={x} value={x}>{statusLabel(x)}</option>)}</select>
                        </td>
                        <td className="py-1 pr-1">
                          <select value={c.priority ?? ""} disabled={!can} onChange={(e) => set({ priority: e.target.value || null })} className={`${chip} h-6 w-[100px]`}><option value="">–</option>{STEP_PRIORITIES.map((x) => <option key={x} value={x}>{prio(x)}</option>)}</select>
                        </td>
                        <td className="py-1 pr-1"><WhoSelect step={c} people={people} can={can} onChange={set} small /></td>
                        <td className="py-1 pr-1"><input type="date" value={c.due_date ?? ""} disabled={!can} onChange={(e) => set({ due_date: e.target.value || null })} className={`${chip} h-6 w-[118px]`} /></td>
                        <td className="py-1"><input type="number" min={0} defaultValue={c.planned_minutes ?? ""} key={`m${c.id}${c.planned_minutes}`} disabled={!can} onBlur={(e) => set({ planned_minutes: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value))) })} className={`${chip} h-6 w-12 text-right`} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {can && (
            <input value={sub} onChange={(e) => setSub(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && sub.trim()) { void Promise.resolve(onAddChild(sub.trim())); setSub(""); } }} placeholder="+ Add a sub-step and press Enter" className={`${mini} mt-1 border-dashed`} />
          )}
        </div>

        <textarea value={notes} disabled={!can} rows={2} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (step.notes ?? "") && onChange({ notes })} className={`${mini} h-auto py-1.5`} placeholder="Notes: how to do it, anything the next person should know" />
      </div>

      <div className="min-w-0 space-y-3">
        <Signoffs step={step} me={me} people={people} can={can} onChange={onChange} />
        <Roadblock step={step} me={me} can={can} onChange={onChange} />
        <Reports step={step} me={me} can={can} onChange={onChange} />
      </div>
    </div>
  );
}

function WhoSelect({ step, people, can, onChange, small }: { step: WorkStep; people: string[]; can: boolean; onChange: (v: Record<string, unknown>) => void; small?: boolean }) {
  const list = [...new Set([step.assignee ?? "", ...people])].filter(Boolean);
  return (
    <select value={whoValue(step)} disabled={!can} onChange={(e) => onChange(whoChange(e.target.value))} className={`${chip} ${small ? "h-6 w-[110px]" : ""}`}>
      <option value="">Nobody</option>
      <option value="bot">🤖 Bot</option>
      {list.map((p) => <option key={p} value={p}>👤 {p}</option>)}
    </select>
  );
}

/** Shown when a step is Working on it or Stuck and nobody has said what's in the way yet. */
function WhatsInTheWay({ stuck, me, onChange }: { stuck: boolean; me: string; onChange: (v: Record<string, unknown>) => void }) {
  const [reason, setReason] = useState("");
  const [waiting, setWaiting] = useState("");
  const save = () => reason.trim() && onChange({ roadblock: { reason: reason.trim(), waiting_on: waiting || null, opened_at: nowIso(), opened_by: me } });
  return (
    <div className={`flex flex-wrap items-center gap-1.5 rounded-xl border px-3 py-2 ${stuck ? "border-red-500/40 bg-red-500/5" : "border-amber-500/40 bg-amber-500/5"}`}>
      <AlertTriangle size={13} className={stuck ? "text-red-600" : "text-amber-600"} />
      <input value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} placeholder={stuck ? "What's stopping it?" : "Anything slowing it down?"} className={`${mini} min-w-[180px] flex-1`} />
      <input value={waiting} onChange={(e) => setWaiting(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} placeholder="Waiting on" className={`${mini} w-32`} />
      <button type="button" disabled={!reason.trim()} onClick={save} className={`h-7 rounded-md px-2 text-[15px] font-semibold text-white disabled:opacity-40 ${stuck ? "bg-red-600" : "bg-amber-600"}`}>Save</button>
    </div>
  );
}

const DECISION: Record<Signoff["decision"], { label: string; tone: string }> = {
  waiting: { label: "No answer yet", tone: "text-dark-text3" },
  approved: { label: "Approved", tone: "text-emerald-600 dark:text-emerald-300" },
  no: { label: "Said no", tone: "text-red-600 dark:text-red-300" },
  need_info: { label: "Needs info", tone: "text-sky-600 dark:text-sky-300" },
  done: { label: "Marked done", tone: "text-emerald-600 dark:text-emerald-300" },
};

/** Who has to say yes to this subtask, and what they said. */
function Signoffs({ step, me, people, can, onChange }: { step: WorkStep; me: string; people: string[]; can: boolean; onChange: (v: Record<string, unknown>) => void }) {
  const list = step.signoffs ?? [];
  const [comments, setComments] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState("");
  const answer = (who: string, decision: Signoff["decision"]) =>
    onChange({ signoffs: [...list.filter((s) => s.who !== who), { who, decision, comment: comments[who] ?? list.find((s) => s.who === who)?.comment ?? "", at: nowIso() }] });
  const waiting = list.filter((s) => s.decision === "waiting").length;
  return (
    <div className={card}>
      <div className={`${head} justify-between`}>
        <span className="flex items-center gap-1.5"><ThumbsUp size={12} /> Approval</span>
        {list.length > 0 && <span className="normal-case tracking-normal">{waiting ? `${waiting} waiting` : "all answered"}</span>}
      </div>
      {list.map((s) => (
        <div key={s.who} className="border-t border-dark-border/60 py-1.5 first:border-t-0">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[15px] font-semibold text-dark-text">{s.who}{s.who === me && <span className="ml-1 text-[13px] font-normal text-dark-text3">(you)</span>}</span>
            <span className={`text-[13px] font-semibold ${DECISION[s.decision].tone}`}>{DECISION[s.decision].label}</span>
          </div>
          {s.comment && <p className="text-[15px] text-dark-text2">{s.comment}</p>}
          {can && (
            <>
              <input value={comments[s.who] ?? ""} onChange={(e) => setComments({ ...comments, [s.who]: e.target.value })} placeholder="Comment…" className={`${mini} mt-1`} />
              <div className="mt-1 flex flex-wrap gap-1">
                {([["approved", "✓ Approve"], ["no", "✕ No"], ["need_info", "? Need info"], ["done", "✔ Done"]] as [Signoff["decision"], string][]).map(([key, label]) => (
                  <button key={key} type="button" onClick={() => answer(s.who, key)} className={`h-6 rounded-md border px-1.5 text-[13px] font-semibold ${s.decision === key ? "border-indigo-500 bg-indigo-500/10 text-dark-text" : "border-dark-border text-dark-text3 hover:text-dark-text"}`}>{label}</button>
                ))}
              </div>
            </>
          )}
        </div>
      ))}
      {list.length === 0 && <p className="text-[15px] text-dark-text3">Nobody has to approve this one.</p>}
      {can && (
        <input
          list="signoff-people"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && adding.trim()) { onChange({ signoffs: [...list, { who: adding.trim(), decision: "waiting", comment: "", at: nowIso() }] }); setAdding(""); } }}
          placeholder="+ Ask someone to approve"
          className={`${mini} mt-1.5 border-dashed`}
        />
      )}
      <datalist id="signoff-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
    </div>
  );
}

function Roadblock({ step, me, can, onChange }: { step: WorkStep; me: string; can: boolean; onChange: (v: Record<string, unknown>) => void }) {
  const [adding, setAdding] = useState(false);
  const [reason, setReason] = useState("");
  const [waiting, setWaiting] = useState("");
  const [resolution, setResolution] = useState("");
  const b = step.roadblock;
  const open = b && !b.resolved_at;
  if (open)
    return (
      <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-3 text-[15px]">
        <div className="flex items-center gap-1.5 font-bold text-red-700 dark:text-red-300"><AlertTriangle size={13} /> Roadblock · {mins(minutesSince(b.opened_at))}</div>
        <p className="mt-1 text-[15px] text-dark-text">{b.reason}</p>
        <p className="text-dark-text3">{b.waiting_on ? `Waiting on ${b.waiting_on}` : ""}{b.opened_by ? ` · ${b.opened_by}` : ""}</p>
        {can && (
          <div className="mt-2 flex gap-1.5">
            <input value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="How it was solved" className={mini} />
            <button type="button" onClick={() => onChange({ roadblock: { ...b, resolved_at: nowIso(), resolution: resolution || null, minutes_lost: minutesSince(b.opened_at) }, ...(step.status === "Stuck" ? { status: "Working on it" } : {}) })} className="h-7 shrink-0 rounded-md bg-emerald-600 px-2 text-[15px] font-semibold text-white hover:bg-emerald-700">Solved</button>
          </div>
        )}
      </div>
    );
  return (
    <div className={card}>
      <div className={`${head} mb-0 justify-between`}>
        <span className="flex items-center gap-1.5"><AlertTriangle size={12} /> Roadblock</span>
        {can && !adding && <button type="button" onClick={() => setAdding(true)} className="text-[13px] font-semibold normal-case tracking-normal text-red-600 hover:underline dark:text-red-300">+ Report</button>}
      </div>
      {adding && (
        <div className="mt-2 space-y-1.5">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What is stopping it?" className={mini} autoFocus />
          <input value={waiting} onChange={(e) => setWaiting(e.target.value)} placeholder="Waiting on (person / vendor)" className={mini} />
          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => setAdding(false)} className="h-7 rounded-md px-2 text-[15px] text-dark-text3 hover:text-dark-text">Cancel</button>
            <button type="button" disabled={!reason.trim()} onClick={() => { onChange({ status: "Stuck", roadblock: { reason: reason.trim(), waiting_on: waiting || null, opened_at: nowIso(), opened_by: me } }); setReason(""); setWaiting(""); setAdding(false); }} className="h-7 rounded-md bg-red-600 px-2 text-[15px] font-semibold text-white disabled:opacity-40">Report</button>
          </div>
        </div>
      )}
      {!adding && b?.resolved_at && <p className="mt-1.5 text-[15px] text-dark-text3">Last one solved · {mins(b.minutes_lost)} lost{b.resolution ? ` · ${b.resolution}` : ""}</p>}
      {!adding && !b && <p className="mt-1 text-[15px] text-dark-text3">None</p>}
    </div>
  );
}

function Reports({ step, me, can, onChange }: { step: WorkStep; me: string; can: boolean; onChange: (v: Record<string, unknown>) => void }) {
  const [text, setText] = useState("");
  const [qty, setQty] = useState("");
  const [took, setTook] = useState("");
  const [proof, setProof] = useState("");
  const list = step.reports ?? [];
  const send = () => {
    if (!text.trim()) return;
    const report: Report = { id: newClientId("r"), at: nowIso(), by: me, text: text.trim(), qty: qty ? Number(qty) : null, minutes: took ? Number(took) : null, proof: /^https?:\/\//i.test(proof) ? proof : null };
    onChange({ reports: [...list, report], ...(report.minutes ? { actual_minutes: (step.actual_minutes ?? 0) + report.minutes } : {}) });
    setText(""); setQty(""); setTook(""); setProof("");
  };
  return (
    <div className={card}>
      <div className={head}><MessageSquare size={12} /> Reports {list.length > 0 && <span>· {list.length}</span>}</div>
      {can && (
        <div className="space-y-1.5">
          <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send()} placeholder="What was done?" className={mini} />
          <div className="grid grid-cols-[60px_60px_minmax(0,1fr)_auto] gap-1.5">
            <input value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Qty" className={mini} />
            <input value={took} onChange={(e) => setTook(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Min" className={mini} />
            <input value={proof} onChange={(e) => setProof(e.target.value)} placeholder="Proof link" className={mini} />
            <button type="button" onClick={send} disabled={!text.trim()} className="h-7 rounded-md bg-indigo-500 px-2 text-[15px] font-semibold text-white disabled:opacity-40">Add</button>
          </div>
        </div>
      )}
      <div className="mt-2 max-h-72 space-y-1.5 overflow-y-auto">
        {[...list].reverse().map((r) => (
          <div key={r.id} className="border-l-2 border-indigo-400/60 pl-2 text-[15px]">
            <p className="text-dark-text">{r.text}</p>
            <p className="text-[13px] text-dark-text3">
              {[r.by || "Someone", r.at ? new Date(r.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "", r.qty != null ? `${r.qty} done` : "", r.minutes != null ? mins(r.minutes) : ""].filter(Boolean).join(" · ")}
              {r.proof && <> · <a href={r.proof} target="_blank" rel="noreferrer" className="text-dark-accent hover:underline">proof</a></>}
            </p>
          </div>
        ))}
        {list.length === 0 && <p className="text-[15px] text-dark-text3">None yet</p>}
      </div>
    </div>
  );
}

type SubtaskView = "sheet" | "board" | "list";
const th = "whitespace-nowrap border-b border-dark-border bg-dark-bg3/60 px-3 py-2 text-left text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const td = "whitespace-nowrap border-b border-dark-border/60 px-3 py-2 text-[15px] text-dark-text2";

/** Where a subtask's approval stands, for the sheet. */
function signoffLabel(s: WorkStep) {
  const list = s.signoffs ?? [];
  if (!list.length) return s.approver || "–";
  const waiting = list.filter((x) => x.decision === "waiting");
  if (waiting.length) return <span className="text-amber-700 dark:text-amber-300">{waiting.map((x) => x.who).join(", ")} to answer</span>;
  if (list.some((x) => x.decision === "no")) return <span className="text-red-600 dark:text-red-300">Said no</span>;
  if (list.some((x) => x.decision === "need_info")) return <span className="text-sky-600 dark:text-sky-300">Needs info</span>;
  return <span className="text-emerald-600 dark:text-emerald-300">Approved</span>;
}

function stepStatus(s: WorkStep) {
  return s.status ?? (s.done ? "Done" : "Open");
}

/** The subtasks as a sheet: the same columns for every step, click a row for its pop-up. */
function SubtaskSheet({ steps, onOpen }: { steps: WorkStep[]; onOpen: (id: string) => void }) {
  if (!steps.length) return null;
  return (
    <div className="overflow-x-auto rounded-xl border border-dark-border bg-dark-bg2">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {["#", "Subtask", "What it is", "How it will be done", "Status", "Priority", "Who does it", "Approval", "Due", "Planned", "Took", "Flags", "Roadblock", "Reports"].map((h) => <th key={h} className={th}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {steps.map((s, i) => {
            const status = stepStatus(s);
            const took = (s.actual_minutes ?? 0) + (s.timer_started_at ? minutesSince(s.timer_started_at) : 0);
            const over = s.planned_minutes != null && took > s.planned_minutes;
            return (
              <tr key={s.id} onClick={() => onOpen(s.id)} className="cursor-pointer hover:bg-dark-bg3/50">
                <td className={`${td} text-dark-text3`}>{i + 1}</td>
                <td className={`${td} max-w-[240px] truncate font-medium text-dark-text`} title={s.text}>{s.text}</td>
                <td className={`${td} max-w-[260px] truncate`} title={s.why ?? ""}>{s.why || "–"}</td>
                <td className={`${td} max-w-[260px] truncate`} title={s.how ?? ""}>{s.how || "–"}</td>
                <td className={td}><span className="whitespace-nowrap">{statusLabel(status)}</span></td>
                <td className={td}>{prio(s.priority)}</td>
                <td className={td}>{whoLabel(s)}</td>
                <td className={td}>{signoffLabel(s)}</td>
                <td className={td}>{s.due_date || "–"}</td>
                <td className={`${td} tabular-nums`}>{mins(s.planned_minutes)}</td>
                <td className={`${td} tabular-nums ${s.timer_started_at ? "font-semibold text-indigo-600 dark:text-indigo-300" : over ? "text-red-600 dark:text-red-300" : ""}`}>{took ? mins(took) : "–"}</td>
                <td className={td}>{(s.flags ?? []).join(", ") || "–"}</td>
                <td className={td}>{s.roadblock && !s.roadblock.resolved_at ? <span className="text-red-600 dark:text-red-300">{s.roadblock.reason}</span> : s.roadblock ? "Solved" : "–"}</td>
                <td className={`${td} tabular-nums`}>{s.reports?.length || "–"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The subtasks in a column per status. */
function SubtaskBoard({ steps, onOpen }: { steps: WorkStep[]; onOpen: (id: string) => void }) {
  if (!steps.length) return null;
  return (
    <div className="grid gap-2 sm:grid-cols-4">
      {STEP_STATUSES.map((status) => {
        const items = steps.filter((s) => stepStatus(s) === status);
        return (
          <div key={status} className="rounded-xl border border-dark-border bg-dark-bg2 p-2">
            <div className="mb-2 flex items-center gap-1.5 px-1 text-[13px] font-bold uppercase tracking-wide text-dark-text3">
              {statusLabel(status)} <span className="ml-auto tabular-nums">{items.length}</span>
            </div>
            <div className="space-y-1.5">
              {items.map((s) => (
                <button key={s.id} type="button" onClick={() => onOpen(s.id)} className="block w-full rounded-lg border border-dark-border bg-dark-bg px-2.5 py-2 text-left hover:border-indigo-400">
                  <div className="text-[15px] font-medium text-dark-text">{s.text}</div>
                  <div className="mt-1 flex flex-wrap gap-1 text-[13px] text-dark-text3">
                    {s.assignee && <span>{s.assignee}</span>}
                    <span className="tabular-nums">{mins((s.actual_minutes ?? 0) + (s.timer_started_at ? minutesSince(s.timer_started_at) : 0))} / {mins(s.planned_minutes)}</span>
                    {(s.flags ?? []).slice(0, 1).map((f) => <span key={f} className="rounded-full bg-dark-bg3 px-1.5">{f}</span>)}
                  </div>
                </button>
              ))}
              {!items.length && <p className="px-1 py-2 text-[13px] text-dark-text3">None</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
