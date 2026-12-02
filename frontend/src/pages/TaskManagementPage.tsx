import { PanelTitle } from "../components/products/PanelTitle";
import { createPortal } from "react-dom";
import { useTeamSearch } from "../components/teamAutomationFilters";
import { OrdersToolbarContext } from "../components/orders/OrdersToolbar";
/*
 * Task Management, laid out as the Option E template sir approved, on the real
 * task data (designer_pipeline_items through /api/task-management). Groups are
 * the board lists; Sheet, Grouping and Board all start with the group (Loom 3).
 * Clicking a task opens the big pop-up; a step opens the same pop-up on top.
 */
import { Suspense, lazy, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Copy, Activity, ArrowRightLeft, BookOpenCheck, CheckCircle2, ClipboardCopy, ExternalLink, Filter, FolderOpen, LayoutGrid, Layers, Link2, PanelLeft, Pencil, Plus, Rows3, Sheet, Trash2, Users, X } from "lucide-react";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { PageLoadError } from "../components/ui/PageLoader";
import { ConfirmDialog } from "../components/customer-master/ConfirmDialog";
import { StatusEditor } from "../components/task_management/StatusEditor";
import {
  errorMessage, useApplyOpsMutation, useCreateSpaceMutation, useCreateTaskMutation, useDuplicateTaskMutation, useSetListLookMutation, useDeleteListMutation, useDeleteSpaceMutation, useDeleteTaskMutation, useGetBoardQuery,
  useCreateFolderMutation, useDeleteFolderMutation, useMoveListToSpaceMutation, useRenameFolderMutation, useSetStatusLabelMutation, useSetTaskPositionMutation, useUpdateSpaceMutation,
  usePatchTaskMutation, usePrefetch, useRenameListMutation, useSaveListsMutation,
  useGetBoardConnectionQuery, useSetBoardStatusesMutation, useSetTaskBoardStatusMutation, useSetBoardPrioritiesMutation, useSetTaskBoardPriorityMutation,
} from "../store/taskManagementApi";
import { PriorityEditor, defaultPriorities } from "../components/task_management/PriorityEditor";
import { useEscapeLayer } from "../components/task_management/escape";
import { RowMenu, type MenuItem } from "../components/task_management/RowMenu";
import { NewTaskModal, type AfterCreate, type NewTaskFields } from "../components/task_management/NewTaskModal";
import { UnresolvedDialog, openSteps, type OpenStep } from "../components/task_management/UnresolvedDialog";
import { DuplicateTaskModal } from "../components/task_management/DuplicateTaskModal";
import { SidePanel, type PanelPlace } from "../components/task_management/SidePanel";
import type { BlockId } from "../components/task_management/popup/blocks";
import { BoardToolbar, DEFAULT_PREFS, passesPrefs, sortTasks, type BoardPrefs } from "../components/task_management/BoardToolbar";
import { NotificationBell } from "../components/task_management/NotificationBell";
import { MyTasksSection } from "../components/task_management/MyTasks";
import { ActivitySection, TeamSection, agentNames } from "../components/task_management/Sections";
import { BoardView, GroupingView, SheetColumns, SheetColumnsButton, SheetView, type TaskViewProps } from "../components/task_management/TaskViews";
import { SignalsProvider } from "../components/task_template/views/signals";
import { useApplyDesign, useTaskDesign } from "../components/task_template/design/design";
import { CLEAR_PRIORITY, ChoiceMenu, NoticeToast, SearchBox, ViewSwitch, TaskLookContext, TaskStatusesContext, priorityChoice, priorityLevel, statusNameOf, taskStatusLevel, useNotice, type TaskLook } from "../components/task_management/ui";
import {
  GROUP_COLORS, STEP_PRIORITIES, assigneeChoices, boardPriorityId, priorityHome, type BoardPriority, baseStatusOf, boardStatusGroups, customStatusId, groupName, groupTasks, listKey, listLabel, listName, matchesQuery, newBoardStatus, newClientId, peopleOf, sameNameInSpace, withStatus,
  type BoardFolder, type BoardList, type BoardStatus, type BoardSpace, type BoardTask, type Group, type StepSummary,
  groupTitleFor, matchesTaskOwner
} from "../components/task_management/model";
import { COMPLETION_PENDING_STATUS, COMPLETION_REJECTED_STATUS, statusPendingApproval } from "../components/designer/pipelineShared";
import "../components/task_management/template.css";

const BotDetails = lazy(() => import("../components/task_management/BotDetails"));
const TaskPopup = lazy(() => import("../components/task_management/popup/TaskPopup"));
const preloadPopup = () => import("../components/task_management/popup/TaskPopup");

type View = "sheet" | "table" | "board";
type Section = "tasks" | "mine" | "team" | "activity";
type Layer = { taskId: number; path: string[]; tab?: BlockId };

const COLLAPSED_KEY = "tdo.task_management.collapsed";
// The open list tab (All lists / TODO / DONE…) and section survive a refresh.
const LIST_KEY = "tdo.task_management.activeList";
const SECTION_KEY = "tdo.task_management.section";
const SECTIONS_ALL = ["tasks", "mine", "team", "activity"];
const MY_VIEW_KEY = "tdo.task_management.myView";
const PREFS_KEY = "tdo.task_management.boardPrefs.v1";

function readPref<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}
const savePref = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not remembered, still works */ } };

/** Template E's "Show work from" choices; source comes from the task's source_module. */
type SourceKey = "all" | "team" | "sop" | "agenthub";
const SOURCES: [SourceKey, string][] = [["all", "All work"], ["team", "People"], ["sop", "SOP"], ["agenthub", "AgentHub"]];

/** Group by: Status (default, ClickUp-style: Open → Working on it → Stuck → Done) or List. */
type GroupBy = "list" | "status";
const GROUP_BY_KEY = "tdo.task_management.groupBy.v2";
// Template E board columns, each mapped to the real status values. Dropping a
// card on a column sets its status; IN REVIEW sends it for approval, exactly as
// the row menu's "Mark done (needs approval)" does.
const REVIEW = "review";
const STATUS_COLUMNS: { title: string; color: string; status?: string; levels: string[] }[] = [
  { title: "TO DO", color: "#87909E", status: "Open", levels: ["Open", "Not Started"] },
  { title: "IN PROGRESS", color: "#4466FF", status: "Working on it", levels: ["Working on it", COMPLETION_REJECTED_STATUS] },
  { title: "IN REVIEW", color: "#F7A41D", status: REVIEW, levels: [COMPLETION_PENDING_STATUS] },
  { title: "BLOCKED", color: "#E5484D", status: "Stuck", levels: ["Stuck"] },
  { title: "DONE", color: "#00B884", status: "Done", levels: ["Done"] },
];

// Status columns can be dragged into another order; it's remembered per person.
const STATUS_ORDER_KEY = "tdo.task_management.statusOrder.v1";
const byOrder = (order: string[]) => (title: string) => { const i = order.indexOf(title); return i < 0 ? 99 : i; };
function statusGroups(tasks: BoardTask[], order: string[], labels: Record<string, string>): Group[] {
  const rank = byOrder(order);
  return [...STATUS_COLUMNS].sort((a, b) => rank(a.title) - rank(b.title)).map((column) => ({
    title: column.title, label: labels[column.status ?? ""], color: column.color, list: null, status: column.status,
    tasks: tasks.filter((task) => column.levels.includes(taskStatusLevel(task))),
  }));
}

// The DONE section means done: entering it closes the task, leaving it reopens the task.
const MERGED_STATUS = "merged:";
// Sections of their own in Group by Status are the ones made with Add group.
const isSectionList = (title: string, lists: BoardList[]) => Boolean(lists.find((l) => l.title === title)?.is_group);

function sectionStatusChange(task: BoardTask, listTitle: string, canStatus?: boolean): { status?: string } {
  if (!canStatus) return {};
  const toDone = listTitle.trim().toLowerCase() === "done";
  const isDone = taskStatusLevel(task) === "Done";
  return toDone && !isDone ? { status: "Done" } : !toDone && isDone ? { status: "Working on it" } : {};
}

