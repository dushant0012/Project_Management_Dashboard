/**
 * A page's tasks shown with the Task Template's own views — Board (status
 * columns, drag, quick actions) and List (grouped table) — and opened in the
 * AI pop-up template every v2 record uses (Overview with the task's fields,
 * then Analytics, Work, Subtasks, Checklist, Files & Sheets, Activity). The tasks are the page's Task
 * Management tasks (style "Audit: <page>:…"), so everything here is the same
 * task employees and bots see in Task Management.
 */
import { ArrowUpDown, BarChart3, Columns3, Filter, Flag, LayoutList, Palette, Plus, Search, Sparkles, Table2, Tag } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Popup } from "../popup/Popup";
import { MainTaskPill } from "./MainTask";
import { withSharedTabs } from "../popup/sharedTabs";
import { asRow } from "../workspace/ItemViews";
import type { TreeRow } from "../types";
import type { TaskPatch } from "../../components/task_management/model";
import "../../components/task_management/template.css";
import { assigneeChoices, newClientId, peopleOf, type BoardResponse, type BoardTask, type StepSummary } from "../../components/task_management/model";
import { PriorityEditor, defaultPriorities } from "../../components/task_management/PriorityEditor";
import { useGetLookQuery, useGetMasterLookQuery, useGetWorkspaceQuery, useSaveLookMutation, useSaveWorkspaceMutation } from "../api/v2Api";
import { StatusLookDialog, WorkDoneView } from "./taskExtras";
import { statusGroups } from "../../components/task_template/page/statusColumns";
import { BoardView, GroupingView, type TaskViewProps } from "../../components/task_template/views";
import { errorMessage, useApplyOpsMutation, useCreateTaskMutation, usePatchTaskMutation, useSetBoardPrioritiesMutation } from "../../store/taskManagementApi";
import { ChoiceSelect, Segmented, type SegmentOption } from "../ui/Controls";
import { TaskSheet, taskIsDone } from "./TaskSheet";
import { FlagEditor, FlagPill, flagOf, setFlagOps, taskFlag } from "./CustomFlag";
import { CAT_STATUS, CategoriesEditor, categoriesOf, categoryGroups, setCategoryOps } from "./Categories";

type View = "board" | "list" | "sheet" | "work";
type Sort = "newest" | "due" | "priority";
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

interface Props {
  board: BoardResponse;
  connectionKey: string;
  tasks: BoardTask[];
  /** Style for tasks made from this view (not tied to one row). */
  newTaskStyle: string;
  /** Remembered per page on this browser. */
  storageKey: string;
  /** Shown left of the view switch (filters, counts…). */
  toolbar?: ReactNode;
  emptyText?: string;
  /** The v2 page these tasks belong to (for its look and work-done summary); read from storageKey when missing. */
  page?: string;
}

function useStored<T extends string>(key: string, fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T) || fallback;
    } catch {
      return fallback;
    }
  });
  return [
    value,
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* private mode */
      }
    },
  ];
}

