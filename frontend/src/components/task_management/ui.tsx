/*
 * Small building blocks shared by the Task Management views, the pop-up and
 * the Audit page. Look and colours follow the Option E template (template.css);
 * labels are the real values from the data. Status logic reuses the
 * pipeline's own rules (getEffectiveStatus), so a task reads the same here as
 * in Task Sheet.
 */
import { createContext, memo, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Ban, Check, ChevronDown, Flag, Pencil, Search, User, UserMinus, X } from "lucide-react";
import { BoardGlyph } from "./BoardIcons";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import {
  COMPLETION_PENDING_STATUS, COMPLETION_REJECTED_STATUS, PRIORITY_LEVELS, STATUS_OPTIONS, getEffectiveStatus,
  type PipelineItem, type PriorityLevel, type StatusLevel,
} from "../designer/pipelineShared";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";
import { useEscapeLayer } from "./escape";
import { BOARD_PRIORITY, avatarColor, initials, isOverdue, peopleOf as peopleOfValue, percent, priorityHome, shortDate, statusHome, type BoardPriority, type BoardStatus, type BoardTask, type StepStatus } from "./model";

// ---------------------------------------------------------------- template palette
/** Option E "Focus" status colours, keyed by the real status values. */
export const STATUS_COLOR: Record<string, string> = {
  Open: "#87909E", "Not Started": "#87909E", "Working on it": "#FDAB3D", Stuck: "#E5484D", Done: "#00B884",
  [COMPLETION_PENDING_STATUS]: "#F7A41D", [COMPLETION_REJECTED_STATUS]: "#E5484D",
};
export const PRIORITY_COLOR: Record<PriorityLevel, string> = { Urgent: "#F50000", High: "#FFAB00", Medium: "#7B68EE", Low: "#87909E" };
const DATE_OK = "#00B884";
const DATE_LATE = "#E5484D";

// ---------------------------------------------------------------- status
export function taskStatusLevel(task: Pick<BoardTask, "manual_status" | "status" | "stage_rejected">): StatusLevel {
  return getEffectiveStatus({
    manual_status: task.manual_status,
    status: task.status ?? "in_progress",
    stages_status: task.stage_rejected ? [{ stage_order: 0, stage_name: "", stage_type: "task", status: "rejected" }] : [],
  } as unknown as PipelineItem);
}

export function statusLabel(level: StatusLevel | StepStatus | string): string {
  if (level === COMPLETION_PENDING_STATUS) return "In review";
  if (level === COMPLETION_REJECTED_STATUS) return "Redo";
  return level;
}

/** The statuses of the board a task sits on, or null when it uses the default ones. */
export const TaskStatusesContext = createContext<(task: BoardTask) => BoardStatus[] | null>(() => null);
export const useTaskStatuses = (task: BoardTask) => useContext(TaskStatusesContext)(task);

/** What the status reads on screen: the board's own name; the real status behind it never changes. */
export function statusNameOf(task: BoardTask, statuses: BoardStatus[] | null): string {
  const level = taskStatusLevel(task);
  return statuses ? statusHome(task, statuses, level).name : statusLabel(level === "Not Started" ? "Open" : level);
}

export function BoardStatusPill({ status }: { status: BoardStatus }) {
  return <span className="tm-status" style={{ ["--c" as string]: status.color }}>
    {status.icon && <BoardGlyph icon={status.icon} color="currentColor" size={12} />}{status.name}</span>;
}

/** Per-board looks the page knows: a task's own priorities (null = the default four),
 *  and opening the editor for its board's statuses or priorities. */
export type TaskLook = {
  prioritiesFor: (task: BoardTask) => BoardPriority[] | null;
  editLook?: (kind: "status" | "priority", task: BoardTask) => void;
  /** Saves a picked priority: "prio:<id>" (a board's own), a level, or "" (cleared). */
  onPriority?: (task: BoardTask, value: string) => void;
};
export const TaskLookContext = createContext<TaskLook>({ prioritiesFor: () => null });
export const useTaskLook = () => useContext(TaskLookContext);

export function StatusPill({ level }: { level: StatusLevel | StepStatus | string }) {
  return <span className="tm-status" style={{ ["--c" as string]: STATUS_COLOR[level] ?? STATUS_COLOR.Open }}>{statusLabel(level)}</span>;
}