export default function TaskManagementPage({ auth }: { auth?: { user?: unknown }; canEdit?: boolean }) {
  const { data: connection, isLoading: connectionsLoading, isError: connectionsError, refetch: refetchConnections } = useGetBoardConnectionQuery();
  const connectionKey = connection?.connection_key ?? "";
  const ready = Boolean(connectionKey);
  const inWorkspace = Boolean(useContext(OrdersToolbarContext));
  const { data: board, isLoading, isError, refetch } = useGetBoardQuery(connectionKey, {
    skip: !ready, pollingInterval: 20_000, skipPollingIfUnfocused: true, refetchOnFocus: true,
  });

  const [patchTask] = usePatchTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [createTask] = useCreateTaskMutation();
  const [duplicateTask] = useDuplicateTaskMutation();
  const [setListLook] = useSetListLookMutation();
  const [duplicating, setDuplicating] = useState<number | null>(null);
  const [createSpace] = useCreateSpaceMutation();
  const [updateSpace] = useUpdateSpaceMutation();
  const [deleteSpace] = useDeleteSpaceMutation();
  const [moveListToSpace] = useMoveListToSpaceMutation();
  const [setStatusLabel] = useSetStatusLabelMutation();
  const [setBoardStatuses] = useSetBoardStatusesMutation();
  const [setTaskBoardStatus] = useSetTaskBoardStatusMutation();
  const [editingStatuses, setEditingStatuses] = useState(false);
  const [setBoardPriorities] = useSetBoardPrioritiesMutation();
  const [setTaskBoardPriority] = useSetTaskBoardPriorityMutation();
  // "Edit statuses / priorities" from any dropdown: only that task's own board changes.
  const [lookEdit, setLookEdit] = useState<{ kind: "status" | "priority"; list: BoardList } | null>(null);
  const [setTaskPosition] = useSetTaskPositionMutation();
  const [createFolder] = useCreateFolderMutation();
  const [renameFolder] = useRenameFolderMutation();
  const [deleteFolder] = useDeleteFolderMutation();
  // Left panel: hidden on desktop by choice (remembered); a slide-out drawer on small screens.
  // The spaces panel opens on every visit; hiding it lasts for that visit only.
  const [panelHidden, setPanelHidden] = useState(false);
  const [drawer, setDrawer] = useState(false);
  // Toolbar pills (Subtasks, Sort, Filter, Closed, Assignee): this person's view only.
  const [prefs, setPrefs] = useState<BoardPrefs>(() => ({ ...DEFAULT_PREFS, ...readPref<Partial<BoardPrefs>>(PREFS_KEY, {}, (v): v is Partial<BoardPrefs> => Boolean(v) && typeof v === "object") }));
  const changePrefs = (next: BoardPrefs) => { setPrefs(next); savePref(PREFS_KEY, next); };
  const [myView, setMyView] = useState<"assigned" | "today">(() => readPref<"assigned" | "today">(MY_VIEW_KEY, "assigned", (v): v is "assigned" | "today" => v === "assigned" || v === "today"));
  const [deleteTask] = useDeleteTaskMutation();
  const [saveLists] = useSaveListsMutation();
  const [renameList] = useRenameListMutation();
  const [deleteList] = useDeleteListMutation();
  const prefetchTask = usePrefetch("getTask");
  const { notice, show, dismiss } = useNotice();
  // The design published from Task Template › Customize (colours, rows, cards, pills).
  useApplyDesign(useTaskDesign().design);

  // Grouping view hidden (Loom review): a saved "table" falls back to Sheet.
  // Opens on the Board every time; Sheet lasts for the visit.
  const [view, setView] = useState<View>("board");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(readPref<string[]>(COLLAPSED_KEY, [], (v): v is string[] => Array.isArray(v))));
  const [section, setSection] = useState<Section>(() => readPref<Section>(SECTION_KEY, "tasks", (v): v is Section => typeof v === "string" && SECTIONS_ALL.includes(v)));
  const [activeList, setActiveList] = useState(() => readPref<string>(LIST_KEY, "all", (v): v is string => typeof v === "string" && v.length > 0));
  useEffect(() => { savePref(SECTION_KEY, section); }, [section]);
  useEffect(() => { savePref(LIST_KEY, activeList); }, [activeList]);
  const { search: query, setSearch: setQuery } = useTeamSearch();
  const deferredQuery = useDeferredValue(query);
  const [person, setPerson] = useState<string | null>(null);
  const [source, setSource] = useState<SourceKey>("all");
  const [chosenGroupBy, setGroupBy] = useState<GroupBy>(() => { try { return localStorage.getItem(GROUP_BY_KEY) === "list" ? "list" : "status"; } catch { return "status"; } });
  const [statusOrder, setStatusOrder] = useState<string[]>(() => readPref<string[]>(STATUS_ORDER_KEY, [], (v): v is string[] => Array.isArray(v)));
  // One open board always shows its status columns. Asking for List means "show the boards", so step out to its space.
  const changeGroupBy = (next: GroupBy) => { if (next === "list" && openBoard) setActiveList(openBoard.space_id ? `space:${openBoard.space_id}` : "all"); setGroupBy(next); try { localStorage.setItem(GROUP_BY_KEY, next); } catch { /* private mode */ } };
  const [stack, setStack] = useState<Layer[]>([]);
  const [openBot, setOpenBot] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | { kind: "new-task" } | { kind: "rename-list"; list: BoardList } | { kind: "rename-task"; task: BoardTask }>(null);
  const [confirm, setConfirm] = useState<{ title: string; detail: string; label: string; run: () => void } | null>(null);
  useEscapeLayer(() => setConfirm(null), Boolean(confirm));

  // ---- deep links: ?task=<id>&step=<a/b>
  const [params, setParams] = useSearchParams();
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current) return;
    linked.current = true;
    const spaceLink = params.get("space");
    if (spaceLink) { setSection("tasks"); setActiveList(`space:${spaceLink}`); }
    const id = Number(params.get("task"));
    if (!Number.isFinite(id) || id <= 0) return;
    const step = (params.get("step") || "").split("/").filter(Boolean);
    setStack([{ taskId: id, path: step }]);
  }, [params]);
  useEffect(() => {
    const top = stack[stack.length - 1];
    const next = new URLSearchParams(params);
    if (top) {
      next.set("task", String(top.taskId));
      if (top.path.length) next.set("step", top.path.join("/")); else next.delete("step");
    } else {
      next.delete("task");
      next.delete("step");
    }
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [stack, params, setParams]);

  // The pop-up code loads while the page is idle, so the first click opens at once.
  useEffect(() => {
    if ("requestIdleCallback" in window) window.requestIdleCallback(() => void preloadPopup());
    else setTimeout(() => void preloadPopup(), 600);
  }, []);

  const hoverTimer = useRef<number | undefined>(undefined);
  const onPrefetch = useCallback((id: number) => {
    if (id < 0) return; // still saving
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => prefetchTask(id, { ifOlderThan: 60 }), 150);
  }, [prefetchTask]);

  const me = board?.me;
  const lists = board?.lists ?? [];
  const tasks = board?.tasks ?? [];
  // Column names belong to one board. A new board starts with the default names.
  const labelScope = activeList === "all" ? "all" : activeList.startsWith("space:") ? activeList.slice(6) : lists.find((l) => l.title === activeList)?.id ?? "all";
  // The open board's own statuses, if someone has set them with Edit statuses.
  const openBoard = lists.find((l) => l.title === activeList) ?? null;
  const customStatuses = openBoard ? board?.board_statuses?.[openBoard.id] ?? null : null;
  const groupBy: GroupBy = openBoard ? "status" : chosenGroupBy;
  // Wherever a task shows, it reads its own board's statuses.
  // Group by List: every section is a status. A task waiting for approval keeps its review controls.
  const listStatuses = useMemo(() => lists.map((l): BoardStatus => ({
    id: `list:${l.id}`, name: listName(l.title), color: l.color, group: "active", list: l.title, owns: (task) => groupTitleFor(task, lists) === l.title,
  })), [lists]);
  // Group by Status outside one board: the default columns, then the added sections.
  const statusView = groupBy === "status" && !openBoard;
  // One board's columns: its own statuses, or the defaults under its own names.
  const statusesOfBoard = useCallback((list: BoardList): BoardStatus[] => {
    const own = board?.board_statuses?.[list.id];
    if (own) return own; // a board's own columns, none at all included (a new board starts empty)
    const labels: Record<string, string> = board?.status_labels?.[list.id] ?? {};
    return [...STATUS_COLUMNS].sort((a, b) => byOrder(statusOrder)(a.title) - byOrder(statusOrder)(b.title)).map((c): BoardStatus => ({
      id: `def:${c.title}`, name: labels[c.status ?? ""] || c.title, color: c.color, group: c.status === "Done" ? "done" : c.status === "Open" ? "not_started" : "active",
      // A renamed In review column no longer means "send for approval".
      real: c.status === REVIEW && !/\breview/i.test(labels[REVIEW] || c.title) ? "Working on it" : c.status,
      owns: (task) => !isSectionList(groupTitleFor(task, lists), lists) && c.levels.includes(taskStatusLevel(task)),
    }));
  }, [board?.board_statuses, board?.status_labels, statusOrder, lists]);
  const statusesFor = useCallback((task: BoardTask): BoardStatus[] | null => {
    const title = groupTitleFor(task, lists);
    if (groupBy === "list") return lists.some((l) => l.title === title) && taskStatusLevel(task) !== COMPLETION_PENDING_STATUS ? listStatuses : null;
    const home = lists.find((l) => l.title === title);
    if (!home) return null;
    if (home.is_group) return [...listStatuses.filter((s) => s.list === home.title), ...statusesOfBoard(lists[0])];
    const own = statusesOfBoard(home);
    return own.length ? own : null; // a board with no columns yet: the task keeps the plain statuses
  }, [lists, groupBy, listStatuses, statusesOfBoard]);
  const statusFilterOptions = useMemo(() => {
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    const scope = openBoard ? [openBoard] : spaceId ? lists.filter((l) => l.space_id === spaceId) : lists;
    if (groupBy === "list") return [...new Set(scope.map((l) => listName(l.title)))];
    return [...new Set(scope.flatMap((l) => statusesOfBoard(l).map((s) => s.name)))];
  }, [activeList, openBoard, lists, groupBy, statusesOfBoard]);
  const statusLabels = useMemo(() => ({ ...board?.status_labels?.[labelScope] }), [board?.status_labels, labelScope]);
  // A task's own board priority name (null when its board uses the default four), for Filter.
  const ownPriorityName = useCallback((task: BoardTask): string | null => {
    const list = lists.find((l) => l.title === groupTitleFor(task, lists));
    const own = list && !list.is_group ? board?.board_priorities?.[list.id] : null;
    if (!own?.length) return null;
    const cleared = priorityChoice(task.priority) === CLEAR_PRIORITY;
    return priorityHome({ priority: cleared ? "" : priorityLevel(task.priority), priority_id: task.priority_id }, own)?.name ?? null;
  }, [lists, board?.board_priorities]);
  // Board priorities in view (same name on two boards = one chip), offered in Filter after the four levels.
  const priorityFilterOptions = useMemo(() => {
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    const scope = openBoard ? [openBoard] : spaceId ? lists.filter((l) => l.space_id === spaceId) : lists;
    const seen = new Map<string, BoardPriority>();
    for (const l of scope) for (const p of board?.board_priorities?.[l.id] ?? []) if (!seen.has(p.name.trim().toLowerCase())) seen.set(p.name.trim().toLowerCase(), p);
    return [...seen.values()];
  }, [activeList, openBoard, lists, board?.board_priorities]);

  // ---- filtering: list tab → person → search
  const inScope = useMemo(() => {
    const allGroups = groupTasks(tasks, lists);
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    const byList = activeList === "all" ? allGroups
      : spaceId ? allGroups.filter((group) => group.list?.space_id === spaceId)
        : allGroups.filter((group) => group.title === activeList);
    if (groupBy !== "status") return byList;
    const scoped = byList.flatMap((group) => group.tasks);
    if (customStatuses) return boardStatusGroups(scoped, customStatuses, taskStatusLevel);
    if (openBoard) return statusGroups(scoped, statusOrder, statusLabels);
    // All tasks or a space: every board's column names, and the same name from any board is one column.
    const columns = new Map<string, Group & { rank: number }>();
    const add = (name: string, color: string, rank: number) => {
      const key = name.trim().toLowerCase();
      if (!columns.has(key)) columns.set(key, { title: name, color, list: null, status: `${MERGED_STATUS}${name}`, tasks: [], rank });
      return columns.get(key)!;
    };
    byList.forEach((group) => {
      if (!group.list) return;
      if (group.list.is_group) add(listName(group.list.title), group.list.color, 1);
      else statusesOfBoard(group.list).forEach((s) => add(s.name, s.color, s.group === "not_started" ? 0 : s.group === "done" ? 2 : 1));
    });
    scoped.forEach((task) => add(statusNameOf(task, statusesFor(task)), "#87909E", 1).tasks.push(task));
    return [...columns.values()].sort((a, b) => a.rank - b.rank);
  }, [tasks, lists, activeList, groupBy, statusOrder, statusLabels, customStatuses, openBoard, statusesOfBoard, statusesFor]);
  const scopedTasks = useMemo(() => inScope.flatMap((group) => group.tasks), [inScope]);
  // One filter for the board and every count, so counts always match what's shown.
  const visible = useCallback((task: BoardTask) =>
    (source === "all" || (task.source ?? "team") === source) &&
    matchesTaskOwner(task, person) && matchesQuery(task, deferredQuery)
    && passesPrefs(task, prefs, (t) => statusNameOf(t, statusesFor(t)), ownPriorityName),
    [source, person, deferredQuery, prefs, statusesFor, ownPriorityName]);
  const groups = useMemo<Group[]>(() => inScope.map((group) => ({ ...group, tasks: sortTasks(group.tasks.filter(visible), prefs) })), [inScope, visible, prefs]);
  const shown = groups.reduce((n, group) => n + group.tasks.length, 0);
  const noSourceTasks = section === "tasks" && shown === 0 && source !== "all";
  // Per-source counts follow the search and person filter, like every other count.
  const sourceCount = (key: SourceKey) => scopedTasks.filter((task) =>
    (key === "all" || (task.source ?? "team") === key) &&
    matchesTaskOwner(task, person) && matchesQuery(task, deferredQuery)).length;

  // ---- actions
  const notifyError = useCallback((error: unknown) => show(errorMessage(error), "error"), [show]);

  const patch = useCallback(async (task: BoardTask, changes: Parameters<typeof patchTask>[0]["patch"]) => {
    try {
      await patchTask({ connectionKey, id: task.id, patch: changes }).unwrap();
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [patchTask, connectionKey, notifyError]);

  const onMove = useCallback((task: BoardTask, listTitle: string) => {
    const before = task.board_list ?? "";
    void patch(task, { board_list: listTitle, ...sectionStatusChange(task, listTitle, me?.can_status) }).then((ok) => {
      if (ok) show(`Moved “${task.image_label}” to ${listName(listTitle)}`, "ok", { label: "Undo", run: () => void patch(task, { board_list: before }) });
    });
  }, [patch, show, me?.can_status]);

  const realStatus = (status: BoardStatus, progress: number) => { const base = baseStatusOf(status); return base === REVIEW ? statusPendingApproval(progress) : base; };
  const applyStatus = useCallback(function onStatus(task: BoardTask, picked: string): void {
    if (picked.startsWith(MERGED_STATUS)) {
      const name = picked.slice(MERGED_STATUS.length).trim().toLowerCase();
      const target = statusesFor(task)?.find((s) => s.name.trim().toLowerCase() === name);
      const group = lists.find((l) => l.is_group && listName(l.title).trim().toLowerCase() === name);
      if (target) onStatus(task, `custom:${target.id}`);
      else if (group) onMove(task, group.title);
      else show(`${listName(task.board_list ?? "This board")} has no “${picked.slice(MERGED_STATUS.length)}” status`, "error");
      return;
    }
    const customId = customStatusId(picked);
    const custom = customId ? statusesFor(task)?.find((s) => s.id === customId) : null;
    if (custom?.list) { onMove(task, custom.list); return; }
    if (customId?.startsWith("def:")) { const real = statusesFor(task)?.find((s) => s.id === customId)?.real; if (real) onStatus(task, real); return; }
    if (custom) {
      void setTaskBoardStatus({ connectionKey, id: task.id, status_id: custom.id, status: realStatus(custom, task.progress ?? 0) }).unwrap().catch(notifyError);
      return;
    }
    const before = task.manual_status;
    const review = picked === REVIEW;
    const status = review ? statusPendingApproval(task.progress ?? 0) : picked;
    // A default column on the all-boards view: leaving an added section means going back to the shared list.
    const leave = statusView && isSectionList(groupTitleFor(task, lists), lists) ? { board_list: status === "Done" ? "DONE" : "TODO" } : {};
    void patch(task, { status, ...leave }).then((ok) => {
      if (ok && before) show(review ? "Sent for review" : `Status set to ${status}`, "ok", { label: "Undo", run: () => void patch(task, { status: before }) });
    });
  }, [patch, show, statusesFor, setTaskBoardStatus, connectionKey, notifyError, onMove, statusView, lists]);

  // Closing a task with open subtasks asks first. A queue, because a bulk action can close several.
  const [unresolved, setUnresolved] = useState<{ task: BoardTask; items: OpenStep[]; proceed: () => void }[]>([]);
  const guardDone = useCallback((task: BoardTask, proceed: () => void) => {
    const items = openSteps(task.steps ?? []);
    if (items.length) setUnresolved((queue) => [...queue, { task, items, proceed }]);
    else proceed();
  }, []);
  const closesTask = useCallback((task: BoardTask, picked: string) => {
    if (picked === "Done") return true;
    const name = picked.startsWith(MERGED_STATUS) ? picked.slice(MERGED_STATUS.length).trim().toLowerCase() : null;
    const id = customStatusId(picked);
    const target = statusesFor(task)?.find((s) => (name ? s.name.trim().toLowerCase() === name : s.id === id));
    return Boolean(target && (target.group === "done" || target.real === "Done" || target.list?.trim().toLowerCase() === "done"));
  }, [statusesFor]);
  const onStatus = useCallback((task: BoardTask, picked: string) => {
    if (closesTask(task, picked)) guardDone(task, () => applyStatus(task, picked));
    else applyStatus(task, picked);
  }, [closesTask, guardDone, applyStatus]);
  const finishUnresolved = (resolve: boolean) => {
    const current = unresolved[0];
    setUnresolved((queue) => queue.slice(1));
    if (!resolve) { current.proceed(); return; }
    void applyOps({ connectionKey, id: current.task.id, ops: current.items.map((item) => ({ target: "steps" as const, op: "update" as const, path: item.path, value: { done: true } })) })
      .unwrap().then(() => current.proceed()).catch(notifyError);
  };

  // The board a task belongs to (an added section has no statuses or priorities of its own).
  const boardOf = useCallback((task: BoardTask) => {
    const list = lists.find((l) => l.title === groupTitleFor(task, lists));
    return list && !list.is_group ? list : null;
  }, [lists]);
  const prioritiesFor = useCallback((task: BoardTask): BoardPriority[] | null => {
    const list = boardOf(task);
    const own = list ? board?.board_priorities?.[list.id] : null;
    return own?.length ? own : null;
  }, [boardOf, board?.board_priorities]);
  const onPriority = useCallback((task: BoardTask, value: string) => {
    const id = boardPriorityId(value);
    if (!id) { void patch(task, { priority: value }); return; }
    const picked = prioritiesFor(task)?.find((p) => p.id === id);
    if (picked) void setTaskBoardPriority({ connectionKey, id: task.id, priority_id: picked.id, priority: picked.base ?? "" }).unwrap().catch(notifyError);
  }, [patch, prioritiesFor, setTaskBoardPriority, connectionKey, notifyError]);
  const editLook = useCallback((kind: "status" | "priority", task: BoardTask) => {
    const list = boardOf(task);
    if (list) setLookEdit({ kind, list });
    else show(`Move this task onto a board to give it its own ${kind === "status" ? "statuses" : "priorities"}`, "error");
  }, [boardOf, show]);
  const look = useMemo<TaskLook>(() => ({ prioritiesFor, editLook: me?.can_edit ? editLook : undefined, onPriority }),
    [prioritiesFor, editLook, onPriority, me?.can_edit]);
  const onAssignee = useCallback((task: BoardTask, name: string) => { void patch(task, { assigned_user: name }); }, [patch]);
  const agents = useMemo(() => agentNames(tasks), [tasks]);
  const sourceOf = useCallback((id: number) => tasks.find((task) => task.id === id)?.source ?? "team", [tasks]);
  // Settings users + existing assignees, with you first (like ClickUp's "Me").
  const peopleNames = useMemo(() => {
    const all = assigneeChoices(board);
    const self = board?.me.name?.trim();
    if (!self) return all;
    return [self, ...all.filter((n) => n.toLowerCase() !== self.toLowerCase())];
  }, [board]);
  // Filtering by person covers everyone on a task (old names included), not only Settings users.
  const filterPeople = useMemo(() => {
    const seen = new Map<string, string>();
    for (const name of [...peopleNames, ...tasks.flatMap((t) => peopleOf(t.assigned_user))]) if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [peopleNames, tasks]);
  const allTags = useMemo(() => [...new Set(tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b)), [tasks]);

  const onStepDone = useCallback((task: BoardTask, step: StepSummary, path: string[] = [step.id]) => {
    void applyOps({ connectionKey, id: task.id, ops: [{ target: "steps", op: "update", path, value: { done: !step.done } }] })
      .unwrap().catch(notifyError);
  }, [applyOps, connectionKey, notifyError]);

  const onCreate = useCallback(async (groupTitle: string, label: string, priority?: string, note?: string, extras?: { assigned_user?: string; due_date?: string }) => {
    // A new task is a People task with no one assigned: drop any filter that would hide it.
    setSource((cur) => (cur === "sop" || cur === "agenthub" ? "all" : cur));
    setPerson(null);
    setQuery("");
    try {
      // A task added to DONE starts Done, for people allowed to set that status.
      const status = me?.can_status && groupTitle.trim().toLowerCase() === "done" ? "Done" : undefined;
      await createTask({ connectionKey, label, board_list: groupTitle, status, priority, note, assigned_user: extras?.assigned_user, due_date: extras?.due_date }).unwrap();
      // Stay where you are if the task shows here; otherwise go to the board it went to.
      const target = lists.find((l) => l.title === groupTitle);
      setActiveList((cur) => (cur === "all" || cur === groupTitle || cur === `space:${target?.space_id}` ? cur : groupTitle));
      show(`Task “${label}” added to ${listName(groupTitle)}`);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [createTask, connectionKey, me, show, notifyError, lists]);

  // Board "+" / "Add task" on a status column: one request, so a task can never land in the wrong column.
  // The New task modal: one request for the task, then its tags.
  const createFromModal = useCallback(async (fields: NewTaskFields, after: AfterCreate) => {
    const picked = fields.status;
    const real = picked ? (picked.real === REVIEW ? statusPendingApproval(0) : picked.real ?? realStatus(picked, 0)) : undefined;
    const fallback = me?.can_status && fields.board_list.trim().toLowerCase() === "done" ? "Done" : undefined;
    setSource((cur) => (cur === "sop" || cur === "agenthub" ? "all" : cur));
    setPerson(null);
    setQuery("");
    try {
      // A board's own priority: the task gets its level, then the board priority itself.
      const ownId = boardPriorityId(fields.priority);
      const own = ownId ? board?.board_priorities?.[lists.find((l) => l.title === fields.board_list)?.id ?? ""]?.find((p) => p.id === ownId) : undefined;
      const { id } = await createTask({
        connectionKey, label: fields.label, board_list: fields.board_list, status: real === "Open" ? undefined : real ?? fallback, status_id: picked && !picked.real ? picked.id : undefined,
        priority: own ? own.base ?? "" : fields.priority, note: fields.note, assigned_user: fields.assigned_user || undefined, due_date: fields.due_date || undefined,
      }).unwrap();
      if (own) await setTaskBoardPriority({ connectionKey, id, priority_id: own.id, priority: own.base ?? "" }).unwrap();
      if (fields.tags.length) await applyOps({ connectionKey, id, ops: fields.tags.map((tag) => ({ target: "tags" as const, op: "add" as const, value: tag })) }).unwrap();
      const target = lists.find((l) => l.title === fields.board_list);
      setActiveList((cur) => (cur === "all" || cur === fields.board_list || cur === `space:${target?.space_id}` ? cur : fields.board_list));
      show(`Task “${fields.label}” added to ${listName(fields.board_list)}`);
      if (after === "open") setStack([{ taskId: id, path: [] }]);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [createTask, applyOps, connectionKey, me, lists, show, notifyError, board?.board_priorities, setTaskBoardPriority]);

  const onCreateInStatus = useCallback(async (status: string, label: string, extras?: { assigned_user?: string; due_date?: string; priority?: string }) => {
    // In a space's status view the card joins that space's first board, or it would vanish from the view.
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    let list = lists.find((l) => (spaceId ? l.space_id === spaceId : l.title === activeList))?.title ?? "TODO";
    let merged: BoardStatus | undefined;
    if (status.startsWith(MERGED_STATUS)) {
      // A merged column: the first board in view that has this name.
      const name = status.slice(MERGED_STATUS.length).trim().toLowerCase();
      for (const candidate of lists.filter((l) => !spaceId || l.space_id === spaceId)) {
        merged = candidate.is_group
          ? (listName(candidate.title).trim().toLowerCase() === name ? listStatuses.find((s) => s.list === candidate.title) : undefined)
          : statusesOfBoard(candidate).find((s) => s.name.trim().toLowerCase() === name);
        if (merged) { list = candidate.title; break; }
      }
    }
    setSource((cur) => (cur === "sop" || cur === "agenthub" ? "all" : cur));
    setPerson(null);
    setQuery("");
    try {
      const customId = customStatusId(status);
      const custom = merged?.real || merged?.list ? null : merged ?? (customId ? customStatuses?.find((s) => s.id === customId) : null);
      const picked = merged?.list ? "Open" : merged?.real ?? status;
      const real = custom ? realStatus(custom, 0) : picked === REVIEW ? statusPendingApproval(0) : picked;
      await createTask({ connectionKey, label, board_list: list, status: real === "Open" ? undefined : real, status_id: custom?.id, ...extras }).unwrap();
      show(`Task “${label}” added`);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [activeList, lists, createTask, connectionKey, show, notifyError, customStatuses, listStatuses, statusesOfBoard]);

  const onAddStep = useCallback((task: BoardTask, text: string) => {
    void applyOps({ connectionKey, id: task.id, ops: [{ target: "steps", op: "add", path: [], value: { id: newClientId("s"), text } }] })
      .unwrap().then(() => show(`Subtask added to “${task.image_label}”`)).catch(notifyError);
  }, [applyOps, connectionKey, show, notifyError]);

  const removeTask = useCallback((task: BoardTask) => {
    setStack((prev) => prev.filter((layer) => layer.taskId !== task.id));
    void deleteTask({ connectionKey, id: task.id }).unwrap()
      .then(() => show(`Deleted “${task.image_label}”`))
      .catch(notifyError);
  }, [deleteTask, connectionKey, show, notifyError]);

  const copy = useCallback((text: string, label: string) => {
    void navigator.clipboard?.writeText(text).then(() => show(`${label} copied`), () => show(`Couldn't copy the ${label.toLowerCase()}`, "error"));
  }, [show]);

  // One window at a time: a subtask opens on its own (its breadcrumb leads back to the task), not on top of it.
  const open = useCallback((taskId: number, path: string[] = []) => { if (taskId < 0) return; setStack([{ taskId, path }]); }, []);

  const menuFor = useCallback((task: BoardTask): MenuItem[] => {
    if (!me) return [];
    const level = taskStatusLevel(task);
    const current = lists.find((l) => l.title.toLowerCase() === (task.board_list || "").toLowerCase())?.title;
    const items: MenuItem[] = [
      { label: "Open", icon: <ExternalLink size={14} />, onSelect: () => open(task.id) },
    ];
    if (me.can_edit) items.push({ label: "Rename", icon: <Pencil size={14} />, onSelect: () => setDialog({ kind: "rename-task", task }) });
    if (me.can_status && (level !== COMPLETION_PENDING_STATUS || me.can_review)) {
      items.push(level === "Done"
        ? { label: "Reopen", icon: <CheckCircle2 size={14} />, onSelect: () => onStatus(task, "Working on it") }
        : { label: "Mark done", icon: <CheckCircle2 size={14} />, onSelect: () => onStatus(task, "Done") });
    } else if (level !== "Done" && !String(task.manual_status || "").startsWith("Done (Pending") && (me.role === "employee" || me.role === "manager")) {
      items.push({ label: "Mark done (needs approval)", icon: <CheckCircle2 size={14} />, onSelect: () => guardDone(task, () => void patch(task, { status: statusPendingApproval(task.progress ?? 0) })) });
    }
    if (me.can_edit && lists.length) {
      items.push({ separator: true }, {
        label: "Move to list", icon: <ArrowRightLeft size={14} />,
        submenu: lists.filter((l) => l.title !== current).map((l) => ({ label: listLabel(l.title, lists), onSelect: () => onMove(task, l.title) })),
      });
    }
    items.push(
      { separator: true },
      ...(me.can_create ? [{ label: "Duplicate", icon: <Copy size={14} />, onSelect: () => setDuplicating(task.id) }] : []),
      { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(`${window.location.origin}/task-management?task=${task.id}`, "Link") },
      { label: "Copy ID", icon: <ClipboardCopy size={14} />, onSelect: () => copy(`#${task.id}`, "ID") },
    );
    if (me.can_edit) {
      items.push({ separator: true }, {
        label: "Delete", icon: <Trash2 size={14} />, danger: true,
        onSelect: () => setConfirm({ title: "Delete this task?", detail: `“${task.image_label}” is removed everywhere, including Task Sheet. An admin can restore it from Settings › Recycle Bin.`, label: "Delete", run: () => removeTask(task) }),
      });
    }
    return items;
  }, [me, lists, open, onStatus, onMove, patch, copy, removeTask, guardDone]);

  const askDeleteList = useCallback((list: BoardList) => setConfirm({
    // Called a board in the side panel (its "Delete board"), so the dialog says the same.
    title: `Delete the “${listName(list.title)}” board?`, detail: "Its tasks move to TODO. No task is deleted. An admin can restore the board from Settings › Recycle Bin.", label: "Delete board",
    run: () => void deleteList({ connectionKey, list }).unwrap().then(() => { setActiveList((cur) => (cur === list.title ? "all" : cur)); show(`List “${listName(list.title)}” deleted`); }).catch(notifyError)
  }), [connectionKey, deleteList, show, notifyError]);

  const groupMenuFor = useCallback((group: Group): MenuItem[] | null => {
    if (!me?.can_edit || !group.list) return null;
    const list = group.list;
    // TODO can't be renamed or deleted, so it gets no ⋯ menu at all (no greyed-out options).
    if (list.title.trim().toLowerCase() === "todo") return null;
    return [
      { label: "Rename list", icon: <Pencil size={14} />, onSelect: () => setDialog({ kind: "rename-list", list }) },
      { label: "Delete list", icon: <Trash2 size={14} />, danger: true, onSelect: () => askDeleteList(list) },
    ];
  }, [me, askDeleteList]);

  const toggleGroup = useCallback((title: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(title)) next.delete(title); else next.add(title);
    savePref(COLLAPSED_KEY, [...next]);
    return next;
  }), []);

  const changeView = (next: View) => setView(next);

  const run = useCallback((promise: Promise<unknown>, done?: string) => { void promise.then(() => { if (done) show(done); }).catch(notifyError); }, [show, notifyError]);
  const renameListTo = useCallback((list: BoardList, title: string) => {
    if (sameNameInSpace(title, list.space_id, lists, list.id)) { show("This space already has a list with that name", "error"); return; }
    const key = listKey(title, list.id, lists);
    run(renameList({ connectionKey, oldTitle: list.title, newTitle: key }).unwrap().then(() => { setActiveList((cur) => (cur === list.title ? key : cur)); }), "List renamed");
  }, [lists, renameList, connectionKey, run, show]);
  // Board "+ Add group": a new list in the space you're looking at (or the first one).
  const editableStatuses = (): BoardStatus[] => (customStatuses ?? statusGroups([], statusOrder, statusLabels).map((g, i, all) => ({
    // Two columns can share a team name, but a board's statuses need their own: the later one keeps its original.
    id: newClientId("st-"), name: all.slice(0, i).some((o) => groupName(o).toLowerCase() === groupName(g).toLowerCase()) ? g.title : groupName(g), color: g.color,
    group: g.status === "Done" ? "done" : g.status === "Open" ? "not_started" : "active",
    base: g.status === "Stuck" || g.status === REVIEW ? g.status : undefined,
  })));
  const editableStatusesFor = (list: BoardList): BoardStatus[] => {
    const own = board?.board_statuses?.[list.id];
    if (own) return own;
    const shown = statusesOfBoard(list);
    return shown.map((st, i) => ({
      id: newClientId("st-"), color: st.color, group: st.group,
      name: shown.slice(0, i).some((o) => o.name.toLowerCase() === st.name.toLowerCase()) ? `${st.name} ${i + 1}` : st.name,
      base: st.real === "Stuck" ? "Stuck" : st.real === REVIEW ? "review" : undefined,
    }));
  };
  const addGroup = useCallback((title: string, color?: string) => {
    // On an open board's status columns, a new group is a new status of that board, with the name and colour given.
    if (openBoard && groupBy === "status") {
      const current = editableStatuses();
      if (current.some((s) => s.name.toLowerCase() === title.toLowerCase())) { show("This board already has a status with that name", "error"); return false; }
      const added = newBoardStatus(title, color ?? GROUP_COLORS[current.length % GROUP_COLORS.length], current);
      run(setBoardStatuses({ connectionKey, listId: openBoard.id, statuses: withStatus(current, added) }).unwrap(), `List “${title}” added`);
      return true;
    }
    // The new group joins the space you're looking at (a space, or a list inside one); otherwise none.
    const here = activeList.startsWith("space:") ? activeList.slice(6) : lists.find((l) => l.title === activeList)?.space_id ?? null;
    if (sameNameInSpace(title, here, lists)) { show("This space already has a list with that name", "error"); return false; }
    const id = newClientId("list-");
    run(saveLists({ connectionKey, lists: [...lists, { id, title: listKey(title, id, lists), position: lists.length, color: color ?? GROUP_COLORS[lists.length % GROUP_COLORS.length], space_id: here, is_group: true }] }).unwrap(), `List “${title}” added`);
    return true;
  }, [lists, activeList, board?.spaces, saveLists, connectionKey, run, show, openBoard, groupBy, customStatuses, statusOrder, statusLabels, setBoardStatuses]);

  // Drag a board column onto another: lists save the new order for everyone, status columns per person.
  const reorderColumns = useCallback((from: string, to: string) => {
    const move = <T,>(items: T[], key: (item: T) => string) => {
      const next = [...items];
      const a = next.findIndex((i) => key(i) === from), b = next.findIndex((i) => key(i) === to);
      if (a < 0 || b < 0) return null;
      next.splice(b, 0, next.splice(a, 1)[0]);
      return next;
    };
    if (groupBy === "status") {
      const rank = byOrder(statusOrder);
      const next = move(STATUS_COLUMNS.map((c) => c.title).sort((x, y) => rank(x) - rank(y)), (t) => t);
      if (next) { setStatusOrder(next); savePref(STATUS_ORDER_KEY, next); }
      return;
    }
    const next = move(lists, (l) => l.title);
    if (next) void saveLists({ connectionKey, lists: next }).unwrap().catch(notifyError);
  }, [groupBy, statusOrder, lists, saveLists, connectionKey, notifyError]);

  const viewProps: TaskViewProps | null = me ? {
    groups, me, collapsed, onToggleGroup: toggleGroup, onOpen: open, onPrefetch, menuFor, groupMenuFor,
    onCreate: (title: string, label: string, extras?: { assigned_user?: string; due_date?: string; priority?: string }) => onCreate(title, label, extras?.priority, undefined, extras),
    onMove, onStatus, onPriority, onAssignee, people: peopleNames, lists, onStepDone, user: auth?.user,
    onDeleteColumn: me.can_edit ? askDeleteList : undefined,
    onDone: (task: BoardTask) => onStatus(task, "Done"),
    allSubtasks: prefs.subtasks,
    onDue: (task: BoardTask, date: string) => { void patch(task, { due_date: date }); },
    onReorder: (task: BoardTask, position: number) => { void setTaskPosition({ connectionKey, id: task.id, position }).unwrap().catch(notifyError); },
    onTag: (task: BoardTask, tag: string, add: boolean) => {
      void applyOps({ connectionKey, id: task.id, ops: [{ target: "tags", op: add ? "add" : "delete", value: tag }] }).unwrap().catch(notifyError);
    },
    allTags,
    onArchive: me.can_edit ? (list: BoardTask[], title: string) => setConfirm({
      title: `Archive ${list.length} ${list.length === 1 ? "task" : "tasks"}?`,
      detail: `Everything in “${title}” moves to Settings › Recycle Bin, where an admin can restore it.`,
      label: "Archive",
      run: () => list.forEach(removeTask),
    }) : undefined,
    onAddStep,
    onStepUpdate: (task: BoardTask, path: string[], value: Record<string, string>) => {
      void applyOps({ connectionKey, id: task.id, ops: [{ target: "steps", op: "update", path, value }] }).unwrap().catch(notifyError);
    },
    onAddChildStep: (task: BoardTask, parentPath: string[], text: string) => {
      void applyOps({ connectionKey, id: task.id, ops: [{ target: "steps", op: "add", path: parentPath, value: { id: newClientId("s"), text } }] })
        .unwrap().then(() => show(`Subtask added to “${task.image_label}”`)).catch(notifyError);
    },
    onRenameTask: (task: BoardTask) => setDialog({ kind: "rename-task", task }),
    onCreateInStatus,
    onRenameList: me.can_edit ? renameListTo : undefined,
    onEditStatuses: me.can_edit && openBoard ? () => setEditingStatuses(true) : undefined,
    onDeleteStatus: me.can_edit && openBoard ? (group: Group) => {
      // Any column can go, the last one too (owner's Loom): its tasks are never deleted or hidden.
      const name = groupName(group);
      const rest = editableStatuses().filter((s) => s.name !== name);
      setConfirm({
        title: `Delete the “${name}” status?`,
        detail: `Only on ${listName(openBoard.title)}. No task is deleted: ${!group.tasks.length ? "it has no tasks."
          : rest.length ? "its tasks move to the next matching status." : "its tasks wait under “Other” until the board has a column again."}`,
        label: "Delete status",
        run: () => run(setBoardStatuses({ connectionKey, listId: openBoard.id, statuses: rest }).unwrap(), `Status “${name}” deleted`),
      });
    } : undefined,
    onRecolorStatus: me.can_edit && openBoard ? (group: Group, color: string) => {
      const name = groupName(group);
      run(setBoardStatuses({ connectionKey, listId: openBoard.id, statuses: editableStatuses().map((s) => (s.name === name ? { ...s, color } : s)) }).unwrap());
    } : undefined,
    onRenameStatus: me.can_edit ? (status: string, label: string) => {
      const customId = customStatusId(status);
      if (customId) {
        if (label && openBoard && customStatuses) void setBoardStatuses({ connectionKey, listId: openBoard.id, statuses: customStatuses.map((s) => (s.id === customId ? { ...s, name: label } : s)) }).unwrap().then(() => show("Column renamed")).catch(notifyError);
        return;
      }
      void setStatusLabel({ connectionKey, scope: labelScope, status, label }).unwrap().then(() => show(label ? "Column renamed" : "Name reset")).catch(notifyError);
    } : undefined,
    onAddGroup: me.can_edit ? addGroup : undefined,
    onReorderColumns: groupBy === "status" || me.can_edit ? reorderColumns : undefined,
  } : null;

  const tabs = useMemo(() => [
    { key: "all", label: "All lists", count: tasks.filter(visible).length },
    ...groupTasks(tasks, lists).map((group) => ({ key: group.title, label: groupName(group), count: group.tasks.filter(visible).length, color: group.color, menu: groupMenuFor(group) })),
  ], [tasks, lists, groupMenuFor, visible]);
  const myOpen = useMemo(() => tasks.filter((t) => taskStatusLevel(t) !== "Done"
    && peopleOf(t.assigned_user).some((n) => n.toLowerCase() === (me?.name ?? "").trim().toLowerCase())).length, [tasks, me?.name]);
  // ---- left panel: where you are, and the space / list actions behind it
  const place: PanelPlace = section === "mine" ? { kind: "mine", view: myView } : activeList === "all" ? { kind: "all" }
    : activeList.startsWith("space:") ? { kind: "space", id: activeList.slice(6) } : { kind: "list", title: activeList };
  const onPlace = useCallback((next: PanelPlace) => {
    setDrawer(false);
    if (next.kind === "mine") { setSection("mine"); setMyView(next.view); savePref(MY_VIEW_KEY, next.view); return; }
    setSection((cur) => (cur === "mine" ? "tasks" : cur));
    setActiveList(next.kind === "all" ? "all" : next.kind === "space" ? `space:${next.id}` : next.title);
  }, []);
  const listCounts = useMemo(() => Object.fromEntries(tabs.filter((t) => t.key !== "all").map((t) => [t.key.toLowerCase(), t.count ?? 0])), [tabs]);
  const myToday = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const name = (me?.name ?? "").trim().toLowerCase();
    return tasks.filter((t) => taskStatusLevel(t) !== "Done" && t.due_date && t.due_date <= today
      && peopleOf(t.assigned_user).some((n) => n.toLowerCase() === name)).length;
  }, [tasks, me?.name]);
  const spaces = board?.spaces ?? [];
  const panelProps = me ? {
    spaces, folders: board?.folders ?? [], lists, counts: listCounts, total: tabs[0]?.count ?? 0, myOpen, myToday, place, canEdit: me.can_edit, onPlace,
    onNewSpace: (title: string) => {
      if (spaces.some((s) => s.title.toLowerCase() === title.toLowerCase())) { show("A space with that name already exists", "error"); return; }
      run(createSpace({ connectionKey, title }).unwrap(), `Space “${title}” added`);
    },
    onRenameSpace: (space: BoardSpace, title: string) => run(updateSpace({ connectionKey, id: space.id, title }).unwrap(), "Space renamed"),
    onDeleteSpace: (space: BoardSpace) => setConfirm({
      title: `Delete the “${space.title}” space?`, detail: "Only the space goes. Its lists and every task in them stay, under All tasks.", label: "Delete space",
      run: () => run(deleteSpace({ connectionKey, id: space.id }).unwrap(), `Space “${space.title}” deleted`),
    }),
    onNewList: (space: BoardSpace, title: string, folder?: BoardFolder) => {
      if (sameNameInSpace(title, space.id, lists)) { show(`${space.title} already has a list called “${title}”`, "error"); return; }
      const same = lists.find((l) => l.title.toLowerCase() === title.toLowerCase());
      // A board of that name with no space (e.g. its space was deleted) comes into this space with all its tasks.
      if (same && !spaces.some((s) => s.id === same.space_id)) {
        run(moveListToSpace({ connectionKey, listId: same.id, spaceId: space.id, folderId: folder?.id ?? null }).unwrap().then(() => { setSection("tasks"); setActiveList(same.title); }), `“${same.title}” and its tasks moved into ${space.title}`);
        return;
      }
      const id = newClientId("list-");
      const key = listKey(title, id, lists);
      // Open it, so its own columns show and not those of the board you were on.
      run(saveLists({ connectionKey, lists: [...lists, { id, title: key, position: lists.length, color: GROUP_COLORS[lists.length % GROUP_COLORS.length], space_id: space.id, folder_id: folder?.id ?? null }] }).unwrap().then(() => { setSection("tasks"); setActiveList(key); }), `List “${title}” added`);
    },
    onNewFolder: (space: BoardSpace, title: string) => run(createFolder({ connectionKey, spaceId: space.id, title }).unwrap(), `Folder “${title}” added`),
    onColorSpace: (space: BoardSpace, color: string) => run(updateSpace({ connectionKey, id: space.id, color }).unwrap(), "Colour changed"),
    onCopyLink: (space: BoardSpace) => copy(`${window.location.origin}/task-management?space=${encodeURIComponent(space.id)}`, "Space link"),
    onRenameFolder: (folder: BoardFolder, title: string) => run(renameFolder({ connectionKey, id: folder.id, title }).unwrap(), "Folder renamed"),
    onDeleteFolder: (folder: BoardFolder) => setConfirm({
      title: `Delete the “${folder.title}” folder?`, detail: "Only the folder goes. Its lists and every task in them stay in the space.", label: "Delete folder",
      run: () => run(deleteFolder({ connectionKey, id: folder.id }).unwrap(), `Folder “${folder.title}” deleted`),
    }),
    onRenameList: renameListTo,
    onDeleteList: askDeleteList,
    onLookList: (list: BoardList, icon: string | null, color: string | null) => { void setListLook({ connectionKey, id: list.id, icon, color }).unwrap().catch(notifyError); },
    // Dropped on another board: it takes that board's place, and its space and folder.
    onDropList: (list: BoardList, to: BoardList, after: boolean) => {
      const next = lists.filter((l) => l.id !== list.id);
      next.splice(next.findIndex((l) => l.id === to.id) + (after ? 1 : 0), 0, { ...list, space_id: to.space_id, folder_id: to.folder_id ?? null });
      void saveLists({ connectionKey, lists: next }).unwrap().catch(notifyError);
    },
    onMoveList: (list: BoardList, space: BoardSpace | null, folder?: BoardFolder | null) => run(moveListToSpace({ connectionKey, listId: list.id, spaceId: space?.id ?? null, folderId: folder?.id ?? null }).unwrap(),
      space ? `Moved “${listName(list.title)}” to ${space.title}${folder ? ` › ${folder.title}` : ""}` : `“${listName(list.title)}” taken out of its space`),
  } : null;

  // A remembered list that was since deleted or renamed falls back to All lists.
  useEffect(() => {
    if (!board) return;
    const known = activeList.startsWith("space:") ? (board.spaces ?? []).some((s) => `space:${s.id}` === activeList) : tabs.some((t) => t.key === activeList);
    if (!known) setActiveList("all");
  }, [board, tabs, activeList]);
  const people = useMemo(() => new Set(scopedTasks.flatMap((t) => peopleOf(t.assigned_user).map((n) => n.toLowerCase()))).size, [scopedTasks]);
  const teamCount = people + new Set([...(board?.bots ?? []).map((bot) => bot.id), ...scopedTasks.flatMap((task) => task.bot_id ? [task.bot_id] : [])]).size + 2;

  const loading = !board && (connectionsLoading || isLoading);
  const failed = !board && (isError || connectionsError);

  return (
    <TaskLookContext.Provider value={look}>
    <TaskStatusesContext.Provider value={statusesFor}>
      <PageLoadingBoundary scope="page" skeletonKey="task_management" name="Task Management" loading={loading} error={failed}>
        {failed ? <PageLoadError name="Task Management" onRetry={() => { void refetchConnections(); void refetch(); }} /> : board && me && viewProps && (
          <SignalsProvider scope="tasks" onError={(error) => show(error, "error")}>
          <SheetColumns active={section === "tasks" && view === "sheet"} user={auth?.user}>
            <div className={`tm-e tm-shell ${panelHidden ? "panel-off" : ""} ${drawer ? "drawer-on" : ""}`}>
              {panelProps && <SidePanel {...panelProps} collapsed={panelHidden && !drawer}
                onCollapse={() => { setDrawer(false); setPanelHidden(true); }}
                onExpand={() => setPanelHidden(false)} />}
              {drawer && <div className="tm-sp-scrim" onClick={() => setDrawer(false)} aria-hidden />}
              <div className="tm-page">
                <div className="tm-top">
                  <div className="tm-phead">
                    <div className="tm-phead-l">
                      <button type="button" className="tm-ibtn tm-sp-open" aria-label="Show spaces and lists" title="Show spaces and lists"
                        onClick={() => setDrawer(true)}>
                        <PanelLeft size={18} /></button>
                      <div>
                        {/* From lg up the workspace top bar is hidden here, so the title lives in this header; below lg that bar shows it. */}
                        <PanelTitle className={`tm-h1 ${inWorkspace ? "max-lg:hidden" : ""}`}>Task Management</PanelTitle>
                        {(place.kind === "list" || place.kind === "space") && <p className="tm-lead tm-lead-pills">
                          <span className="tm-lpill place"><FolderOpen size={12} aria-hidden />{place.kind === "list" ? listName(place.title) : (board?.spaces ?? []).find((s) => s.id === place.id)?.title}</span></p>}
                      </div>
                    </div>
                    <div className="tm-row">
                      {/* Search sits up here so the board gets the extra height. */}
                      {section === "tasks" && <span className="tm-hsearch"><SearchBox value={query} onChange={setQuery} placeholder="Search tasks, subtasks, tags…" /></span>}
                      <NotificationBell tasks={tasks} me={me} onOpen={(id) => open(id)} />
                      {me.can_create && <button type="button" className="tm-btn tm-cta" onClick={() => setDialog({ kind: "new-task" })}><Plus size={16} />New task</button>}
                    </div>
                  </div>
                  <div className="tm-sectabs" role="tablist" aria-label="Task Management sections">
                    {([["tasks", "Tasks", <Rows3 key="i" size={16} />, shown], ["team", "Team", <Users key="i" size={16} />, teamCount], ["activity", "Activity", <Activity key="i" size={16} />, undefined]] as const).map(([key, label, icon, count]) => (
                      <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? "on" : ""} onClick={() => setSection(key)}>
                        {icon}{label}{count !== undefined && <span className="tm-n">{count}</span>}
                      </button>
                    ))}
                  </div>
                  {section === "tasks" && (
                    <div className="tm-vbar pb-1">
                      <div className="tm-row">
                        <ViewSwitch label="View" value={view} onChange={changeView} options={[
                          { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
                          // Hidden for now, kept for later: { key: "table", label: "Grouping", icon: <Rows3 size={15} /> },
                          { key: "board", label: "Board", icon: <LayoutGrid size={15} /> },
                        ]} />
                        <ChoiceMenu label="Show work from" value={source} options={SOURCES.map(([key]) => key)}
                          onPick={setSource}
                          render={(key) => <span className="tm-srcopt"><Filter size={14} aria-hidden />{SOURCES.find(([k]) => k === key)?.[1]}<span className="tm-n">{sourceCount(key)}</span></span>} />
                        <ChoiceMenu label="Group by" value={groupBy} options={["list", "status"] as const} onPick={changeGroupBy}
                          render={(key) => <span className="tm-srcopt"><Layers size={14} aria-hidden />Group: {key === "list" ? "List" : "Status"}</span>} />
                        {source === "sop" && <Link to="/sop" className="tm-btn ghost sm"><BookOpenCheck size={14} aria-hidden />Open SOP page</Link>}
                        {person && <span className="tm-chip">{person.startsWith("bot:") ? tasks.find(task => task.bot_id === person.slice(4))?.bot_name ?? person.slice(4) : person}'s tasks<button type="button" aria-label="Show everyone's tasks" onClick={() => setPerson(null)}><X size={14} /></button></span>}
                        <BoardToolbar prefs={prefs} onChange={changePrefs} tags={allTags} people={filterPeople} statuses={statusView ? inScope.map((group) => group.title) : statusFilterOptions} customPriorities={priorityFilterOptions} showSubtasks={view === "board"} />
                        <span className="tm-muted text-xs">{shown} {shown === 1 ? "task" : "tasks"}</span>
                      </div>
                      {view === "sheet" && <div className="tm-row"><SheetColumnsButton /></div>}
                    </div>
                  )}
                </div>

                <div className="tm-scroll">
                  {noSourceTasks && (
                    <div className="tm-empty">No {source === "sop" ? "SOP" : source === "agenthub" ? "AgentHub" : "People"} tasks yet.{" "}
                      <button type="button" className="tm-link" onClick={() => setSource("all")}>Show all work</button></div>
                  )}
                  {section === "tasks" && !noSourceTasks && view === "table" && <GroupingView {...viewProps} />}
                  {section === "tasks" && !noSourceTasks && view === "sheet" && <SheetView {...viewProps} />}
                  {section === "tasks" && !noSourceTasks && view === "board" && <BoardView {...viewProps} />}
                  {section === "mine" && <MyTasksSection tasks={tasks} me={me} onOpen={(id) => open(id)} view={myView} onView={(v) => { setMyView(v); savePref(MY_VIEW_KEY, v); }} />}
                  {section === "team" && <TeamSection bots={board?.bots} tasks={scopedTasks} agents={agents} onPick={(name) => { setPerson(name); setSource("all"); setQuery(""); changePrefs({ ...prefs, priorities: [], statuses: [], tags: [], due: "", people: [], hasSubtasks: false, closed: true }); setSection("tasks"); }} onSource={(key) => { setSource(key); setSection("tasks"); }} onBot={setOpenBot} />}
                  {section === "activity" && <ActivitySection connectionKey={connectionKey} listId={openBoard?.id} spaceId={activeList.startsWith("space:") ? activeList.slice(6) : undefined} sourceOf={sourceOf} onOpenTask={(id) => open(id)} />}
                </div>

                <Suspense fallback={null}>
                  {openBot && <BotDetails key={openBot} botId={openBot} tasks={tasks} onClose={() => setOpenBot(null)}
                    onOpenTask={(id) => { setOpenBot(null); open(id); }} />}
                  {stack.map((layer) => (
                    // depth = how deep the open subtask is; breadcrumbs and "Back" move to that level in place.
                    <TaskPopup key={`${layer.taskId}:${layer.path.join("/")}`} taskId={layer.taskId} path={layer.path} depth={layer.path.length}
                      connectionKey={connectionKey} board={board} notify={show} onDuplicate={setDuplicating} onGuardDone={guardDone}
                      initialTab={layer.tab}
                      // Closing a subtask returns to the subtask list it was opened from.
                      onClose={() => setStack(layer.path.length ? [{ taskId: layer.taskId, path: layer.path.slice(0, -1), tab: "steps" }] : [])}
                      onOpenPath={(path, tab) => setStack([{ taskId: layer.taskId, path, tab }])}
                      siblingTaskIds={groups.flatMap((group) => group.tasks.map((t) => t.id))}
                      onOpenTask={(taskId, tab) => setStack([{ taskId, path: [], tab }])}
                      onNavigate={(to) => setStack([{ taskId: layer.taskId, path: layer.path.slice(0, Math.max(0, to)) }])}
                      onDeleted={() => { const task = tasks.find((t) => t.id === layer.taskId); if (task) removeTask(task); }} />
                  ))}
                </Suspense>

                {dialog?.kind === "new-task" && (
                  <NewTaskModal spaces={spaces} folders={board.folders ?? []} lists={lists} tasks={tasks} people={peopleNames} allTags={allTags} canStatus={me.can_status}
                    focusSpaceId={activeList.startsWith("space:") ? activeList.slice(6) : openBoard?.space_id ?? null}
                    initialList={openBoard?.title ?? lists.find((l) => activeList === `space:${l.space_id}` && !l.is_group)?.title ?? lists[0]?.title ?? "TODO"}
                    statusesOf={(title) => { const list = lists.find((l) => l.title === title); return list && !list.is_group ? statusesOfBoard(list) : []; }}
                    prioritiesOf={(title) => { const list = lists.find((l) => l.title === title); return (list && !list.is_group && board?.board_priorities?.[list.id]) || []; }}
                    onCancel={() => setDialog(null)} onCreate={createFromModal} />
                )}
                {dialog && dialog.kind !== "new-task" && (
                  <NameDialog
                    title={dialog.kind === "rename-list" ? "Rename list" : "Rename task"}
                    initial={dialog.kind === "rename-list" ? listName(dialog.list.title) : dialog.task.image_label}
                    onCancel={() => setDialog(null)}
                    onSave={async (name) => {
                      if (dialog.kind === "rename-task") return patch(dialog.task, { label: name });
                      try {
                        if (sameNameInSpace(name, dialog.list.space_id, lists, dialog.list.id)) { show("This space already has a list with that name", "error"); return false; }
                        const key = listKey(name, dialog.list.id, lists);
                        await renameList({ connectionKey, oldTitle: dialog.list.title, newTitle: key }).unwrap();
                        if (activeList === dialog.list.title) setActiveList(key);
                        return true;
                      } catch (error) { notifyError(error); return false; }
                    }} />
                )}

                {duplicating !== null && tasks.some((t) => t.id === duplicating) && (
                  <DuplicateTaskModal task={tasks.find((t) => t.id === duplicating)!} spaces={spaces} folders={board.folders ?? []} lists={lists} tasks={tasks}
                    onCancel={() => setDuplicating(null)}
                    onDuplicate={async (label, boardList, options) => {
                      try {
                        const { id } = await duplicateTask({ id: duplicating, label, board_list: boardList, options }).unwrap();
                        show(`Task “${label}” duplicated to ${listName(boardList)}`, "ok", { label: "Open", run: () => open(id) });
                        return true;
                      } catch (error) {
                        notifyError(error);
                        return false;
                      }
                    }} />
                )}
                {editingStatuses && openBoard && (
                  <StatusEditor title={`Edit ${listName(openBoard.title)} statuses`} isCustom={Boolean(customStatuses)} onClose={() => setEditingStatuses(false)}
                    initial={editableStatuses()}
                    onApply={(statuses) => setBoardStatuses({ connectionKey, listId: openBoard.id, statuses }).unwrap().then(() => { show("Statuses updated"); return true; }, (error) => { notifyError(error); return false; })} />
                )}

                {lookEdit?.kind === "status" && (
                  <StatusEditor title={`Edit ${listName(lookEdit.list.title)} statuses`} isCustom={Boolean(board?.board_statuses?.[lookEdit.list.id])}
                    onClose={() => setLookEdit(null)} initial={editableStatusesFor(lookEdit.list)}
                    onApply={(statuses) => setBoardStatuses({ connectionKey, listId: lookEdit.list.id, statuses }).unwrap().then(() => { show(`${listName(lookEdit.list.title)} statuses updated`); return true; }, (error) => { notifyError(error); return false; })} />
                )}
                {lookEdit?.kind === "priority" && (
                  <PriorityEditor title={`Edit ${listName(lookEdit.list.title)} priorities`} isCustom={Boolean(board?.board_priorities?.[lookEdit.list.id]?.length)}
                    onClose={() => setLookEdit(null)} initial={board?.board_priorities?.[lookEdit.list.id]?.length ? board.board_priorities[lookEdit.list.id] : defaultPriorities()}
                    onApply={(priorities) => setBoardPriorities({ connectionKey, listId: lookEdit.list.id, priorities }).unwrap().then(() => { show(`${listName(lookEdit.list.title)} priorities updated`); return true; }, (error) => { notifyError(error); return false; })} />
                )}

                {confirm && (
                  <ConfirmDialog open title={confirm.title} detail={confirm.detail} confirmLabel={confirm.label} cancelLabel="Cancel" confirmVariant="solid" size="md"
                    onCancel={() => setConfirm(null)} onConfirm={() => { const action = confirm.run; setConfirm(null); action(); }} />
                )}
                {unresolved[0] && (
                  <UnresolvedDialog key={unresolved[0].task.id} task={unresolved[0].task} items={unresolved[0].items}
                    onCancel={() => setUnresolved((queue) => queue.slice(1))} onContinue={() => finishUnresolved(false)} onResolve={() => finishUnresolved(true)} />
                )}
                <NoticeToast notice={notice} onDismiss={dismiss} />
              </div>
            </div>
          </SheetColumns>
          </SignalsProvider>
        )}
      </PageLoadingBoundary>
    </TaskStatusesContext.Provider>
    </TaskLookContext.Provider>
  );
}

const NOTE_MAX = 2000;

/** Small dialog for a name: new task (with its list, priority and description), new list, rename. */
function NameDialog({ title, initial, onSave, onCancel }: {
  title: string; initial: string; onSave: (name: string) => Promise<boolean>; onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEscapeLayer(onCancel);
  const submit = async () => {
    const value = name.trim();
    if (!value || busy) return;
    if (value === initial.trim()) { onCancel(); return; }
    setBusy(true);
    const ok = await onSave(value);
    setBusy(false);
    if (ok) onCancel();
  };
  // Portalled like the task pop-up, so it never opens behind it.
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 120 }}>
      <div className="tm-mback" onClick={onCancel} aria-hidden />
      <form role="dialog" aria-modal="true" aria-label={title} className="tm-mpanel w-[min(460px,100%)] p-5"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2 className="tm-head-font mb-4 text-xs">{title}</h2>
        <label className="flex flex-col gap-1.5 text-xs text-dark-text2">Name
          <input autoFocus autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} maxLength={300}
            className="h-9 rounded-md border border-dark-border bg-dark-bg2 px-3 text-xs text-dark-text outline-none focus:border-dark-accent focus:shadow-[0_0_0_3px_rgb(var(--accent)/0.12)]" />
        </label>
        {name.length >= 300 && <p role="alert" className="tm-fielderr">You've reached the 300-character limit for a name.</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="tm-btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="tm-btn" disabled={!name.trim() || busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </div>
  , document.body);
}

