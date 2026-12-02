import { useCallback, useRef, useState } from "react";
import { errorMessage, useCreateTaskMutation, useGetBoardConnectionQuery, useGetBoardQuery, useGetTaskQuery } from "../../store/taskManagementApi";
import { countSteps, findStep } from "./model";
import TaskPopup from "./popup/TaskPopup";

const sections = [
  { id: "steps", label: "Subtasks" },
  { id: "files", label: "Files & Sheets" },
  { id: "tags", label: "Tags" },
  { id: "activity", label: "Activity" },
] as const;

/** Report coordinates scope the shared task; edits use Task Management's authenticated APIs. */
export function useBotReportTaskTabs({ reportId, gid, sourceRow, title }: {
  reportId: string; gid: number; sourceRow: number; title: string;
}) {
  const identity = `Bot report: ${reportId}:${gid}:${sourceRow}`;
  const { data: connection, isError: connectionError, refetch: retryConnection } = useGetBoardConnectionQuery();
  const connectionKey = connection?.connection_key ?? "";
  const { currentData: board, isError: boardError, refetch: retryBoard } = useGetBoardQuery(connectionKey, {
    skip: !connectionKey, pollingInterval: 20_000, skipPollingIfUnfocused: true,
  });
  const linked = board?.tasks.filter(task => task.id > 0 && task.style === identity).sort((a, b) => a.id - b.id) ?? [];
  const [selectedId, setSelectedId] = useState<number>();
  const taskId = selectedId ?? linked[0]?.id;
  const { currentData: detail } = useGetTaskQuery(taskId ?? 0, { skip: !taskId, pollingInterval: 20_000, skipPollingIfUnfocused: true });
  const [createTask, { isLoading: creating }] = useCreateTaskMutation();
  const creatingRef = useRef(false);
  const [path, setPath] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ text: string; tone?: string }>();
  const notify = useCallback((text: string, tone?: "ok" | "error") => setNotice({ text, tone }), []);
  const create = async () => {
    if (creatingRef.current || !board?.me.can_create || !connectionKey || taskId) return;
    creatingRef.current = true;
    setNotice(undefined);
    try {
      const result = await createTask({ connectionKey, label: `Bot report: ${title}`.slice(0, 300), style: identity,
        board_list: board.lists.find(list => /^to\s?do$/i.test(list.title))?.title ?? board.lists[0]?.title ?? "TODO",
        note: `Report source: https://docs.google.com/spreadsheets/d/${reportId}/edit#gid=${gid}&range=A${sourceRow}`,
      }).unwrap();
      setSelectedId(result.id);
    } catch (error) { notify(errorMessage(error), "error"); }
    finally { creatingRef.current = false; }
  };
  const step = detail && path.length ? findStep(detail.steps, path) : null;
  const steps = countSteps(path.length ? step?.subtasks ?? [] : detail?.steps ?? []);
  const counts = {
    steps: `${steps.done}/${steps.total}`,
    files: path.length ? step?.files?.length ?? 0 : detail ? detail.files.source.length + detail.files.images.length + detail.files.videos.length : 0,
    tags: undefined,
    activity: undefined,
  };
  return sections.map(({ id, label }) => ({
    id: `bot-task-${id}`, label,
    badge: counts[id],
    content: (openTab: (tab: string) => void) => <div className="space-y-4">
      {notice && <div role={notice.tone === "error" ? "alert" : "status"} className={`flex items-center justify-between rounded-lg border p-3 text-xs ${notice.tone === "error" ? "border-red-300 text-red-600" : "border-slate-200 text-slate-600"}`}>
        <span>{notice.text}</span><div className="flex gap-3">{notice.text === "Comment posted" && id !== "activity" && <button onClick={() => openTab("bot-task-activity")}>View activity</button>}<button aria-label="Dismiss notification" onClick={() => setNotice(undefined)}>×</button></div>
      </div>}
      {connectionError || boardError ? <div role="alert" className="space-y-3 text-xs"><p>Could not load linked task data. Check your access or try again.</p><button className="bm-button" onClick={() => { if (connectionError) void retryConnection(); else void retryBoard(); }}>Try again</button></div>
        : !board ? <p role="status" className="text-xs">Loading task data…</p>
        : !taskId ? <div className="space-y-3 text-xs"><p>No task is linked to this report record yet.</p><p>Create a linked task to save subtasks, files, sheet links, tags and activity here and in Task Management.</p>
          {board.me.can_create ? <button className="bm-button primary" disabled={creating} onClick={() => void create()}>{creating ? "Creating…" : "Create linked task"}</button> : <p>You need task creation access to add a linked task.</p>}
        </div> : <>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <a className="text-indigo-600 hover:underline" href={`https://docs.google.com/spreadsheets/d/${reportId}/edit#gid=${gid}&range=A${sourceRow}`} target="_blank" rel="noreferrer">Open bot report sheet</a>
            {linked.length > 1 && <select aria-label="Linked report task" value={taskId} onChange={event => { setSelectedId(Number(event.target.value)); setPath([]); }}>{linked.map(task => <option key={task.id} value={task.id}>#{task.id} · {task.image_label}</option>)}</select>}
            {path.length > 0 && <button className="bm-button" onClick={() => setPath(path.slice(0, -1))}>Back to {path.length === 1 ? "task" : "parent subtask"}</button>}
          </div>
          {id === "tags" && <p className="text-xs text-slate-500">Edit tags in the Bot Management tab of the tags workbook. This panel refreshes when you return from the sheet.</p>}
          <TaskPopup key={`${taskId}:${path.join("/")}`} embeddedTab={id} taskId={taskId} path={path} depth={path.length} board={board} connectionKey={connectionKey}
            onOpenPath={(next, tab) => { setPath(next); if (sections.some(section => section.id === tab)) openTab(`bot-task-${tab}`); }}
            onNavigate={depth => setPath(path.slice(0, Math.max(0, depth)))} onClose={() => setPath([])}
            onDeleted={() => { setSelectedId(undefined); setPath([]); void retryBoard(); }} notify={notify} />
        </>}
    </div>,
  }));
}