export function GroupLabel({ text, color }: { text: string; color: string }) {
  return <span className="tm-glabel" style={{ ["--c" as string]: color }}>{text}</span>;
}

// ---------------------------------------------------------------- priority
/** A priority cleared on purpose is stored as ""; a task that never had one still reads Medium. */
export const CLEAR_PRIORITY = "Clear";
export const PRIORITY_CHOICES: readonly string[] = [...PRIORITY_LEVELS, CLEAR_PRIORITY];
export const priorityChoice = (value: string | null | undefined) => (value === "" || value === CLEAR_PRIORITY ? CLEAR_PRIORITY : priorityLevel(value));
export const priorityValue = (choice: string) => (choice === CLEAR_PRIORITY ? "" : choice);

export function priorityLevel(value: string | null | undefined): PriorityLevel {
  return cleanTaskPriorityText(value, "Medium");
}

export function PriorityFlag({ value }: { value: string | null | undefined }) {
  if (priorityChoice(value) === CLEAR_PRIORITY) return <span className="tm-prio tm-prio-clear" style={{ ["--c" as string]: "rgb(var(--text3))" }}>
      <Flag size={14} style={{ fill: "none" }} aria-label="No priority" /><Ban size={14} style={{ fill: "none" }} aria-hidden /><span>{CLEAR_PRIORITY}</span>
    </span>;
  const level = priorityLevel(value);
  return (
    <span className="tm-prio" style={{ ["--c" as string]: PRIORITY_COLOR[level] }}>
      <Flag size={14} aria-hidden />{level}
    </span>
  );
}

/** A board priority: its icon (a flag by default) and name, in its colour. */
export function BoardPriorityFlag({ priority }: { priority: BoardPriority }) {
  return (
    <span className="tm-prio" style={{ ["--c" as string]: priority.color }}>
      {priority.icon ? <BoardGlyph icon={priority.icon} color="currentColor" size={14} /> : <Flag size={14} aria-hidden />}{priority.name}
    </span>
  );
}

/** What a task's priority reads: its board's own name and look when the board has them. */
export function TaskPriorityFlag({ task }: { task: Pick<BoardTask, "priority" | "priority_id"> & Partial<BoardTask> }) {
  const custom = useTaskLook().prioritiesFor(task as BoardTask);
  const cleared = priorityChoice(task.priority) === CLEAR_PRIORITY;
  const home = custom ? priorityHome({ priority: cleared ? "" : priorityLevel(task.priority), priority_id: task.priority_id }, custom) : null;
  return home ? <BoardPriorityFlag priority={home} /> : <PriorityFlag value={task.priority} />;
}

/** A task's priority, changeable in place: its board's own priorities (or the default four),
 *  Clear, and "Edit priorities" for people who can change the board. onPick gets "prio:<id>", a level or "". */
export function TaskPriorityPicker({ task, disabled, canEditBoard, onPick }: { task: BoardTask; disabled?: boolean; canEditBoard?: boolean; onPick: (value: string) => void }) {
  const { prioritiesFor, editLook } = useTaskLook();
  const custom = prioritiesFor(task);
  const footer = canEditBoard && editLook ? { label: "Edit priorities", onSelect: () => editLook("priority", task) } : undefined;
  if (!custom) {
    return <ChoiceMenu label="Priority" value={priorityChoice(task.priority)} options={PRIORITY_CHOICES} disabled={disabled}
      disabledHint="Only admins and managers can change priority" footer={footer}
      onPick={(p) => onPick(priorityValue(p))} render={(p) => <PriorityFlag value={p} />} />;
  }
  const cleared = priorityChoice(task.priority) === CLEAR_PRIORITY;
  const home = priorityHome({ priority: cleared ? "" : priorityLevel(task.priority), priority_id: task.priority_id }, custom);
  const options = [...custom.map((p) => BOARD_PRIORITY + p.id), CLEAR_PRIORITY];
  const value = home ? BOARD_PRIORITY + home.id : cleared ? CLEAR_PRIORITY : priorityLevel(task.priority);
  return <ChoiceMenu label="Priority" value={value} options={options.includes(value) ? options : [value, ...options]} disabled={disabled}
    disabledHint="Only admins and managers can change priority" footer={footer}
    onPick={(v) => onPick(v === CLEAR_PRIORITY ? "" : v)}
    render={(v) => {
      const p = custom.find((c) => BOARD_PRIORITY + c.id === v);
      return p ? <BoardPriorityFlag priority={p} /> : <PriorityFlag value={v} />;
    }} />;
}

