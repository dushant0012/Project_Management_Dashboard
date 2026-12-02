import { useTeamSearch } from "../teamAutomationFilters";
/*
 * The Task Template: Task Management's workspace rebuilt from the small components in this
 * folder (./page, ./views), on the demo board (./demo). Nothing here touches the real page.
 */
import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Copy, ArrowRightLeft, CheckCircle2, ClipboardCopy, ExternalLink, Link2, Paintbrush, Pencil, Plus, Trash2 } from "lucide-react";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import { PageLoadError } from "../ui/PageLoader";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { StatusEditor } from "../task_management/StatusEditor";
import { errorMessage, useApplyOpsMutation, useDuplicateTaskMutation, useDeleteListMutation, useDeleteTaskMutation, useGetBoardQuery, useSetStatusLabelMutation, useSetTaskPositionMutation, usePatchTaskMutation, usePrefetch, useRenameListMutation, useSaveListsMutation, useGetBoardConnectionQuery, useSetBoardStatusesMutation, useSetTaskBoardStatusMutation, useSetBoardPrioritiesMutation, useSetTaskBoardPriorityMutation, useGetTaskQuery } from "../../store/taskManagementApi";
import { PriorityEditor, defaultPriorities } from "../task_management/PriorityEditor";
import { useEscapeLayer } from "../task_management/escape";
import { type MenuItem } from "../task_management/RowMenu";
import { NewTaskModal } from "../task_management/NewTaskModal";
import { UnresolvedDialog, openSteps, type OpenStep } from "../task_management/UnresolvedDialog";
import { DuplicateTaskModal } from "../task_management/DuplicateTaskModal";
import { SidePanel, type PanelPlace } from "../task_management/SidePanel";
import { BoardToolbar, DEFAULT_PREFS, type BoardPrefs } from "../task_management/BoardToolbar";
import { NotificationBell } from "../task_management/NotificationBell";
import { PageHeader } from "./page/PageHeader";
import { SectionTabs, SECTIONS, type Section } from "./page/SectionTabs";
import { ViewBar, type GroupBy, type SourceKey, type View } from "./page/ViewBar";
import { NameDialog } from "./page/NameDialog";
import { MyTasksSection } from "../task_management/MyTasks";
import { ActivitySection, TeamSection, agentNames } from "../task_management/Sections";
import { BoardView, GroupingView, SheetColumns, SheetView, type TaskViewProps } from "./views";
import { SignalsProvider } from "./views/signals";
import { CustomizeModal } from "./design/CustomizeModal";
import { useApplyDesign, useTaskDesign, type TaskDesign } from "./design/design";
import { NoticeToast, SearchBox, TaskLookContext, TaskStatusesContext, taskStatusLevel, useNotice, type TaskLook } from "../task_management/ui";
import { GROUP_COLORS, assigneeChoices, boardPriorityId, type BoardPriority, customStatusId, groupName, groupTasks, listKey, listLabel, listName, newBoardStatus, newClientId, peopleOf, sameNameInSpace, withStatus, type BoardList, type BoardStatus, type BoardTask, type Group, type StepSummary, groupTitleFor } from "../task_management/model";
import { COMPLETION_PENDING_STATUS, statusPendingApproval } from "../designer/pipelineShared";
import { COLLAPSED_KEY, GROUP_BY_KEY, LIST_KEY, MY_VIEW_KEY, PREFS_KEY, SECTION_KEY, STATUS_ORDER_KEY, readPref, savePref } from "./page/storage";
import { MERGED_STATUS, REVIEW, STATUS_COLUMNS, realStatus, byOrder, isSectionList, sectionStatusChange, statusGroups } from "./page/statusColumns";
import { useDeepLinks, type Layer } from "./hooks/useDeepLinks";
import { useBoardStatuses } from "./hooks/useBoardStatuses";
import { useVisibleGroups } from "./hooks/useVisibleGroups";
import { usePanelActions } from "./hooks/usePanelActions";
import { useTaskCreation } from "./hooks/useTaskCreation";
import "../task_management/template.css";

