import { useTeamSearch, teamMatchesSearch } from "../teamAutomationFilters";
/*
 * Team and Activity, the two other sections sir kept (Loom 2): Team so each
 * person can see what they have to do, Activity as the team's recent history.
 */
import { useEffect, useMemo, useState } from "react";
import { BookOpenCheck, Bot, User } from "lucide-react";
import { useGetActivityInfiniteQuery } from "../../store/taskManagementApi";
import { Avatar, taskStatusLevel } from "./ui";
import { peopleOf, percent, timeAgo, type BoardTask, type BotSummary, type WorkCounts } from "./model";
import { WorkCountsSummary } from "./RunReports";

type Person = { name: string; open: number; stepsDone: number; stepsTotal: number; current: BoardTask | null; agent: boolean };

/** Template E's Team / Activity filter. */
type Kind = "all" | "human" | "agent" | "bot";
const KINDS: [Kind, string][] = [["all", "Everyone"], ["human", "People"], ["agent", "AgentHub agents"], ["bot", "Bots"]];

/** Someone counts as an AgentHub agent when every task they hold came from an AgentHub run. */
export function agentNames(tasks: BoardTask[]): Set<string> {
  const sources = new Map<string, Set<string>>();
  for (const task of tasks) for (const name of peopleOf(task.assigned_user)) {
    const key = name.toLowerCase();
    sources.set(key, (sources.get(key) ?? new Set()).add(task.source ?? "team"));
  }
  return new Set([...sources].filter(([, set]) => set.size === 1 && set.has("agenthub")).map(([name]) => name));
}

function KindChips<K extends string>({ kinds = KINDS as unknown as [K, string][], value, onChange, count }: { kinds?: [K, string][]; value: K; onChange: (kind: K) => void; count: string }) {
  return (
    <div className="tm-vbar">
      <div className="tm-kchips" role="tablist" aria-label="Show">
        {kinds.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={value === key} className={value === key ? "on" : ""} onClick={() => onChange(key)}>{label}</button>
        ))}
      </div>
      <span className="tm-muted text-[12px]">{count}</span>
    </div>
  );
}

/** SOP and AgentHub runs always get their own card, like the template's AgentHub runtime card. */
const SOURCE_CARDS = [
  { key: "sop" as const, name: "SOP", role: "SOP runs", icon: <BookOpenCheck size={16} aria-hidden /> },
  { key: "agenthub" as const, name: "AgentHub", role: "AgentHub runs", icon: <Bot size={16} aria-hidden /> },
];

