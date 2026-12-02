/*
 * My tasks, after ClickUp's "My Tasks": Assigned to me (grouped by status) and
 * Today & Overdue (To Do / Done / Delegated, split into Today · Overdue · Next ·
 * Unscheduled). Rows open the normal task pop-up; nothing here has its own data.
 */
import { useMemo, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, ChevronRight, Inbox } from "lucide-react";
import { COMPLETION_PENDING_STATUS } from "../designer/pipelineShared";
import { listName, peopleOf, shortDate, type BoardTask, type Me } from "./model";
import { AvatarStack, PriorityFlag, STATUS_COLOR, statusLabel, taskStatusLevel } from "./ui";

type View = "assigned" | "today";
type Tab = "todo" | "done" | "delegated";
const VIEW_KEY = "tdo.task_management.myTasks.v1";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const STATUS_ORDER = ["Open", "Not Started", "Working on it", COMPLETION_PENDING_STATUS, "Stuck", "Done"];

function Section({ title, count, color, open, onToggle, children, empty }: {
  title: string; count: number; color?: string; open: boolean; onToggle: () => void; children: ReactNode; empty: string;
}) {
  return (
    <section className="tm-mysec">
      <button type="button" className="tm-mysec-h" aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
        {color ? <span className="tm-glabel" style={{ ["--c" as string]: color }}>{title}</span> : <b>{title}</b>}
        <span className="tm-n">{count}</span>
      </button>
      {open && (count ? <div className="tm-mylist">{children}</div> : <p className="tm-mysec-empty">{empty}</p>)}
    </section>
  );
}

function Row({ task, today, onOpen, showPeople }: { task: BoardTask; today: string; onOpen: (id: number) => void; showPeople?: boolean }) {
  const level = taskStatusLevel(task);
  const late = level !== "Done" && Boolean(task.due_date) && task.due_date! < today;
  return (
    <button type="button" className="tm-myrow" onClick={() => onOpen(task.id)}>
      <span className="tm-mydot" style={{ background: STATUS_COLOR[level] ?? STATUS_COLOR.Open }} title={statusLabel(level)} aria-label={statusLabel(level)} />
      <span className="tm-myname">{task.image_label}</span>
      {task.board_list && <span className="tm-mylist-name">{listName(task.board_list)}</span>}
      {showPeople && peopleOf(task.assigned_user).length > 0 && <AvatarStack names={peopleOf(task.assigned_user)} max={2} />}
      <span className={`tm-mydue ${late ? "late" : ""}`}>{task.due_date ? <><CalendarDays size={13} aria-hidden />{shortDate(task.due_date)}</> : null}</span>
      <span className="tm-myprio"><PriorityFlag value={task.priority} /></span>
    </button>
  );
}

