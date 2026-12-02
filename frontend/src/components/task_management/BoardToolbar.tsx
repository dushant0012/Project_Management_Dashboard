/*
 * The board's toolbar pills, after ClickUp's: Subtasks, Sort, Filter, Closed and
 * Assignee. They only change what this person sees (remembered in the browser);
 * every option works on the real task fields. The page applies them in one place.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { ArrowDownUp, Check, CircleCheck, Filter, GitBranch, Users, X } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { useEscapeLayer } from "./escape";
import { peopleOf, sortKey, type BoardTask } from "./model";
import { Avatar, BoardPriorityFlag, SubtaskIcon, CLEAR_PRIORITY, PRIORITY_CHOICES, PriorityFlag, priorityChoice, taskStatusLevel } from "./ui";
import type { BoardPriority } from "./model";

export type SortKey = "manual" | "due" | "priority" | "name" | "created" | "updated";
export type DueFilter = "" | "overdue" | "today" | "week" | "none";
export type BoardPrefs = {
  sort: SortKey; desc: boolean; subtasks: boolean; closed: boolean;
  priorities: string[]; tags: string[]; due: DueFilter; people: string[]; statuses: string[]; hasSubtasks: boolean;
};
export const DEFAULT_PREFS: BoardPrefs = { sort: "manual", desc: false, subtasks: false, closed: true, priorities: [], tags: [], due: "", people: [], statuses: [], hasSubtasks: false };

const SORTS: [SortKey, string][] = [["manual", "Manual (drag order)"], ["due", "Due date"], ["priority", "Priority"], ["name", "Task name"], ["created", "Date created"], ["updated", "Date updated"]];
const DUES: [DueFilter, string][] = [["overdue", "Overdue"], ["today", "Due today"], ["week", "Due this week"], ["none", "No due date"]];
const RANK: Record<string, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3 };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The filter half of the prefs (search, source and person are the page's own). */
/** A board's own priority picked in Filter is kept as "prio:<name>" next to the four levels. */
export const CUSTOM_PRIORITY_FILTER = "prio:";
export function passesPrefs(task: BoardTask, prefs: BoardPrefs, statusName: (task: BoardTask) => string,
  priorityName?: (task: BoardTask) => string | null): boolean {
  if (prefs.statuses.length && !prefs.statuses.some((s) => s.trim().toLowerCase() === statusName(task).trim().toLowerCase())) return false;
  if (!prefs.closed && taskStatusLevel(task) === "Done") return false;
  if (prefs.hasSubtasks && !task.steps_total) return false;
  if (prefs.priorities.length && !prefs.priorities.includes(priorityChoice(task.priority))) {
    const own = priorityName?.(task);
    if (!own || !prefs.priorities.includes(CUSTOM_PRIORITY_FILTER + own.trim().toLowerCase())) return false;
  }
  if (prefs.tags.length && !task.tags.some((t) => prefs.tags.includes(t))) return false;
  if (prefs.people.length && !peopleOf(task.assigned_user).some((n) => prefs.people.some((p) => p.toLowerCase() === n.toLowerCase()))) return false;
  if (prefs.due) {
    const today = iso(new Date());
    const end = new Date(); end.setDate(end.getDate() + (7 - end.getDay()) % 7);
    const due = task.due_date;
    if (prefs.due === "none") return !due;
    if (!due) return false;
    if (prefs.due === "overdue") return due < today && taskStatusLevel(task) !== "Done";
    if (prefs.due === "today") return due === today;
    if (prefs.due === "week") return due >= today && due <= iso(end);
  }
  return true;
}