const BotDetails = lazy(() => import("../task_management/BotDetails"));
const TaskPopup = lazy(() => import("../task_management/popup/TaskPopup"));
const preloadPopup = () => import("../task_management/popup/TaskPopup");


const pageName = "Task Template";
/** A few real tasks for the Customize preview: the first two groups that have any, three tasks each. */
const previewGroups = (groups: Group[]) => {
  const filled = groups.filter((group) => group.tasks.length);
  return (filled.length ? filled : groups).slice(0, 2).map((group) => ({ ...group, tasks: group.tasks.slice(0, 3) }));
};

/** Customize's Page preview: this page in miniature, drawn by the real header, tabs, toolbar and
 *  board (and a copy of the spaces panel) so every page look shows exactly as it will. */
function PagePreview({ name, props, counts, places }: { name: string; props: TaskViewProps; counts: { tasks: number; team: number }; places: string[] }) {
  const noop = () => undefined;
  return (
    <div className="td-page-preview">
      <div className="tm-e tm-shell">
        <aside className="tm-sp">
          <div className="tm-sp-head"><b>Tasks</b></div>
          <div className="tm-sp-group">
            <div className="tm-sp-title">Spaces</div>
            {["All tasks", ...places].slice(0, 6).map((label, index) => (
              <div key={label} className={`tm-sp-row${index === 0 ? " on" : ""}`}><span className="tm-sp-main"><span className="tm-sp-label">{label}</span></span></div>
            ))}
          </div>
        </aside>
        <div className="tm-page">
          <div className="tm-top">
            <PageHeader title={name} onShowPanel={noop}>
              <span className="tm-hsearch"><SearchBox value="" onChange={noop} placeholder="Search tasks, subtasks, tags…" /></span>
              <button type="button" className="tm-btn tm-cta"><Plus size={16} />New task</button>
            </PageHeader>
            <SectionTabs label="Preview sections" value="tasks" onChange={noop} counts={counts} />
            <div className="tm-vbar">
              <div className="tm-seg"><button type="button" className="on">Board</button><button type="button">Sheet</button></div>
              <span className="tm-tpills"><button type="button" className="tm-tpill">Subtasks</button><button type="button" className="tm-tpill">Sort</button><button type="button" className="tm-tpill">Filter</button></span>
            </div>
          </div>
          <div className="tm-scroll"><BoardView {...props} groups={previewGroups(props.groups)} /></div>
        </div>
      </div>
    </div>
  );
}