// ---------------------------------------------------------------- subtasks
/** The subtask mark, drawn after ClickUp's: a ring, a line down that bends right, a second ring. */
export function SubtaskIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="flex-none">
      <circle cx="4.5" cy="3.8" r="2.1" />
      <circle cx="11.6" cy="11.6" r="2.1" />
      <path d="M4.5 5.9v3.2a2.5 2.5 0 0 0 2.5 2.5h2.5" />
    </svg>
  );
}

/** After a name: "(icon) 2"; a click opens or closes its subtasks in place. With none yet,
 *  people who can edit get a quiet "(icon) +" on hover to start the first one. */
export function SubtaskChip({ count, open, onToggle, name, canAdd = false }: { count: number; open: boolean; onToggle: () => void; name: string; canAdd?: boolean }) {
  if (!count && !canAdd) return null;
  const label = count ? `${open ? "Hide" : "Show"} ${count} ${count === 1 ? "subtask" : "subtasks"} of ${name}` : `Add a subtask to ${name}`;
  return (
    <button type="button" className={`tm-subchip ${open ? "on" : ""} ${count ? "" : "add"}`} aria-expanded={open} aria-label={label} title={count ? (open ? "Hide subtasks" : "Show subtasks") : "Add subtask"}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}>
      <SubtaskIcon />{count || "+"}
    </button>
  );
}

// ---------------------------------------------------------------- people
export const Avatar = memo(function Avatar({ name, size = "sm" }: { name: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span title={name} className={`tm-av ${size === "sm" ? "" : size}`} style={{ ["--c" as string]: avatarColor(name) }}>
      {initials(name)}
    </span>
  );
});

export function AvatarStack({ names, max = 3 }: { names: string[]; max?: number }) {
  if (!names.length) return <span className="tm-emptyav" title="Unassigned" aria-label="Unassigned" />;
  return (
    <span className="tm-avs" title={names.join(", ")}>
      {names.slice(0, max).map((name, index) => <Avatar key={name + index} name={name} />)}
      {names.length > max && <span className="tm-muted ml-1 text-[11px]">+{names.length - max}</span>}
    </span>
  );
}

// ---------------------------------------------------------------- dates & progress
export function TimelineChip({ start, end, due, done, color }: {
  start?: string | null; end?: string | null; due?: string | null; done: boolean; color: string;
}) {
  if (start && end) return <span className="tm-tline" style={{ ["--c" as string]: color }}>{shortDate(start)} – {shortDate(end)}</span>;
  const date = due || end || start;
  if (!date) return <span className="tm-muted">—</span>;
  const late = isOverdue(date, done);
  return (
    <span className="tm-tline" title={late ? "Overdue" : undefined} style={{ ["--c" as string]: late ? DATE_LATE : DATE_OK }}>
      {shortDate(date)}
    </span>
  );
}

export function StepsProgress({ done, total }: { done: number; total: number }) {
  if (!total) return <span className="tm-muted">—</span>;
  return (
    <span className="tm-prog" title={`${done} of ${total} subtasks done`}>
      <span className="tm-bar"><span style={{ width: `${percent(done, total)}%` }} /></span>{done}/{total}
    </span>
  );
}

export function TagChips({ tags, max = 2 }: { tags: string[]; max?: number }) {
  if (!tags.length) return <span className="tm-muted">—</span>;
  return (
    <span className="inline-flex max-w-full items-center gap-1 overflow-hidden" title={tags.join(", ")}>
      {tags.slice(0, max).map((tag) => <span key={tag} className="tm-tag">{tag}</span>)}
      {tags.length > max && <span className="tm-muted text-[11px]">+{tags.length - max}</span>}
    </span>
  );
}