/** The sort half: Manual keeps the board's drag order. */
export function sortTasks(tasks: BoardTask[], prefs: BoardPrefs): BoardTask[] {
  if (prefs.sort === "manual") return tasks;
  const value = (t: BoardTask): string | number => {
    switch (prefs.sort) {
      case "due": return t.due_date || "9999-12-31";
      case "priority": return RANK[priorityChoice(t.priority)] ?? 9;
      case "name": return (t.image_label || "").toLowerCase();
      case "created": return t.created_at || "";
      case "updated": return t.updated_at || "";
      default: return sortKey(t);
    }
  };
  const dir = prefs.desc ? -1 : 1;
  return [...tasks].sort((a, b) => {
    const x = value(a), y = value(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir || sortKey(a) - sortKey(b);
  });
}

export const activeFilterCount = (prefs: BoardPrefs) => (prefs.hasSubtasks ? 1 : 0) + prefs.priorities.length + prefs.statuses.length + prefs.tags.length + (prefs.due ? 1 : 0);

function Pill({ icon, label, active, count, onClick, anchor, expanded }: {
  icon: ReactNode; label: string; active?: boolean; count?: number; onClick: () => void; anchor?: React.RefObject<HTMLButtonElement | null>; expanded?: boolean;
}) {
  return (
    <button ref={anchor} type="button" className={`tm-tpill ${active ? "on" : ""}`} onClick={onClick} aria-pressed={expanded === undefined ? active : undefined}
      aria-haspopup={expanded === undefined ? undefined : "dialog"} aria-expanded={expanded}>
      {icon}<span>{label}</span>{count ? <span className="tm-tpill-n">{count}</span> : null}
    </button>
  );
}

function usePop() {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  return { open, setOpen, anchor, close };
}

const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

export function BoardToolbar({ prefs, onChange, tags, people, statuses, customPriorities = [], showSubtasks = true }: {
  prefs: BoardPrefs; onChange: (next: BoardPrefs) => void; tags: string[]; people: string[]; statuses: string[]; customPriorities?: BoardPriority[]; showSubtasks?: boolean;
}) {
  const sort = usePop(), filter = usePop(), assignee = usePop();
  const [q, setQ] = useState("");
  const set = (patch: Partial<BoardPrefs>) => onChange({ ...prefs, ...patch });
  const filters = activeFilterCount(prefs);
  const shownPeople = people.filter((p) => p.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="tm-tpills" role="toolbar" aria-label="Board view options">
      {showSubtasks && <Pill icon={<SubtaskIcon size={14} />} label="Subtasks" active={prefs.subtasks} onClick={() => set({ subtasks: !prefs.subtasks })} />}

      <Pill anchor={sort.anchor} expanded={sort.open} icon={<ArrowDownUp size={14} aria-hidden />} label={prefs.sort === "manual" ? "Sort" : `Sort: ${SORTS.find(([k]) => k === prefs.sort)?.[1]}`}
        active={prefs.sort !== "manual"} onClick={() => sort.setOpen((v) => !v)} />
      {sort.open && (
        <AnchoredPopover anchorRef={sort.anchor} width={230} onClose={sort.close} className="tm-e tm-menu">
          <div role="listbox" aria-label="Sort by">
            <p className="tm-bellh">Sort by</p>
            {SORTS.map(([key, label]) => (
              <button key={key} type="button" role="option" aria-selected={prefs.sort === key} onClick={() => set({ sort: key })}>
                <span className="flex-1">{label}</span>{prefs.sort === key && <Check size={14} aria-hidden />}
              </button>
            ))}
            {prefs.sort !== "manual" && (
              <div className="tm-tseg" role="group" aria-label="Order">
                <button type="button" className={!prefs.desc ? "on" : ""} onClick={() => set({ desc: false })}>Ascending</button>
                <button type="button" className={prefs.desc ? "on" : ""} onClick={() => set({ desc: true })}>Descending</button>
              </div>
            )}
          </div>
        </AnchoredPopover>
      )}

      <Pill anchor={filter.anchor} expanded={filter.open} icon={<Filter size={14} aria-hidden />} label="Filter" active={filters > 0} count={filters} onClick={() => filter.setOpen((v) => !v)} />
      {filter.open && (
        <AnchoredPopover anchorRef={filter.anchor} width={280} onClose={filter.close} className="tm-e tm-menu tm-tfilter">
          <div>
            <p className="tm-bellh">Status</p>
            <div className="tm-tchips">
              {statuses.map((s) => (
                <button key={s} type="button" aria-pressed={prefs.statuses.includes(s)} className={prefs.statuses.includes(s) ? "on" : ""}
                  onClick={() => set({ statuses: toggle(prefs.statuses, s) })}>{s}</button>
              ))}
            </div>
            <p className="tm-bellh">Priority</p>
            <div className="tm-tchips">
              {PRIORITY_CHOICES.map((p) => (
                <button key={p} type="button" aria-pressed={prefs.priorities.includes(p)} className={prefs.priorities.includes(p) ? "on" : ""}
                  onClick={() => set({ priorities: toggle(prefs.priorities, p) })}>{p === CLEAR_PRIORITY ? "No priority" : <PriorityFlag value={p} />}</button>
              ))}
              {customPriorities.map((p) => {
                const key = CUSTOM_PRIORITY_FILTER + p.name.trim().toLowerCase();
                return <button key={key} type="button" aria-pressed={prefs.priorities.includes(key)} className={prefs.priorities.includes(key) ? "on" : ""}
                  onClick={() => set({ priorities: toggle(prefs.priorities, key) })}><BoardPriorityFlag priority={p} /></button>;
              })}
            </div>
            <p className="tm-bellh">Subtasks</p>
            <div className="tm-tchips">
              <button type="button" aria-pressed={prefs.hasSubtasks} className={prefs.hasSubtasks ? "on" : ""} onClick={() => set({ hasSubtasks: !prefs.hasSubtasks })}>Has subtasks</button>
            </div>
            <p className="tm-bellh">Due date</p>
            <div className="tm-tchips">
              {DUES.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={prefs.due === key} className={prefs.due === key ? "on" : ""}
                  onClick={() => set({ due: prefs.due === key ? "" : key })}>{label}</button>
              ))}
            </div>
            {tags.length > 0 && <>
              <p className="tm-bellh">Tags</p>
              <div className="tm-tchips tm-tchips-scroll">
                {tags.map((t) => (
                  <button key={t} type="button" aria-pressed={prefs.tags.includes(t)} className={prefs.tags.includes(t) ? "on" : ""}
                    onClick={() => set({ tags: toggle(prefs.tags, t) })}>{t}</button>
                ))}
              </div>
            </>}
            {filters > 0 && <button type="button" className="tm-muted tm-tclear" onClick={() => set({ priorities: [], statuses: [], tags: [], due: "", hasSubtasks: false })}><X size={14} aria-hidden />Clear filters</button>}
          </div>
        </AnchoredPopover>
      )}

      <Pill icon={<CircleCheck size={14} aria-hidden />} label={prefs.closed ? "Closed shown" : "Closed hidden"} active={!prefs.closed} onClick={() => set({ closed: !prefs.closed })} />

      <Pill anchor={assignee.anchor} expanded={assignee.open} icon={<Users size={14} aria-hidden />} label="Assignee" active={prefs.people.length > 0} count={prefs.people.length}
        onClick={() => assignee.setOpen((v) => !v)} />
      {assignee.open && (
        <AnchoredPopover anchorRef={assignee.anchor} width={250} onClose={() => { assignee.close(); setQ(""); }} className="tm-e tm-menu">
          <div>
            <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder="Search people…" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
            <div role="listbox" aria-label="Show tasks of" aria-multiselectable className="tm-menu-list" style={{ maxHeight: 260 }}>
              {shownPeople.map((name) => {
                const on = prefs.people.some((p) => p.toLowerCase() === name.toLowerCase());
                return (
                  <button key={name} type="button" role="option" aria-selected={on} onClick={() => set({ people: toggle(prefs.people, name) })}>
                    <Avatar name={name} /><span className="flex-1 truncate">{name}</span>{on && <Check size={14} aria-hidden />}
                  </button>
                );
              })}
              {!shownPeople.length && <p className="tm-muted px-2.5 py-2 text-xs">No one matches.</p>}
              {prefs.people.length > 0 && <button type="button" className="tm-muted" onClick={() => set({ people: [] })}><X size={14} aria-hidden />Everyone</button>}
            </div>
          </div>
        </AnchoredPopover>
      )}
    </div>
  );
}
