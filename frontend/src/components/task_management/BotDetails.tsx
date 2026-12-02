import { useState } from "react";
import { Bot, FileText, ListTodo, Wrench } from "lucide-react";
import { useGetBotDetailsQuery, useGetUsedToolsQuery } from "../../store/taskManagementApi";
import { type BoardTask, timeAgo } from "./model";
import { StatusPill, taskStatusLevel } from "./ui";
import { WorkPopup } from "./popup/WorkPopup";
import RunReports, { WorkCountsSummary } from "./RunReports";

export function BotTools({ botId, taskId }: { botId?: string | null; taskId?: number }) {
  const { data, isLoading, isError, refetch } = useGetUsedToolsQuery(taskId ? { taskId } : { botId: botId ?? "" }, {
    skip: !botId && !taskId, pollingInterval: 20_000, skipPollingIfUnfocused: true, refetchOnFocus: true,
  });
  if (!botId && !taskId) return <div className="tm-empty">Select a bot or task to see its tool usage.</div>;
  if (isLoading) return <div className="tm-empty" aria-busy="true">Loading tools…</div>;
  if (isError) return <div className="tm-empty" role="alert">Couldn't load tools. <button className="tm-link" onClick={() => void refetch()}>Try again</button></div>;
  return <div className="flex flex-col gap-3">
    <p className="tm-muted text-xs">Tools reported as used {taskId ? "on this task" : "across this bot’s tasks"}.</p>
    {!data?.tools.length && <div className="tm-empty">No tool usage reported {taskId ? "for this task" : "for this bot"} yet.</div>}
    {data?.tools.map((tool) => <div key={tool.name} className="rounded-lg border border-dark-border p-4">
      <b className="inline-flex items-center gap-2 break-all text-xs"><Wrench size={15} aria-hidden />{tool.name}</b>
      {tool.description && <p className="tm-muted mt-2 whitespace-pre-wrap break-words text-xs">{tool.description}</p>}
    </div>)}
  </div>;
}

export default function BotDetails({ botId, tasks, onClose, onOpenTask }: {
  botId: string; tasks: BoardTask[]; onClose: () => void; onOpenTask: (id: number) => void;
}) {
  const [tab, setTab] = useState("tasks");
  const [limit, setLimit] = useState(30);
  const { data, isLoading, isError, refetch } = useGetBotDetailsQuery(botId, {
    pollingInterval: 20_000, skipPollingIfUnfocused: true, refetchOnFocus: true,
  });
  const assigned = tasks.filter((task) => task.bot_id === botId);
  return <WorkPopup review={{ kind: "bot", label: "Bot" }} crumbs={<span>Team › Bots</span>} title={<h2 className="tm-ttl">{data?.bot.name ?? "Bot details"}</h2>}
    kind={<span className="tm-pillbtn"><Bot size={14} />Bot</span>}
    tabs={[{ key: "tools", label: "Tools", icon: <Wrench size={15} />, count: data?.bot.used_tools_count },
      { key: "tasks", label: "Tasks", icon: <ListTodo size={15} />, count: assigned.length },
      { key: "reports", label: "Reports", icon: <FileText size={15} /> }]}
    activeTab={tab} onTab={setTab} onClose={onClose} ariaLabel={`Bot: ${data?.bot.name ?? botId}`}>
    {isLoading ? <div className="tm-empty" aria-busy="true">Loading bot…</div> : isError
      ? <div className="tm-empty" role="alert">Couldn't load bot. <button className="tm-link" onClick={() => void refetch()}>Try again</button></div>
      : data && <>
        <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
          <span className="tm-kbadge agent">{data.bot.enabled === false ? "Disabled" : data.bot.availability}</span>
          <span className="tm-muted">Last report {data.bot.last_seen ? timeAgo(data.bot.last_seen) : "not received yet"}</span>
          <span>{data.summary.tasks_done}/{data.summary.tasks_total} tasks complete</span>
        </div>
        <WorkCountsSummary counts={data.summary} />
        {tab === "tools" && <BotTools botId={botId} />}
        {tab === "reports" && <RunReports botId={botId} onOpenTask={onOpenTask} />}
        {tab === "tasks" && <>
          {!assigned.length && <div className="tm-empty">No tasks assigned to this bot yet.</div>}
          <div className="flex flex-col gap-3">{assigned.slice(0, limit).map((task) => <button key={task.id} type="button"
            className="tm-mcard" onClick={() => onOpenTask(task.id)}>
            <div className="flex flex-wrap items-center justify-between gap-2"><b>{task.image_label}</b><StatusPill level={taskStatusLevel(task)} /></div>
            <WorkCountsSummary counts={task.work_counts} />
            {task.run && <small className="tm-muted break-words">{task.run.message}</small>}
          </button>)}</div>
          {assigned.length > limit && <button className="tm-btn ghost self-start" onClick={() => setLimit(limit + 30)}>Show more tasks</button>}
        </>}
      </>}
  </WorkPopup>;
}