// ---------------------------------------------------------------- controls
export function ViewSwitch<T extends string>({ value, options, onChange, label, mini = false }: {
  value: T; options: { key: T; label: string; icon: ReactNode }[]; onChange: (key: T) => void; label: string; mini?: boolean;
}) {
  return (
    <div role="tablist" aria-label={label} className={`tm-seg ${mini ? "mini" : ""}`}>
      {options.map((option) => (
        <button key={option.key} type="button" role="tab" aria-selected={value === option.key}
          className={value === option.key ? "on" : ""} onClick={() => onChange(option.key)}>
          {option.icon}{option.label}
        </button>
      ))}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="tm-search">
      <Search size={15} aria-hidden />
      <span className="sr-only">{placeholder}</span>
      <input type="search" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </label>
  );
}

/** A pill (or any trigger) that opens a short list of choices. */
export function ChoiceMenu<T extends string>({ value, options, render, onPick, disabled, disabledHint, label, footer, caret = true }: {
  value: T; options: readonly T[]; render: (option: T) => ReactNode; onPick: (option: T) => void;
  disabled?: boolean; disabledHint?: string; label: string;
  /** false: the pill itself is the button (priority, level, status), no arrow beside it. */
  caret?: boolean;
  /** One action under the choices, e.g. "Edit statuses". */
  footer?: { label: string; onSelect: () => void };
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  return (
    <>
      <button ref={anchor} type="button" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={label}
        title={disabled ? disabledHint : label}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className={`inline-flex cursor-pointer items-center gap-1 rounded-md disabled:cursor-not-allowed ${caret ? "" : "tm-pillbtn-clean"}`}>
        {render(value)}
        {!disabled && caret && <ChevronDown size={13} className="tm-muted" aria-hidden />}
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={210} onClose={close} className="tm-e tm-menu">
          <div role="listbox" aria-label={label}>
            {options.map((option) => (
              <button key={option} type="button" role="option" aria-selected={option === value}
                onClick={(e) => { e.stopPropagation(); close(); if (option !== value) onPick(option); }}>
                <span className="flex-1">{render(option)}</span>{option === value && <Check size={14} aria-hidden />}
              </button>
            ))}
          </div>
          {footer && (
            <div className="tm-menu-foot">
              <button type="button" onClick={(e) => { e.stopPropagation(); close(); footer.onSelect(); }}>
                <Pencil size={14} aria-hidden /><span className="flex-1">{footer.label}</span>
              </button>
            </div>
          )}
        </AnchoredPopover>
      )}
    </>
  );
}

/** Pick who a task is assigned to, from the people already on the board; searchable when the list is long.
 *  With `multiple`, each click adds or removes a person and the menu stays open ("Anand, Raja"). */
