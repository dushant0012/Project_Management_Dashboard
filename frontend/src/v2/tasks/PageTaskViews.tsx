/**
 * A page's tasks shown with the Task Template's own views — Board (status
 * columns, drag, quick actions), List (grouped table) and Sheet — and opened
 * in Task Management's own task pop-up. The tasks are the page's Task
 * Management tasks (style "Audit: <page>:…"), so everything here is the same
 * task employees and bots see in Task Management.
 */
import { ArrowUpDown, BarChart3, Columns3, Filter, Flag, LayoutList, Palette, Plus, Search, Table2 } from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import "../../components/task_management/template.css";
import TaskPopup from "../../components/task_management/popup/TaskPopup";
import { assigneeChoices, newClientId, peopleOf, type BoardResponse, type BoardTask, type StepSummary } from "../../components/task_management/model";
import { PriorityEditor, defaultPriorities } from "../../components/task_management/PriorityEditor";
import { useGetLookQuery, useSaveLookMutation } from "../api/v2Api";
import { StatusLookDialog, WorkDoneView } from "./taskExtras";
import { statusGroups } from "../../components/task_template/page/statusColumns";
import { BoardView, GroupingView, SheetView, type TaskViewProps } from "../../components/task_template/views";
import { errorMessage, useApplyOpsMutation, useCreateTaskMutation, usePatchTaskMutation, useSetBoardPrioritiesMutation } from "../../store/taskManagementApi";
import { Segmented, type SegmentOption } from "../ui/Controls";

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
  const { data: look } = useGetLookQuery(page);
  const [saveLook] = useSaveLookMutation();
  const [setBoardPriorities] = useSetBoardPrioritiesMutation();
  const [who, setWho] = useState("");
  const [prio, setPrio] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useStored<Sort>(`${storageKey}:sort`, "newest");
  const [editing, setEditing] = useState<"status" | "priority" | null>(null);
  const tasks = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const list = allTasks.filter(
      (t) =>
        (!who || (who === "__bot" ? Boolean(t.bot_id) : peopleOf(t.assigned_user).includes(who))) &&
        (!prio || (t.priority ?? "").toLowerCase() === prio.toLowerCase()) &&
        (!ql || `${t.image_label ?? ""} ${t.note ?? ""}`.toLowerCase().includes(ql)),
    );
    const rank = (t: BoardTask) => PRIORITY_RANK[(t.priority ?? "").toLowerCase()] ?? 9;
    return [...list].sort((a, b) =>
      sort === "due" ? (a.due_date || "9999").localeCompare(b.due_date || "9999") : sort === "priority" ? rank(a) - rank(b) || b.id - a.id : b.id - a.id,
    );
  }, [allTasks, who, prio, q, sort]);
  const [view, setView] = useStored<View>(`${storageKey}:view`, "board");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ id: number; path: string[] } | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [patchTask] = usePatchTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [createTask] = useCreateTaskMutation();

  const me = board.me;
  const show = useCallback((text: string, tone: "ok" | "error" = "ok") => setNotice({ text, tone }), []);
  const fail = useCallback((e: unknown) => show(errorMessage(e), "error"), [show]);
  const patch = useCallback((task: BoardTask, p: Parameters<typeof patchTask>[0]["patch"]) => void patchTask({ connectionKey, id: task.id, patch: p }).unwrap().catch(fail), [patchTask, connectionKey, fail]);
  const ops = useCallback((task: BoardTask, list: Parameters<typeof applyOps>[0]["ops"]) => void applyOps({ connectionKey, id: task.id, ops: list }).unwrap().catch(fail), [applyOps, connectionKey, fail]);

  const statusLook = look?.taskStatuses;
  const groups = useMemo(
    () =>
      statusGroups(tasks, [], {}).map((g) => {
        const l = statusLook?.[g.title];
        if (!l) return g;
        return { ...g, color: l.color || g.color, label: `${l.emoji ? `${l.emoji} ` : ""}${l.label || g.label || g.title}` };
      }),
    [tasks, statusLook],
  );
  const firstListObj = board.lists.find((l) => /^to\s?do$/i.test(l.title)) ?? board.lists[0];
  const allTags = useMemo(() => [...new Set(tasks.flatMap((t) => t.tags ?? []))].sort(), [tasks]);
  const firstList = board.lists.find((l) => /^to\s?do$/i.test(l.title))?.title ?? board.lists[0]?.title ?? "TODO";

  const create = useCallback(
    async (label: string, extras?: { assigned_user?: string; due_date?: string; priority?: string }, status?: string) => {
      try {
        await createTask({ connectionKey, label, style: newTaskStyle, board_list: firstList, status: status && status !== "Open" ? status : undefined, ...extras }).unwrap();
        show(`“${label}” added`);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [createTask, connectionKey, newTaskStyle, firstList, show, fail],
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
    onStatus: (task, status) => patch(task, { status }),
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
    { key: "sheet", label: "Sheet" },
    { key: "work", label: "Work done" },
  ];
  const icon = { board: <Columns3 size={14} />, list: <LayoutList size={14} />, sheet: <Table2 size={14} />, work: <BarChart3 size={14} /> }[view];
  const peopleChoices = assigneeChoices(board);
  const sel = "h-8 rounded-lg border border-dark-border bg-dark-bg px-2 text-[12px] text-dark-text2";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {toolbar}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-dark-text3">{icon}</span>
          <Segmented options={viewOptions} value={view} onChange={setView} />
          {me.can_create && (
            <button type="button" className="tm-btn tm-cta" onClick={() => void create("New task")}>
              <Plus size={15} />
              New task
            </button>
          )}
        </div>
      </div>
      {view !== "work" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[12px] text-dark-text3"><Filter size={13} /> Filter</span>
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
          <span className="ml-2 inline-flex items-center gap-1 text-[12px] text-dark-text3"><ArrowUpDown size={13} /> Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={sel} aria-label="Sort">
            <option value="newest">Newest first</option>
            <option value="due">Due date</option>
            <option value="priority">Priority</option>
          </select>
          {(who || prio || q) && <button type="button" onClick={() => { setWho(""); setPrio(""); setQ(""); }} className="text-[12px] font-semibold text-dark-accent">Clear</button>}
          <span className="text-[12px] text-dark-text3">{tasks.length} of {allTasks.length}</span>
          {me.can_edit && (
            <span className="ml-auto flex gap-1.5">
              <button type="button" onClick={() => setEditing("status")} className="btn-secondary inline-flex h-8 items-center gap-1 text-[12px]"><Palette size={13} /> Edit statuses</button>
              {firstListObj && <button type="button" onClick={() => setEditing("priority")} className="btn-secondary inline-flex h-8 items-center gap-1 text-[12px]"><Flag size={13} /> Edit priorities</button>}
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
        <div role={notice.tone === "error" ? "alert" : "status"} className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${notice.tone === "error" ? "border-red-300 text-red-600" : "border-dark-border text-dark-text2"}`}>
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <div className="tm-e overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        {view === "work" ? (
          <WorkDoneView page={page} />
        ) : tasks.length === 0 ? (
          <div className="px-4 py-16 text-center text-sm text-dark-text3">{emptyText ?? "No tasks yet."}</div>
        ) : (
          <div className="tm-scroll max-h-[calc(100vh-330px)] min-h-[360px] overflow-auto">
            {view === "board" && <BoardView {...props} />}
            {view === "list" && <GroupingView {...props} />}
            {view === "sheet" && <SheetView {...props} />}
          </div>
        )}
      </div>
      {open && (
        <TaskPopup
          key={`${open.id}:${open.path.join("/")}`}
          taskId={open.id}
          path={open.path}
          depth={open.path.length}
          connectionKey={connectionKey}
          board={board}
          notify={(text, tone) => show(text, tone === "error" ? "error" : "ok")}
          onClose={() => setOpen(open.path.length ? { id: open.id, path: open.path.slice(0, -1) } : null)}
          onOpenPath={(path) => setOpen({ id: open.id, path })}
          onNavigate={(depth) => setOpen({ id: open.id, path: open.path.slice(0, Math.max(0, depth)) })}
          onDeleted={() => setOpen(null)}
          siblingTaskIds={tasks.map((t) => t.id)}
          onOpenTask={(id) => setOpen({ id, path: [] })}
        />
      )}
    </div>
  );
}