export function TeamSection({ tasks, bots = [], agents, onPick, onSource, onBot }: {
  tasks: BoardTask[]; bots?: BotSummary[]; agents: Set<string>; onPick: (name: string) => void; onSource: (source: "sop" | "agenthub") => void; onBot: (id: string) => void;
}) {
  const people = useMemo(() => {
    const byName = new Map<string, Person>();
    for (const task of tasks) {
      const done = taskStatusLevel(task) === "Done";
      for (const name of peopleOf(task.assigned_user)) {
        const key = name.toLowerCase();
        const person = byName.get(key) ?? { name, open: 0, stepsDone: 0, stepsTotal: 0, current: null, agent: agents.has(key) };
        if (!done) {
          person.open += 1;
          if (!person.current || (task.updated_at || "") > (person.current.updated_at || "")) person.current = task;
        }
        person.stepsDone += task.steps_done;
        person.stepsTotal += task.steps_total;
        byName.set(key, person);
      }
    }
    return [...byName.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
  }, [tasks, agents]);
  const botGroups = useMemo(() => {
    const groups = new Map<string, { bot: BotSummary; assigned: BoardTask[] }>();
    for (const bot of bots) groups.set(bot.id, { bot, assigned: [] });
    for (const task of tasks) if (task.bot_id) {
      if (!groups.has(task.bot_id)) groups.set(task.bot_id, { bot: { id: task.bot_id, name: task.bot_name ?? task.bot_id, availability: "unknown", last_seen: null }, assigned: [] });
      groups.get(task.bot_id)!.assigned.push(task);
    }
    return [...groups.values()];
  }, [tasks, bots]);
  const [kind, setKind] = useState<Kind>("all");
  const shown = people.filter((person) => kind !== "bot" && (kind === "all" || (kind === "agent") === person.agent));
  const showSources = kind === "all" || kind === "agent";
  const shownBots = kind === "all" || kind === "bot" ? botGroups : [];

  return (
    <div className="flex flex-col gap-3">
      <KindChips value={kind} onChange={setKind} count={`${shown.length + shownBots.length + (showSources ? SOURCE_CARDS.length : 0)} members`} />
      {!shown.length && kind === "human" && <div className="tm-empty">Nobody is assigned to these tasks yet.</div>}
      <div className="tm-mgrid">
        {showSources && SOURCE_CARDS.map((card) => {
          const runs = tasks.filter((task) => task.source === card.key);
          const open = runs.filter((task) => taskStatusLevel(task) !== "Done");
          const stepsDone = runs.reduce((n, task) => n + task.steps_done, 0);
          const stepsTotal = runs.reduce((n, task) => n + task.steps_total, 0);
          return (
            <button key={card.key} type="button" className="tm-mcard source" onClick={() => onSource(card.key)} aria-label={`Show ${card.role}`}>
              <div className="tm-mch"><span className="tm-srcav" aria-hidden>{card.icon}</span><div className="min-w-0 flex-1"><b>{card.name}</b><small>{card.role}</small></div>
                <span className="tm-kbadge agent">{card.icon}{card.name}</span></div>
              <div className="tm-mnow"><small>Working on now</small><b className="truncate">{open[0]?.image_label ?? "No runs yet"}</b></div>
              <div className="tm-mstats">{open.length > 0 && <span><b>{open.length}</b> open {open.length === 1 ? "task" : "tasks"}</span>}<span><b>{stepsDone}/{stepsTotal}</b> subtasks done</span></div>
              <div className="tm-mload"><span style={{ width: `${percent(stepsDone, stepsTotal)}%` }} /></div>
            </button>
          );
        })}
        {shownBots.map(({ bot, assigned }) => {
          const current = assigned.find(task => task.run?.state === "running" || task.run?.state === "blocked") ?? assigned[0];
          const open = assigned.filter(task => taskStatusLevel(task) !== "Done").length;
          const counts = assigned.reduce<WorkCounts>((sum, task) => {
            const work = task.work_counts ?? { steps_total: task.steps_total, steps_done: task.steps_done, checklist_total: 0, checklist_done: 0 };
            for (const key of Object.keys(sum) as (keyof WorkCounts)[]) sum[key] += work[key];
            return sum;
          }, { steps_total: 0, steps_done: 0, checklist_total: 0, checklist_done: 0 });
          const completion = counts.steps_total ? percent(counts.steps_done, counts.steps_total) : percent(counts.checklist_done, counts.checklist_total);
          return <button key={`bot:${bot.id}`} type="button" className="tm-mcard" onClick={() => onBot(bot.id)} aria-label={`Open ${bot.name}'s details`}>
            <div className="tm-mch"><span className="tm-srcav" aria-hidden><Bot size={18} /></span><b className="min-w-0 flex-1">{bot.name}</b><span className="tm-kbadge agent">{bot.enabled === false ? "Disabled" : "Bot"}</span></div>
            <div className="tm-mnow"><small>{current?.run?.state ?? (current ? "Assigned" : "Idle")}</small><b className="truncate">{current?.image_label ?? "No tasks in this view"}</b></div>
            <div className="tm-mstats"><span><b>{assigned.length - open}/{assigned.length}</b> tasks complete in this view</span><span>{bot.used_tools_count ?? 0} tools used</span></div>
            <WorkCountsSummary counts={counts} />
            {current?.run?.progress != null && <small className="tm-muted">Reported progress: {current.run.progress}%</small>}
            <div className="tm-mload" role="progressbar" aria-label="Work step completion" aria-valuenow={completion} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${completion}%` }} /></div>
          </button>;
        })}
        {shown.map((person) => (
          <button key={person.name} type="button" className="tm-mcard" onClick={() => onPick(person.name)}
            aria-label={`Show ${person.name}'s tasks`}>
            <div className="tm-mch"><Avatar name={person.name} size="lg" /><div className="min-w-0 flex-1"><b>{person.name}</b>{person.open > 0 && <small>{person.open} open {person.open === 1 ? "task" : "tasks"}</small>}</div>
              <span className={`tm-kbadge ${person.agent ? "agent" : ""}`}>{person.agent ? <><Bot size={13} aria-hidden />AgentHub</> : <><User size={13} aria-hidden />Person</>}</span></div>
            <div className="tm-mnow">
              <small>Working on now</small>
              <b className="truncate">{person.current?.image_label ?? "Nothing open"}</b>
            </div>
            <div className="tm-mstats">{person.open > 0 && <span><b>{person.open}</b> open {person.open === 1 ? "task" : "tasks"}</span>}<span><b>{person.stepsDone}/{person.stepsTotal}</b> subtasks done</span></div>
            <div className="tm-mload"><span style={{ width: `${percent(person.stepsDone, person.stepsTotal)}%` }} /></div>
          </button>
        ))}
      </div>
    </div>
  );
}

const ACTIVITY_KINDS: [string, string][] = [["all", "Everyone"], ["team", "People"], ["sop", "SOP"], ["agenthub", "AgentHub"], ["bot", "Bots"]];

export function ActivitySection({ connectionKey, listId, spaceId, sourceOf, onOpenTask }: { connectionKey: string; listId?: string; spaceId?: string; sourceOf: (id: number) => string; onOpenTask: (id: number) => void }) {
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useGetActivityInfiniteQuery({ connectionKey, listId, spaceId });
  const [kind, setKind] = useState("all");
  const all = data?.pages.flatMap((page) => page.entries) ?? [];
  const entries = all.filter((entry) => kind === "all" || (kind === "bot" ? !!entry.bot_id : entry.item_id !== undefined && sourceOf(entry.item_id) === kind));
  // The kind filter runs on loaded pages: keep loading until something matches or the feed ends.
  const searching = !entries.length && hasNextPage;
  useEffect(() => { if (searching && !isFetchingNextPage) void fetchNextPage(); }, [searching, isFetchingNextPage, fetchNextPage]);

  if (isLoading) {
    return (
      <ol className="tm-timeline" aria-busy="true" aria-label="Loading activity">
        {Array.from({ length: 8 }, (_, i) => (
          <li key={i}><span className="tm-tdot" /><span className="h-[22px] w-[22px] animate-pulse rounded-full bg-dark-bg3" />
            <span className="tm-tbody"><span className="h-3 w-2/5 animate-pulse rounded bg-dark-bg3" /><span className="mt-1 h-3 w-1/4 animate-pulse rounded bg-dark-bg3" /></span></li>
        ))}
      </ol>
    );
  }
  if (isError) {
    return <div className="tm-empty">Couldn't load activity. <button type="button" className="tm-link" onClick={() => void refetch()}>Try again</button></div>;
  }
  return (
    <div className="flex flex-col gap-3">
      <KindChips kinds={ACTIVITY_KINDS} value={kind} onChange={setKind} count={!entries.length ? "" : `${entries.length} ${entries.length === 1 ? "update" : "updates"}${hasNextPage ? "+" : ""}`} />
      {!entries.length && <div className="tm-empty">{searching ? "Looking for activity…" : kind === "sop" ? "No SOP runs yet." : kind === "agenthub" ? "No AgentHub runs yet." : "No activity yet."}</div>}
      <ol className="tm-timeline">
        {entries.map((entry) => (
          <li key={entry.id}>
            <span className={`tm-tdot ${entry.kind === "comment" ? "comment" : ""}`} aria-hidden />
            <Avatar name={entry.actor} />
            <span className="tm-tbody">
              <span><b className="font-medium">{entry.actor}</b> {entry.kind === "comment" ? <>commented: <span className="text-dark-text2">“{entry.body}”</span></> : entry.body}</span>
              {entry.item_id !== undefined && <button type="button" className="tm-link" onClick={() => onOpenTask(entry.item_id!)}>{entry.body.startsWith("renamed the task") ? "Open task" : entry.item_title || `#${entry.item_id}`}</button>}
            </span>
            <small className="tm-muted whitespace-nowrap">{timeAgo(entry.created_at)}</small>
          </li>
        ))}
      </ol>
      {hasNextPage && entries.length > 0 && (
        <button type="button" className="tm-btn ghost sm self-center" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