export function MyTasksSection({ tasks, me, onOpen, view: shown, onView }: {
  tasks: BoardTask[]; me: Me; onOpen: (id: number) => void;
  /** Set by the left panel (Assigned to me / Today & Overdue); the tabs here change it too. */
  view?: View; onView?: (view: View) => void;
}) {
  const [own, setOwn] = useState<View>(() => { try { return localStorage.getItem(VIEW_KEY) === "today" ? "today" : "assigned"; } catch { return "assigned"; } });
  const view = shown ?? own;
  const setView = (next: View) => { if (onView) onView(next); else setOwn(next); };
  const [tab, setTab] = useState<Tab>("todo");
  const [showClosed, setShowClosed] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setClosed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const changeView = (next: View) => { setView(next); try { localStorage.setItem(VIEW_KEY, next); } catch { /* not remembered */ } };

  const today = iso(new Date());
  const name = me.name.trim().toLowerCase();
  const mine = useMemo(() => tasks.filter((t) => peopleOf(t.assigned_user).some((n) => n.toLowerCase() === name)), [tasks, name]);
  const delegated = useMemo(() => tasks.filter((t) => t.created_by === me.id
    && peopleOf(t.assigned_user).length > 0 && !peopleOf(t.assigned_user).some((n) => n.toLowerCase() === name)), [tasks, me.id, name]);

  const byDue = (list: BoardTask[]) => [...list].sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
  const isDone = (t: BoardTask) => taskStatusLevel(t) === "Done";

  if (!mine.length && !delegated.length) {
    return (
      <div className="tm-empty tm-myempty">
        <Inbox size={22} aria-hidden />
        <b>Nothing is assigned to you yet</b>
        <span>Tasks with your name ({me.name}) in Assignee show up here.</span>
      </div>
    );
  }

  const assignedView = () => {
    const list = showClosed ? mine : mine.filter((t) => !isDone(t));
    const levels = STATUS_ORDER.filter((l) => list.some((t) => taskStatusLevel(t) === l));
    // Only tasks you gave to others (Delegated, under Today & Overdue) and none of your own: say so instead of a blank page.
    if (!levels.length) return <div className="tm-empty">{mine.length ? "No open tasks assigned to you. Tick Show closed to see finished ones." : `Nothing is assigned to you yet. Tasks with your name (${me.name}) in Assignee show up here.`}</div>;
    return levels.map((level) => {
      const rows = byDue(list.filter((t) => taskStatusLevel(t) === level));
      return (
        <Section key={level} title={statusLabel(level)} color={STATUS_COLOR[level]} count={rows.length} open={!closed.has(`a:${level}`)} onToggle={() => toggle(`a:${level}`)} empty="">
          {rows.map((t) => <Row key={t.id} task={t} today={today} onOpen={onOpen} />)}
        </Section>
      );
    });
  };

  const todayView = () => {
    const source = tab === "delegated" ? delegated.filter((t) => !isDone(t)) : tab === "done" ? mine.filter(isDone) : mine.filter((t) => !isDone(t));
    if (tab === "done") {
      const rows = [...source].sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
      return (
        <Section title="Done" count={rows.length} open={!closed.has("t:done")} onToggle={() => toggle("t:done")} empty="Nothing finished yet.">
          {rows.map((t) => <Row key={t.id} task={t} today={today} onOpen={onOpen} />)}
        </Section>
      );
    }
    const parts: [string, string, BoardTask[]][] = [
      ["today", "Today", source.filter((t) => t.due_date === today)],
      ["overdue", "Overdue", byDue(source.filter((t) => t.due_date && t.due_date < today))],
      ["next", "Next", byDue(source.filter((t) => t.due_date && t.due_date > today))],
      ["none", "Unscheduled", source.filter((t) => !t.due_date)],
    ];
    const empties: Record<string, string> = { today: "Nothing due today.", overdue: "Nothing overdue. Nice.", next: "Nothing coming up.", none: source.length ? "Every task has a date." : "Nothing here." };
    return parts.map(([key, title, rows]) => (
      <Section key={key} title={title} count={rows.length} open={!closed.has(`t:${tab}:${key}`)} onToggle={() => toggle(`t:${tab}:${key}`)} empty={empties[key]}>
        {rows.map((t) => <Row key={t.id} task={t} today={today} onOpen={onOpen} showPeople={tab === "delegated"} />)}
      </Section>
    ));
  };

  return (
    <div className="tm-my">
      <div className="tm-myhead">
        <div className="tm-seg" role="tablist" aria-label="My tasks view">
          <button type="button" role="tab" aria-selected={view === "assigned"} className={view === "assigned" ? "on" : ""} onClick={() => changeView("assigned")}>Assigned to me<span className="tm-n">{mine.filter((t) => !isDone(t)).length}</span></button>
          <button type="button" role="tab" aria-selected={view === "today"} className={view === "today" ? "on" : ""} onClick={() => changeView("today")}>Today &amp; Overdue
            <span className="tm-n">{mine.filter((t) => !isDone(t) && t.due_date && t.due_date <= today).length}</span></button>
        </div>
        {view === "assigned" && (
          <label className="tm-mytoggle"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />Show closed</label>
        )}
        {view === "today" && (
          <div className="tm-kchips tm-mytabs" role="tablist" aria-label="Show">
            {([["todo", "To Do"], ["done", "Done"], ["delegated", "Delegated"]] as [Tab, string][]).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>{label}</button>
            ))}
          </div>
        )}
      </div>
      <div className="tm-mybody">{view === "assigned" ? assignedView() : todayView()}</div>
    </div>
  );
}