export function PageTaskViews({ board, connectionKey, tasks: allTasks, newTaskStyle, storageKey, toolbar, emptyText, page: pageProp }: Props) {
  const page = pageProp ?? storageKey.split(":")[1] ?? "tasks";
  const pageTitle = page.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const { data: look } = useGetLookQuery(page);
  const [saveLook] = useSaveLookMutation();
  const [setBoardPriorities] = useSetBoardPrioritiesMutation();
  const [who, setWho] = useState("");
  const [prio, setPrio] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useStored<Sort>(`${storageKey}:sort`, "newest");
  // A quick look at what is still open (the default), what is done, or everything.
  const [showWhich, setShowWhich] = useStored<"open" | "done" | "all">(`${storageKey}:show`, "open");
  const [editing, setEditing] = useState<"status" | "priority" | "flag" | "category" | null>(null);
  // The team's own flag column beside Priority: its name and choices come from the page look.
  const [flagPick, setFlagPick] = useState("");
  const tasks = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const list = allTasks.filter(
      (t) =>
        (!who || (who === "__bot" ? Boolean(t.bot_id) : peopleOf(t.assigned_user).includes(who))) &&
        (!prio || (t.priority ?? "").toLowerCase() === prio.toLowerCase()) &&
        (!flagPick || taskFlag(t) === flagPick) &&
        (showWhich === "all" || (showWhich === "done" ? taskIsDone(t) : !taskIsDone(t))) &&
        (!ql || `${t.image_label ?? ""} ${t.note ?? ""}`.toLowerCase().includes(ql)),
    );
    const rank = (t: BoardTask) => PRIORITY_RANK[(t.priority ?? "").toLowerCase()] ?? 9;
    return [...list].sort((a, b) =>
      sort === "due" ? (a.due_date || "9999").localeCompare(b.due_date || "9999") : sort === "priority" ? rank(a) - rank(b) || b.id - a.id : b.id - a.id,
    );
  }, [allTasks, who, prio, flagPick, q, sort, showWhich]);
  const [storedView, setView] = useStored<View>(`${storageKey}:view`, "board");
  // The board's columns: the page's own categories (the team's words), or the statuses.
  const [columnsBy, setColumnsBy] = useStored<"category" | "status">(`${storageKey}:columns`, "category");
  // List and Sheet showed the same thing, so only List is offered; an old saved "sheet" opens as List.
  const view: View = storedView === "sheet" ? "list" : storedView;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ id: number; path: string[] } | null>(null);
  // A link to the main task (?task=<id>) opens it here, wherever it was clicked from.
  useEffect(() => {
    const wanted = Number(new URLSearchParams(window.location.search).get("task"));
    if (wanted && allTasks.some((t) => t.id === wanted)) setOpen((o) => (o?.id === wanted ? o : { id: wanted, path: [] }));
  }, [allTasks]);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [patchTask] = usePatchTaskMutation();
  const openTask = open ? allTasks.find((t) => t.id === open.id) ?? null : null;
  const [applyOps] = useApplyOpsMutation();
  const [createTask] = useCreateTaskMutation();

  const me = board.me;
  const show = useCallback((text: string, tone: "ok" | "error" = "ok") => setNotice({ text, tone }), []);
  const fail = useCallback((e: unknown) => show(errorMessage(e), "error"), [show]);
  const patch = useCallback((task: BoardTask, p: Parameters<typeof patchTask>[0]["patch"]) => void patchTask({ connectionKey, id: task.id, patch: p }).unwrap().catch(fail), [patchTask, connectionKey, fail]);
  const ops = useCallback((task: BoardTask, list: Parameters<typeof applyOps>[0]["ops"]) => void applyOps({ connectionKey, id: task.id, ops: list }).unwrap().catch(fail), [applyOps, connectionKey, fail]);

  const statusLook = look?.taskStatuses;
  const categories = useMemo(() => categoriesOf(look), [look]);
  const groups = useMemo(() => {
    if (columnsBy === "category") return categoryGroups(tasks, categories);
    return statusGroups(tasks, [], {}).map((g) => {
      const l = statusLook?.[g.title];
      if (!l) return g;
      return { ...g, color: l.color || g.color, label: `${l.emoji ? `${l.emoji} ` : ""}${l.label || g.label || g.title}` };
    });
  }, [tasks, statusLook, columnsBy, categories]);
  const firstListObj = board.lists.find((l) => /^to\s?do$/i.test(l.title)) ?? board.lists[0];
  const allTags = useMemo(() => [...new Set(tasks.flatMap((t) => t.tags ?? []))].sort(), [tasks]);
  const firstList = board.lists.find((l) => /^to\s?do$/i.test(l.title))?.title ?? board.lists[0]?.title ?? "TODO";

  const create = useCallback(
    async (label: string, extras?: { assigned_user?: string; due_date?: string; priority?: string }, status?: string) => {
      // Adding inside a category column files the task under that category.
      const category = status?.startsWith(CAT_STATUS) ? status.slice(CAT_STATUS.length) : "";
      const realStatus = status && !status.startsWith(CAT_STATUS) && status !== "Open" ? status : undefined;
      try {
        const made = await createTask({ connectionKey, label, style: newTaskStyle, board_list: firstList, status: realStatus, ...extras }).unwrap();
        if (category && made?.id) await applyOps({ connectionKey, id: made.id, ops: [{ target: "tags", op: "add", value: `cat: ${category}` }] }).unwrap();
        show(`“${label}” added`);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [createTask, applyOps, connectionKey, newTaskStyle, firstList, show, fail],
  );

  const props: TaskViewProps = {
    groups,
    me,
    collapsed,
    onToggleGroup: (title) =>
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(title)) next.delete(title);
        else next.add(title);
        return next;
      }),
    onOpen: (id, path) => setOpen({ id, path: path ?? [] }),
    onPrefetch: () => undefined,
    menuFor: () => [],
    groupMenuFor: () => null,
    onCreate: (_group, label, extras) => create(label, extras),
    onCreateInStatus: (status, label, extras) => create(label, extras, status),
    onMove: (task, list) => patch(task, { board_list: list }),
    onStatus: (task, status) => (status.startsWith(CAT_STATUS) ? ops(task, setCategoryOps(task, status.slice(CAT_STATUS.length))) : patch(task, { status })),
    onPriority: (task, priority) => patch(task, { priority }),
    onAssignee: (task, name) => patch(task, { assigned_user: name }),
    onDue: (task, date) => patch(task, { due_date: date }),
    onDone: (task) => patch(task, { status: "Done" }),
    people: assigneeChoices(board),
    lists: board.lists,
    onStepDone: (task, step: StepSummary, path = [step.id]) => ops(task, [{ target: "steps", op: "update", path, value: { done: !step.done } }]),
    onAddStep: (task, text) => ops(task, [{ target: "steps", op: "add", value: { id: newClientId("s"), text } }]),
    onStepUpdate: (task, path, value) => ops(task, [{ target: "steps", op: "update", path, value }]),
    onAddChildStep: (task, parentPath, text) => ops(task, [{ target: "steps", op: "add", path: parentPath, value: { id: newClientId("s"), text } }]),
    onTag: (task, tag, add) => ops(task, [{ target: "tags", op: add ? "add" : "delete", value: tag }]),
    allTags,
    collapsedColumnsKey: `${storageKey}:collapsed`,
  };

  const viewOptions: SegmentOption<View>[] = [
    { key: "board", label: "Board" },
    { key: "list", label: "List" },
    { key: "work", label: "Work done" },
  ];
  const icon = { board: <Columns3 size={14} />, list: <LayoutList size={14} />, sheet: <Table2 size={14} />, work: <BarChart3 size={14} /> }[view];
  const peopleChoices = assigneeChoices(board);
  const sel = "h-8 rounded-lg border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text2";

  // Same pop-up as the AI master template: its tab names and order.
  const flag = flagOf(look);
  const setFlag = useCallback((task: BoardTask, value: string) => ops(task, setFlagOps(task, value)), [ops]);
  const { data: workspace } = useGetWorkspaceQuery(page);
  const [saveWorkspace] = useSaveWorkspaceMutation();
  // A task we are happy with becomes a skill: it moves to the Skills tab, where
  // it gets its own days and its own steps. Tasks and skills stay separate.
  const pushedSkill = openTask ? (workspace?.skills ?? []).find((x) => x.taskId === openTask.id) : undefined;
  const pushToSkills = useCallback(() => {
    if (!openTask) return;
    const all = workspace?.skills ?? [];
    const base = openTask.image_label || `Task #${openTask.id}`;
    let title = base;
    for (let i = 2; all.some((x) => x.title === title); i += 1) title = `${base} ${i}`;
    const steps = (openTask.steps ?? []).map((x, i) => ({
      id: `s${Date.now().toString(36)}${i}`, text: x.text,
      who: x.assignee ?? undefined, doer: (x.assignee ? "person" : "bot") as "person" | "bot", status: "Open" as const,
    }));
    void saveWorkspace({ page, data: { ...(workspace ?? {}), skills: [...all, { title, taskId: openTask.id, skillStatus: "draft", priority: 2, routine: "none", runs: [], steps, stores: [] }] } })
      .unwrap().then(() => show(`“${title}” is now a skill — open the Skills tab to set its days`), fail);
  }, [openTask, workspace, saveWorkspace, page, show, fail]);
  const { data: masterLook } = useGetMasterLookQuery(undefined);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {toolbar}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-dark-text3">{icon}</span>
          <Segmented options={viewOptions} value={view} onChange={setView} />
          {me.can_create && (
            <button type="button" className="btn-primary inline-flex h-9 items-center gap-1.5" onClick={() => void create("New task")}>
              <Plus size={15} />
              New task
            </button>
          )}
        </div>
      </div>
      {view !== "work" && (
        <div className="flex flex-wrap items-center gap-2">
          {view === "board" && (
            <ChoiceSelect
              label="Columns"
              width="w-[160px]"
              value={columnsBy}
              onChange={setColumnsBy}
              options={[
                { key: "category", label: "Categories" },
                { key: "status", label: "Statuses" },
              ]}
            />
          )}
          <ChoiceSelect
            label="Show"
            width="w-[175px]"
            value={showWhich}
            onChange={setShowWhich}
            options={[
              { key: "open", label: "Open tasks", count: allTasks.filter((t) => !taskIsDone(t)).length },
              { key: "done", label: "Done", count: allTasks.filter(taskIsDone).length },
              { key: "all", label: "All tasks", count: allTasks.length },
            ]}
          />
          <span className="inline-flex items-center gap-1 text-[15px] text-dark-text3"><Filter size={13} /> Filter</span>
          <label className="relative">
            <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-dark-text3" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks" className={`${sel} w-40 pl-7`} />
          </label>
          <select value={who} onChange={(e) => setWho(e.target.value)} className={sel} aria-label="Person">
            <option value="">Anyone</option>
            <option value="__bot">Bots</option>
            {peopleChoices.map((p) => <option key={p}>{p}</option>)}
          </select>
          <select value={prio} onChange={(e) => setPrio(e.target.value)} className={sel} aria-label="Priority">
            <option value="">Any priority</option>
            {["Urgent", "High", "Medium", "Low"].map((p) => <option key={p}>{p}</option>)}
          </select>
          <select value={flagPick} onChange={(e) => setFlagPick(e.target.value)} className={sel} aria-label={flag.label}>
            <option value="">Any {flag.label.toLowerCase()}</option>
            {flag.options.map((o) => <option key={o.label}>{o.label}</option>)}
          </select>
          <span className="ml-2 inline-flex items-center gap-1 text-[15px] text-dark-text3"><ArrowUpDown size={13} /> Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={sel} aria-label="Sort">
            <option value="newest">Newest first</option>
            <option value="due">Due date</option>
            <option value="priority">Priority</option>
          </select>
          {(who || prio || flagPick || q) && <button type="button" onClick={() => { setWho(""); setPrio(""); setFlagPick(""); setQ(""); }} className="text-[15px] font-semibold text-dark-accent">Clear</button>}
          <span className="text-[15px] text-dark-text3">{tasks.length} of {allTasks.length}</span>
          {me.can_edit && (
            <span className="ml-auto flex gap-1.5">
              <button type="button" onClick={() => setEditing("status")} className="btn-secondary inline-flex h-8 items-center gap-1 text-[15px]"><Palette size={13} /> Edit statuses</button>
              {firstListObj && <button type="button" onClick={() => setEditing("priority")} className="btn-secondary inline-flex h-8 items-center gap-1 text-[15px]"><Flag size={13} /> Edit priorities</button>}
              <button type="button" onClick={() => setEditing("flag")} className="btn-secondary inline-flex h-8 items-center gap-1 text-[15px]"><Tag size={13} /> Edit {flag.label.toLowerCase()}</button>
              <button type="button" onClick={() => setEditing("category")} className="btn-secondary inline-flex h-8 items-center gap-1 text-[15px]"><Columns3 size={13} /> Edit categories</button>
            </span>
          )}
        </div>
      )}
      {editing === "status" && (
        <StatusLookDialog
          columns={statusGroups([], [], {}).map((g) => ({ key: g.title, label: g.title, color: g.color }))}
          value={statusLook ?? {}}
          onClose={() => setEditing(null)}
          onSave={(next) => saveLook({ page, data: { ...(look ?? {}), taskStatuses: next } }).unwrap().then(() => show("Statuses saved for this page"), fail)}
        />
      )}
      {editing === "category" && (
        <CategoriesEditor
          value={look?.categories ?? []}
          onClose={() => setEditing(null)}
          onSave={(next) => void saveLook({ page, data: { ...(look ?? {}), categories: next } }).unwrap().then(() => show("Categories saved for this page"), fail)}
        />
      )}
      {editing === "flag" && (
        <FlagEditor
          value={flag}
          onClose={() => setEditing(null)}
          onSave={(next) => void saveLook({ page, data: { ...(look ?? {}), customFlag: next } }).unwrap().then(() => show(`${next.label} saved for this page`), fail)}
        />
      )}
      {editing === "priority" && firstListObj && (
        <PriorityEditor
          title="Edit priorities"
          isCustom={Boolean(board.board_priorities?.[firstListObj.id]?.length)}
          initial={board.board_priorities?.[firstListObj.id]?.length ? board.board_priorities[firstListObj.id] : defaultPriorities()}
          onClose={() => setEditing(null)}
          onApply={(priorities) => setBoardPriorities({ connectionKey, listId: firstListObj.id, priorities }).unwrap().then(() => { show("Priorities updated"); return true; }, (e) => { fail(e); return false; })}
        />
      )}
      {notice && (
        <div role={notice.tone === "error" ? "alert" : "status"} className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[13px] ${notice.tone === "error" ? "border-red-300 text-red-600" : "border-dark-border text-dark-text2"}`}>
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <div className={`${view === "board" ? "tm-e " : ""}overflow-hidden rounded-xl border border-dark-border bg-dark-bg2`}>
        {view === "work" ? (
          <WorkDoneView page={page} />
        ) : tasks.length === 0 ? (
          <div className="px-4 py-16 text-center text-[15px] text-dark-text3">{emptyText ?? "No tasks yet."}</div>
        ) : (
          <div className={`${view === "board" ? "tm-scroll " : ""}max-h-[calc(100vh-330px)] min-h-[360px] overflow-auto`}>
            {view === "board" && <BoardView {...props} />}
            {view === "list" && <TaskSheet tasks={tasks} people={peopleChoices} canEdit={me.can_edit} flag={flag} page={page} look={look} onOpen={(id) => setOpen({ id, path: [] })} onPatch={(task, p) => patch(task, p)} onFlag={setFlag} />}
          </div>
        )}
      </div>
      <Popup
        ctx={openTask ? { page, row: taskRow(openTask), fields: [], range: { start: "", end: "" }, extras: {} } : null}
        tabs={[
          { key: "overview", label: "Overview", render: () => (openTask ? <TaskOverview task={openTask} board={board} page={page} pageTitle={pageTitle} onPatch={(p) => patch(openTask, p)} /> : null) },
          ...withSharedTabs([]),
        ]}
        sequence={tasks.map(taskRow)}
        context="Tasks"
        design={masterLook?.design}
        headerExtra={() => (openTask ? <MainTaskPill page={page} taskId={openTask.id} /> : null)}
        subtitle={() =>
          openTask ? (
            <span className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <span className="rounded-full bg-dark-bg3 px-2 py-0.5 font-semibold text-dark-text2">{openTask.manual_status || "Not started"}</span>
              {openTask.priority && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-300">{openTask.priority}</span>}
              <FlagPill flag={flag} value={taskFlag(openTask)} />
              {me.can_edit && (pushedSkill
                ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300" title={`Saved as the skill “${pushedSkill.title}”`}><Sparkles size={12} /> In skills</span>
                : <button type="button" onClick={pushToSkills} className="inline-flex items-center gap-1 rounded-full bg-dark-bg3 px-2 py-0.5 font-semibold text-dark-text2 hover:text-dark-text"><Sparkles size={12} /> Push to skills</button>)}
              {openTask.assigned_user && <span className="text-dark-text3">{openTask.assigned_user}</span>}
            </span>
          ) : null
        }
        taskStyle={() => openTask?.style || newTaskStyle}
        taskIdOf={(r) => Number(r.id.replace("task-", "")) || undefined}
        onOpen={(r) => setOpen({ id: Number(r.id.replace("task-", "")), path: [] })}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

const taskRow = (t: BoardTask): TreeRow => asRow(`task-${t.id}`, t.image_label || `Task #${t.id}`);

/** The task pop-up's Overview: the task's own fields, changed in place. */
function TaskOverview({ task, board, page, pageTitle, onPatch }: { task: BoardTask; board: BoardResponse; page: string; pageTitle: string; onPatch: (p: TaskPatch) => void }) {
  const [label, setLabel] = useState(task.image_label ?? "");
  const [note, setNote] = useState(task.note ?? "");
  useEffect(() => {
    setLabel(task.image_label ?? "");
    setNote(task.note ?? "");
  }, [task.id, task.image_label, task.note]);
  const can = board.me.can_edit;
  const statuses = statusGroups([], [], {}).map((g) => g.title);
  const people = assigneeChoices(board);
  const box = "h-9 w-full rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60 disabled:opacity-60";
  const field = (name: string, control: ReactNode) => (
    <label className="block">
      <span className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">{name}</span>
      <div className="mt-1">{control}</div>
    </label>
  );
  return (
    <div className="space-y-4">
      {field("Task", <input value={label} disabled={!can} onChange={(e) => setLabel(e.target.value)} onBlur={() => label.trim() && label !== task.image_label && onPatch({ label: label.trim() })} className={box} />)}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {field("Status", (
          <select value={task.manual_status ?? ""} disabled={!can} onChange={(e) => onPatch({ status: e.target.value })} className={box}>
            {[...new Set([task.manual_status ?? "", ...statuses])].filter(Boolean).map((x) => <option key={x}>{x}</option>)}
          </select>
        ))}
        {field("Priority", (
          <select value={task.priority ?? ""} disabled={!can} onChange={(e) => onPatch({ priority: e.target.value })} className={box}>
            <option value="">None</option>
            {["Urgent", "High", "Medium", "Low"].map((x) => <option key={x}>{x}</option>)}
          </select>
        ))}
        {field("Owner", (
          <select value={task.assigned_user ?? ""} disabled={!can} onChange={(e) => onPatch({ assigned_user: e.target.value })} className={box}>
            <option value="">Nobody yet</option>
            {[...new Set([task.assigned_user ?? "", ...people])].filter(Boolean).map((x) => <option key={x}>{x}</option>)}
          </select>
        ))}
        {field("List", (
          <select value={task.board_list ?? ""} disabled={!can} onChange={(e) => onPatch({ board_list: e.target.value })} className={box}>
            {board.lists.map((l) => <option key={l.id} value={l.title}>{l.title}</option>)}
          </select>
        ))}
        {field("Due", <input type="date" value={task.due_date ?? ""} disabled={!can} onChange={(e) => onPatch({ due_date: e.target.value })} className={box} />)}
      </div>
      {field("Note", <textarea value={note} disabled={!can} rows={4} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== (task.note ?? "") && onPatch({ note })} className={`${box} h-auto py-2`} placeholder="What this task is about" />)}
    </div>
  );
}