export function PersonMenu({ value, people, onPick, disabled, compact = false, multiple = false }: { value: string | null; people: string[]; onPick: (name: string) => void; disabled?: boolean; compact?: boolean; multiple?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [listMax, setListMax] = useState(280);
  const close = useCallback(() => { setOpen(false); setQ(""); }, []);
  // The popover is placed after mount, so focus the search box on the next frame.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => search.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEscapeLayer(close, open);
  const names = peopleOfValue(value);
  const shown = people.filter((name) => name.toLowerCase().includes(q.trim().toLowerCase()));
  const pick = (name: string) => {
    if (multiple && name) {
      const next = names.includes(name) ? names.filter((n) => n !== name) : [...names, name];
      onPick(next.join(", "));
      return;
    }
    close();
    if (name !== (value ?? "")) onPick(name);
  };
  if (disabled) return names.length
    ? <span className="tm-person" title={names.join(", ")}><AvatarStack names={names} max={compact ? 2 : 3} /><span className="truncate">{compact ? `${names[0].split(" ")[0]}${names.length > 1 ? ` +${names.length - 1}` : ""}` : names.join(", ")}</span></span>
    : <span className="tm-muted">—</span>;
  return (
    <>
      <button ref={anchor} type="button" aria-haspopup="listbox" aria-expanded={open} aria-label="Assignee" title="Change assignee"
        onClick={(e) => {
          e.stopPropagation();
          // Size the list to the room below the cell so the menu opens downward.
          // Room left after the search box and unassign row (~44px each).
          const room = window.innerHeight - (anchor.current?.getBoundingClientRect().bottom ?? 0) - 64 - 88;
          setListMax(Math.max(120, Math.min(280, room)));
          setOpen((v) => !v);
        }} className="tm-person tm-pick">
        {names.length
          ? <><AvatarStack names={names} max={compact ? 2 : 3} /><span className="truncate">{compact ? `${names[0].split(" ")[0]}${names.length > 1 ? ` +${names.length - 1}` : ""}` : names.join(", ")}</span></>
          : <span className="tm-muted inline-flex items-center gap-1">{compact && <User size={13} aria-hidden />}Assign</span>}
        <ChevronDown size={13} className="tm-muted shrink-0" aria-hidden />
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={240} onClose={close} className="tm-e tm-menu">
          <div onClick={(e) => e.stopPropagation()}>
            {people.length > 6 && (
              <input ref={search} data-esc-local autoComplete="off" className="tm-menu-search" placeholder="Search people…" aria-label="Search people"
                value={q} onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) pick(shown[0]); if (e.key === "Escape") { e.nativeEvent.stopPropagation(); close(); } }} />
            )}
            {names.length > 0 && <button type="button" onClick={() => pick("")} className="tm-menu-unassign"><UserMinus size={14} aria-hidden />{multiple && names.length > 1 ? "Remove everyone" : "Unassign"}</button>}
            <div role="listbox" aria-label="Assignee" aria-multiselectable={multiple || undefined} className="tm-menu-list" style={{ maxHeight: listMax }}>
              {shown.map((name) => (
                <button key={name} type="button" role="option" aria-selected={names.includes(name)} onClick={() => pick(name)}>
                  <Avatar name={name} /><span className="flex-1 truncate">{name}</span>{names.includes(name) && <Check size={14} aria-hidden />}
                </button>
              ))}
              {!shown.length && <p className="tm-muted px-2.5 py-2 text-xs">No one matches.</p>}
            </div>
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

export function PrioritySelect({ value, onPick, disabled }: { value: string | null; onPick: (p: PriorityLevel) => void; disabled?: boolean }) {
  return (
    <ChoiceMenu label="Priority" value={priorityLevel(value)} options={PRIORITY_LEVELS} onPick={onPick} disabled={disabled}
      disabledHint="Only admins and managers can change priority" render={(p) => <PriorityFlag value={p} />} />
  );
}

export const STEP_STATUS_OPTIONS: readonly StepStatus[] = ["Open", "Working on it", "Stuck", "Done"];
export const TASK_STATUS_OPTIONS = STATUS_OPTIONS;

// ---------------------------------------------------------------- notices
export type Notice = { id: number; text: string; tone: "ok" | "error"; action?: { label: string; run: () => void } };

/** One toast at a time, bottom centre; errors stay a little longer. */
export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback((text: string, tone: Notice["tone"] = "ok", action?: Notice["action"]) => {
    window.clearTimeout(timer.current);
    setNotice({ id: Date.now(), text, tone, action });
    timer.current = window.setTimeout(() => setNotice(null), tone === "error" ? 6000 : action ? 5000 : 2500);
  }, []);
  const dismiss = useCallback(() => setNotice(null), []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { notice, show, dismiss };
}

export function NoticeToast({ notice, onDismiss }: { notice: Notice | null; onDismiss: () => void }) {
  if (!notice) return null;
  return (
    <div role={notice.tone === "error" ? "alert" : "status"} aria-live="polite" className={`tm-e tm-toast ${notice.tone === "error" ? "error" : ""}`}>
      <span>{notice.text}</span>
      {notice.action && <button type="button" onClick={() => { notice.action?.run(); onDismiss(); }}>{notice.action.label}</button>}
      <button type="button" aria-label="Dismiss" onClick={onDismiss}><X size={14} /></button>
    </div>
  );
}

export type SaveStateValue = "idle" | "saving" | "saved" | "error";

export function SaveState({ state }: { state: SaveStateValue }) {
  if (state === "idle") return null;
  const text = state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Couldn't save";
  const color = state === "error" ? "#E5484D" : state === "saved" ? "#00B884" : undefined;
  return <span aria-live="polite" className="tm-muted text-[12px]" style={color ? { color } : undefined}>{text}</span>;
}