export default function TaskTemplateBoard({ auth }: { auth?: { user?: unknown } }) {
  // Copied links open this page.
  const pageUrl = `${window.location.origin}/task-template`;
  const { data: connection, isLoading: connectionsLoading, isError: connectionsError, refetch: refetchConnections } = useGetBoardConnectionQuery();
  const connectionKey = connection?.connection_key ?? "";
  const ready = Boolean(connectionKey);
  const { data: board, isLoading, isError, refetch } = useGetBoardQuery(connectionKey, {
    skip: !ready, pollingInterval: 20_000, skipPollingIfUnfocused: true, refetchOnFocus: true,
  });

  const [patchTask] = usePatchTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [duplicateTask] = useDuplicateTaskMutation();
  const [duplicating, setDuplicating] = useState<number | null>(null);
  const [setStatusLabel] = useSetStatusLabelMutation();
  const [setBoardStatuses] = useSetBoardStatusesMutation();
  const [setTaskBoardStatus] = useSetTaskBoardStatusMutation();
  const [editingStatuses, setEditingStatuses] = useState(false);
  const [setBoardPriorities] = useSetBoardPrioritiesMutation();
  const [setTaskBoardPriority] = useSetTaskBoardPriorityMutation();
  // "Edit statuses / priorities" from any dropdown: only that task's own board changes.
  const [lookEdit, setLookEdit] = useState<{ kind: "status" | "priority"; list: BoardList } | null>(null);
  const [setTaskPosition] = useSetTaskPositionMutation();
  // The spaces panel opens on every visit; hiding it lasts for that visit only (as on Task Management).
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
  // Customize: the page draws with the published design, or with the draft while Customize is open.
  const taskDesign = useTaskDesign();
  const [draft, setDraft] = useState<TaskDesign | null>(null);
  // Customize's pop-up preview draws one of this template's own tasks, the one with the most to show, while it is open;
  // lights, a note or tags it lacks come from the template's other tasks, so every part shows something real.
  const sampleId = useMemo(() => {
    const score = (task: BoardTask) => Math.min(task.steps_total, 4) * 2 + Math.min(task.work_counts?.checklist_total ?? 0, 3) * 2 + Math.min(task.tags.length, 3)
      + (task.traffic_lights?.length ? 4 : 0) + (task.note ? 3 : 0) + (task.assigned_user ? 1 : 0) + (task.due_date ? 1 : 0);
    return [...(board?.tasks ?? [])].sort((a, b) => score(b) - score(a))[0]?.id ?? 0;
  }, [board]);
  const { currentData: sampleDetail } = useGetTaskQuery(sampleId, { skip: !draft || !sampleId });
  const sample = useMemo(() => {
    if (!sampleDetail) return undefined;
    const own = sampleDetail.task, others = board?.tasks ?? [];
    const noted = own.note ? own : others.find((task) => task.note) ?? own;
    return { ...sampleDetail, task: { ...own,
      traffic_lights: own.traffic_lights?.length ? own.traffic_lights : others.find((task) => task.traffic_lights?.length)?.traffic_lights ?? [],
      note: noted.note, note_title: noted.note_title ?? null,
      tags: own.tags.length ? own.tags : others.find((task) => task.tags.length)?.tags ?? [] } };
  }, [sampleDetail, board]);
  // "Hold to compare" in Customize: the page shows Task Management's design while it is held.
  const [comparing, setComparing] = useState(false);
  useApplyDesign(draft && !comparing ? draft : taskDesign.design);

  // Grouping view hidden (Loom review): a saved "table" falls back to Sheet.
  // Opens on the Board every time; Sheet lasts for the visit.
  const [view, setView] = useState<View>("board");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(readPref<string[]>(COLLAPSED_KEY, [], (v): v is string[] => Array.isArray(v))));
  const [section, setSection] = useState<Section>(() => readPref<Section>(SECTION_KEY, "tasks", (v): v is Section => typeof v === "string" && SECTIONS.includes(v)));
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

  useDeepLinks(stack, setStack, (spaceId) => { setSection("tasks"); setActiveList(`space:${spaceId}`); });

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
  const { labelScope, openBoard, customStatuses, groupBy, listStatuses, statusView, statusesOfBoard, statusesFor, statusFilterOptions, statusLabels, ownPriorityName, priorityFilterOptions }
    = useBoardStatuses({ board, lists, activeList, chosenGroupBy, statusOrder });

  const { inScope, scopedTasks, visible, groups, shown, noSourceTasks, sourceCount } = useVisibleGroups({
    tasks, lists, activeList, groupBy, statusOrder, statusLabels, customStatuses, openBoard, statusesOfBoard, statusesFor, ownPriorityName,
    source, person, query: deferredQuery, prefs, section,
  });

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

  const { onCreate, createFromModal, onCreateInStatus } = useTaskCreation({
    board, me, lists, connectionKey, activeList, customStatuses, listStatuses, statusesOfBoard, show, notifyError, setActiveList,
    // A new task is a People task with no one assigned: drop any filter that would hide it.
    showNewTask: () => { setSource((cur) => (cur === "sop" || cur === "agenthub" ? "all" : cur)); setPerson(null); setQuery(""); },
    openTask: (id) => setStack([{ taskId: id, path: [] }]),
  });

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
      { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(`${pageUrl}?task=${task.id}`, "Link") },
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
  const panelProps = usePanelActions({
    me, board, lists, connectionKey, pageUrl, counts: listCounts, total: tabs[0]?.count ?? 0, myOpen, myToday, place, onPlace,
    show, run, notifyError, copy, confirm: setConfirm, openList: (title) => { setSection("tasks"); setActiveList(title); }, renameListTo, askDeleteList,
  });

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
      <PageLoadingBoundary scope="page" skeletonKey="task_management" name={pageName} loading={loading} error={failed}>
        {failed ? <PageLoadError name={pageName} onRetry={() => { void refetchConnections(); void refetch(); }} /> : board && me && viewProps && (
          <SignalsProvider scope="task_template" onError={(error) => show(error, "error")}>
          <SheetColumns active={section === "tasks" && view === "sheet"} user={auth?.user}>
            <div className={`tm-e tm-shell ${panelHidden ? "panel-off" : ""} ${drawer ? "drawer-on" : ""}`}>
              {panelProps && <SidePanel {...panelProps} collapsed={panelHidden && !drawer}
                onCollapse={() => { setDrawer(false); setPanelHidden(true); }}
                onExpand={() => setPanelHidden(false)} />}
              {drawer && <div className="tm-sp-scrim" onClick={() => setDrawer(false)} aria-hidden />}
              <div className="tm-page">
                <div className="tm-top">
                  <PageHeader title={pageName} onShowPanel={() => setDrawer(true)}
                    titleEnd={me.can_edit && <button type="button" className="tm-btn ghost td-pill" aria-haspopup="dialog" title="Customize how Task Management looks for everyone" onClick={() => setDraft(taskDesign.design)}><Paintbrush size={13} aria-hidden />Customize</button>}
                    placeName={place.kind === "list" ? listName(place.title) : place.kind === "space" ? spaces.find((s) => s.id === place.id)?.title : undefined}>
                    {/* Search sits up here so the board gets the extra height. */}
                    {section === "tasks" && <span className="tm-hsearch"><SearchBox value={query} onChange={setQuery} placeholder="Search tasks, subtasks, tags…" /></span>}
                    <NotificationBell tasks={tasks} me={me} onOpen={(id) => open(id)} />
                    {me.can_create && <button type="button" className="tm-btn tm-cta" onClick={() => setDialog({ kind: "new-task" })}><Plus size={16} />New task</button>}
                  </PageHeader>
                  <SectionTabs label={`${pageName} sections`} value={section} onChange={setSection} counts={{ tasks: shown, team: teamCount }} />
                  {section === "tasks" && (
                    <ViewBar view={view} onView={changeView} source={source} onSource={setSource} sourceCount={sourceCount} groupBy={groupBy} onGroupBy={changeGroupBy} shown={shown}
                      person={person?.startsWith("bot:") ? tasks.find((task) => task.bot_id === person.slice(4))?.bot_name ?? person.slice(4) : person} onClearPerson={() => setPerson(null)}>
                      <BoardToolbar prefs={prefs} onChange={changePrefs} tags={allTags} people={filterPeople} statuses={statusView ? inScope.map((group) => group.title) : statusFilterOptions} customPriorities={priorityFilterOptions} showSubtasks={view === "board"} />
                    </ViewBar>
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
                      onDeleted={() => { const task = tasks.find((t) => t.id === layer.taskId); if (task) setConfirm({ title: "Delete this task?", detail: `“${task.image_label}”`, label: "Delete", run: () => removeTask(task) }); }} />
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
                {draft && viewProps && (
                  <CustomizeModal draft={draft} published={taskDesign.design} canPublish={taskDesign.canPublish} ready={taskDesign.loaded}
                    updatedBy={taskDesign.updatedBy} updatedAt={taskDesign.updatedAt} onCompare={setComparing}
                    onDraft={setDraft}
                    onClose={() => { setComparing(false); setDraft(null); }}
                    sample={sample}
                    taskPage={<PagePreview name={pageName} props={viewProps} counts={{ tasks: shown, team: teamCount }} places={spaces.map((space) => space.title)} />}
                    preview={(mode) => mode === "sheet" ? <SheetView {...viewProps} groups={previewGroups(viewProps.groups)} /> : <BoardView {...viewProps} groups={previewGroups(viewProps.groups)} />}
                    onPublish={async (next) => {
                      const before = taskDesign.design;
                      await taskDesign.publish(next);
                      setDraft(null);
                      show("Published. Task Management now uses this design.", "ok", {
                        label: "Undo", run: () => void taskDesign.publish(before).then(() => show("Task Management's design is back as it was."), notifyError),
                      });
                    }} />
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
