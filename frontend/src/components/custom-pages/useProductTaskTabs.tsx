import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, CheckSquare, FolderOpen, ListTodo } from "lucide-react";
import {
  errorMessage, useCreateTaskMutation, useGetBoardConnectionQuery, useGetBoardQuery, useGetTaskQuery,
} from "../../store/taskManagementApi";
import { countSteps, findStep, type BoardResponse, type TaskDetail } from "../task_management/model";
import TaskPopup from "../task_management/popup/TaskPopup";
import SampleTaskPreview from "./SampleTaskPreview";
import { recordTaskIdentity, tasksForProduct, type RecordTaskContext } from "./productTaskTabsModel";

const SECTIONS = [
  { id: "steps", label: "Subtasks", Icon: ListTodo },
  { id: "checklist", label: "Checklist", Icon: CheckSquare },
  { id: "files", label: "Files & Sheets", Icon: FolderOpen },
  { id: "activity", label: "Activity", Icon: Activity },
] as const;
type Section = typeof SECTIONS[number]["id"];

/** Master record popups and Task Management edit the same task through the same API cache. */
export function useProductTaskTabs(row: Record<string, unknown>, context: RecordTaskContext, options: { allowSamples?: boolean; taskId?: number } = {}) {
  const allowSamples = options.allowSamples === true;
  const identity = recordTaskIdentity(row, context);
  const style = identity?.style ?? "";
  const { data: connection, isError: connectionError, refetch: retryConnection } = useGetBoardConnectionQuery(undefined, { skip: !style });
  const connectionKey = connection?.connection_key ?? "";
  const { currentData: board, isError: boardError, refetch: retryBoard } = useGetBoardQuery(connectionKey, {
    skip: !style || !connectionKey, pollingInterval: 20_000, skipPollingIfUnfocused: true,
  });
  const tasks = useMemo(() => tasksForProduct(board?.tasks ?? [], style), [board?.tasks, style]);
  const [selection, setSelection] = useState<{ style: string; id: number } | null>(null);
  // A task opened on its own (from a Tasks list) always shows that task.
  const taskId = options.taskId ?? (selection?.style === style && tasks.some(task => task.id === selection.id) ? selection.id : tasks[0]?.id);
  const { currentData: detail } = useGetTaskQuery(taskId ?? 0, { skip: !taskId, pollingInterval: 20_000, skipPollingIfUnfocused: true });
  const [createTask] = useCreateTaskMutation();
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef<{ style: string; promise: Promise<number | undefined> } | null>(null);
  const [createNotice, setCreateNotice] = useState<{ style: string; message: string; warning?: boolean } | null>(null);
  const createMessage = createNotice?.style === style ? <p role="alert" className={`text-xs ${createNotice.warning ? "text-amber-600" : "text-red-500"}`}>{createNotice.message}</p> : null;
  const scopeKey = `${style}:${taskId ?? "none"}`;
  const [scope, setScope] = useState<{ key: string; path: string[] } | null>(null);
  const path = scope?.key === scopeKey ? scope.path : [];
  const changePath = (next: string[]) => setScope({ key: scopeKey, path: next });
  const create = (): Promise<number | undefined> => {
    if (taskId) return Promise.resolve(taskId);
    if (creatingRef.current?.style === style) return creatingRef.current.promise;
    if (!board?.me.can_create || !connectionKey || !identity) return Promise.resolve(undefined);
    setCreating(true);
    setCreateNotice(null);
    const promise = (async () => {
      try {
        const boardList = board.lists.find(list => /^to\s?do$/i.test(list.title))?.title ?? board.lists[0]?.title ?? "TODO";
        const result = await createTask({ connectionKey, label: identity.label, style, board_list: boardList }).unwrap();
        setSelection({ style, id: result.id });
        if (result.sheet_synced === false) setCreateNotice({ style, warning: true,
          message: "Task saved, but Google Sheet delivery is unconfirmed. Review its sheet synchronization before retrying an append." });
        return result.id;
      } catch (error) {
        setCreateNotice({ style, message: errorMessage(error) });
        await retryBoard();
        return undefined;
      } finally { creatingRef.current = null; setCreating(false); }
    })();
    creatingRef.current = { style, promise };
    return promise;
  };
  if (!style) return [];
  const emptyDetail: TaskDetail | undefined = board && identity ? {
    task: { id: 0, image_label: identity.label, style, board_list: board.lists[0]?.title ?? "TODO", manual_status: "Not Started",
      priority: null, assigned_user: null, start_date: null, end_date: null, due_date: null, content_type: null, note: null,
      progress: 0, steps: [], steps_total: 0, steps_done: 0, stage_rejected: false, tags: [], created_at: null, updated_at: null },
    steps: [], checklist: [], files: { source: [], images: [], videos: [] }, approvals: {}, activity: [],
    me: { ...board.me, can_edit: board.me.can_edit && board.me.can_create },
  } : undefined;
  const scopedStep = detail && path.length ? findStep(detail.steps, path) : null;
  const scopedSteps = path.length ? scopedStep?.subtasks ?? [] : detail?.steps;
  const scopedChecklist = path.length ? scopedStep?.checklist ?? [] : detail?.checklist;
  const steps = scopedSteps ? countSteps(scopedSteps) : null;
  const counts: Record<Section, string | number | undefined> = {
    steps: steps ? `${steps.done}/${steps.total}` : taskId ? undefined : "0/0",
    checklist: scopedChecklist ? `${scopedChecklist.filter(item => item.done).length}/${scopedChecklist.length}` : taskId ? undefined : "0/0",
    files: path.length ? scopedStep?.files?.length ?? 0 : detail ? detail.files.source.length + detail.files.images.length + detail.files.videos.length : taskId ? undefined : 0,
    activity: undefined,
  };
  return SECTIONS.map(({ id, label, Icon }) => ({
    id: `product-task-${id}`, label, icon: <Icon size={14} />,
    badge: counts[id] !== undefined ? <span className="rounded-full bg-black/5 px-1.5 py-0.5 text-[10px] dark:bg-white/10">{counts[id]}</span> : undefined,
    content: (openTab: (id: string) => void): ReactNode => {
      if (connectionError || boardError) return <div className="space-y-3 p-4 text-xs">
        <p role="alert">Task data could not be loaded. Check your Task Management access or try again.</p>
        <button type="button" className="btn-secondary" onClick={() => { if (connectionError) void retryConnection(); else void retryBoard(); }}>Try again</button>
      </div>;
      if (!board) return <div className="p-8 text-xs text-dark-text3" role="status">Loading tasks…</div>;
      return <ProductTaskSection key={`${style}:${id}`} section={id} taskId={taskId ?? 0} board={board} connectionKey={connectionKey}
        path={path} onPath={changePath} emptyDetail={emptyDetail} onEnsureTask={create} creating={creating}
        allowSamples={allowSamples} recordName={identity?.name}
        onActivity={() => openTab("product-task-activity")}
        selector={<>{createMessage}{options.taskId ? <a className="text-xs text-indigo-600 hover:underline dark:text-indigo-300" href={`/task-management?task=${taskId}`} target="_blank" rel="noreferrer">Open in Task Management</a> : taskId ? <label className="flex flex-wrap items-center gap-2 text-xs font-semibold text-dark-text2">Task
          <select aria-label="Record task" className="input-field max-w-full min-w-0 text-xs sm:min-w-64" value={taskId} onChange={event => setSelection({ style, id: Number(event.target.value) })}>
            {tasks.map(task => <option key={task.id} value={task.id}>#{task.id} · {task.image_label}</option>)}
          </select>
          <a className="text-indigo-600 hover:underline dark:text-indigo-300" href={`/task-management?task=${taskId}`} target="_blank" rel="noreferrer">Open in Task Management</a>
        </label> : <p className="text-xs text-dark-text3">{creating ? "Saving…" : `No saved items for ${identity?.name} yet.`}</p>}</>} />;
    },
  }));
}

function ProductTaskSection({ section, taskId, board, connectionKey, selector, onActivity, path, onPath, emptyDetail, onEnsureTask, creating, allowSamples, recordName }: {
  section: Section; taskId: number; board: BoardResponse; connectionKey: string; selector: ReactNode; onActivity: () => void;
  allowSamples: boolean; recordName?: string;
  path: string[]; onPath: (path: string[]) => void; emptyDetail?: TaskDetail; onEnsureTask: () => Promise<number | undefined>; creating: boolean;
}) {
  const [showSample, setShowSample] = useState(false);
  const preview = allowSamples && section !== "files" && !path.length && showSample;
  const [notice, setNotice] = useState<{ text: string; tone?: string } | null>(null);
  const notify = useCallback((text: string, tone?: "ok" | "error") => setNotice({ text, tone }), []);
  return <div className="space-y-3">
    {selector}
    {allowSamples && !path.length && section !== "files" && <button type="button" className="text-xs font-semibold text-indigo-600 hover:underline" onClick={() => setShowSample(!preview)}>{preview ? "Use real task" : "Show sample preview"}</button>}
    {path.length > 0 && <div className="flex gap-3"><button type="button" className="btn-secondary" onClick={() => onPath(path.slice(0, -1))}>Back to {path.length === 1 ? "task" : "parent subtask"}</button>{path.length > 1 && <button type="button" className="btn-secondary" onClick={() => onPath([])}>Back to task</button>}</div>}
    {notice && <div role={notice.tone === "error" ? "alert" : "status"} className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${notice.tone === "error" ? "border-red-300 text-red-600" : "border-dark-border text-dark-text2"}`}>
      <span>{notice.text}</span><div className="flex gap-3">{notice.text === "Comment posted" && section !== "activity" && <button type="button" className="underline" onClick={onActivity}>View activity</button>}
        <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}>×</button></div>
    </div>}
    {preview ? <SampleTaskPreview section={section} recordName={recordName} /> : <fieldset disabled={creating} className="min-w-0">
      <TaskPopup key={path.join("/")} embeddedTab={section} taskId={taskId} emptyDetail={taskId ? undefined : emptyDetail} onEnsureTask={onEnsureTask} path={path} depth={path.length} board={board} connectionKey={connectionKey}
        onOpenPath={onPath} onNavigate={depth => onPath(path.slice(0, Math.max(0, depth)))} onClose={() => onPath([])} onDeleted={() => undefined} notify={notify} />
    </fieldset>}
  </div>;
}
