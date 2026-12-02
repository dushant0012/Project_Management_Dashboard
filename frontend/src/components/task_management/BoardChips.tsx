/*
 * The small pickers on a board card, after ClickUp's: a due-date chip with quick
 * picks and a calendar, a tag chip with search / add, and the inline "Add task"
 * card (name, assignee, due date, priority). Everything saves to the real task.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { Calendar, Check, CheckSquare, Flag, Plus, Tag, Trash2, User, X } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { useEscapeLayer } from "./escape";
import { ColorSwatches } from "./BoardIcons";
import { shortDate } from "./model";
import { CLEAR_PRIORITY, ChoiceMenu, GroupLabel, PRIORITY_CHOICES, PRIORITY_COLOR, PersonMenu, PriorityFlag, priorityChoice, priorityValue } from "./ui";
import { PRIORITY_LEVELS } from "../designer/pipelineShared";

/** Priority chip: one clean pill, coloured flag + label (ClickUp's look); menu of the four levels. */
export function PriorityChip({ value, disabled, onPick }: { value: string | null; disabled?: boolean; onPick: (p: string) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  const level = priorityChoice(value);
  return (
    <>
      <button ref={anchor} type="button" className="tm-kchip tm-kprio" disabled={disabled} style={{ ["--c" as string]: level === CLEAR_PRIORITY ? "rgb(var(--text3))" : PRIORITY_COLOR[level as keyof typeof PRIORITY_COLOR] }}
        aria-haspopup="listbox" aria-expanded={open} aria-label={`Priority: ${level}`} title={disabled ? `Priority: ${level}` : "Change priority"}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>
        <Flag size={13} style={level === CLEAR_PRIORITY ? { fill: "none" } : undefined} aria-hidden />{level === CLEAR_PRIORITY ? null : level}
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={190} onClose={close} className="tm-e tm-menu">
          <div role="listbox" aria-label="Priority" onClick={(e) => e.stopPropagation()}>
            <p className="tm-bellh">Priority</p>
            {PRIORITY_CHOICES.map((p) => (
              <button key={p} type="button" role="option" aria-selected={p === level} onClick={() => { close(); if (p !== level) onPick(priorityValue(p)); }}>
                <span className="flex-1"><PriorityFlag value={p} /></span>{p === level && <Check size={14} aria-hidden />}
              </button>
            ))}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

/** Bar shown while cards are selected (column ⋯ → Select all): change them all at once. */
export function BoardBulkBar({ count, people, statuses, canStatus, canPriority, canEdit, onStatus, onPriority, onAssignee, onDelete, onClear }: {
  count: number; people: string[]; statuses: { label: string; value: string }[]; canStatus: boolean; canPriority: boolean; canEdit: boolean;
  onStatus: (status: string) => void; onPriority: (p: string) => void; onAssignee: (name: string) => void; onDelete: () => void; onClear: () => void;
}) {
  return (
    <div className="tm-bulk tm-kbulk" role="toolbar" aria-label="Selected tasks">
      <b><CheckSquare size={15} aria-hidden />{count} selected</b>
      {canStatus && <ChoiceMenu label="Set status" value="" options={["", ...statuses.map((s) => s.value)]} onPick={(v) => { if (v) onStatus(v); }}
        render={(v) => <span className="tm-srcopt">{v ? statuses.find((s) => s.value === v)?.label : "Set status"}</span>} />}
      {canPriority && <ChoiceMenu label="Set priority" value="" options={["", ...PRIORITY_CHOICES]} onPick={(v) => { if (v) onPriority(priorityValue(v)); }}
        render={(v) => (v ? <PriorityFlag value={v} /> : <span className="tm-srcopt">Set priority</span>)} />}
      {canEdit && <span className="tm-bulkowner"><User size={14} aria-hidden /><PersonMenu value={null} people={people} onPick={onAssignee} /></span>}
      {canEdit && <button type="button" className="tm-btn ghost sm" onClick={onDelete}><Trash2 size={14} aria-hidden />Delete</button>}
      <span className="flex-1" />
      <button type="button" className="tm-btn ghost sm" onClick={onClear}><X size={14} aria-hidden />Clear selection</button>
    </div>
  );
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const plusDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const nextMonday = () => { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return iso(d); };
const QUICK = (): [string, string][] => [["Today", plusDays(0)], ["Tomorrow", plusDays(1)], ["Next week", nextMonday()], ["In 2 weeks", plusDays(14)]];
const dayName = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

function usePopover() {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  return { open, setOpen, anchor, close };
}

/** Due date chip: quick picks, a calendar and Clear. Red when overdue. */
export function DueChip({ value, overdue, disabled, onPick }: { value: string | null; overdue: boolean; disabled?: boolean; onPick: (date: string) => void }) {
  const { open, setOpen, anchor, close } = usePopover();
  const pick = (date: string) => { close(); if (date !== (value ?? "")) onPick(date); };
  return (
    <>
      <button ref={anchor} type="button" className={`tm-kchip ${overdue ? "late" : ""}`} disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
        title={value ? `Due ${dayName(value)}${overdue ? " (overdue)" : ""}` : "Set a due date"} aria-label={value ? `Due ${value}` : "Set a due date"}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>
        <Calendar size={13} aria-hidden />{value ? shortDate(value) : null}
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={236} onClose={close} className="tm-e tm-menu tm-datepop">
          <div onClick={(e) => e.stopPropagation()}>
            <p className="tm-bellh">Due date</p>
            {QUICK().map(([label, date]) => (
              <button key={label} type="button" onClick={() => pick(date)}>
                <span className="flex-1">{label}</span><small className="tm-muted">{dayName(date)}</small>{value === date && <Check size={14} aria-hidden />}
              </button>
            ))}
            <label className="tm-datepick">
              <span>Pick a date</span>
              <input type="date" value={value ?? ""} onChange={(e) => { if (e.target.value) pick(e.target.value); }} aria-label="Pick a due date" />
            </label>
            {value && <button type="button" className="tm-muted" onClick={() => pick("")}><X size={14} aria-hidden />Clear date</button>}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

/** Tag chip: tick existing tags or type a new one. Icon only when the task has none. */
export function TagChip({ tags, allTags, disabled, onToggle }: { tags: string[]; allTags: string[]; disabled?: boolean; onToggle: (tag: string, add: boolean) => void }) {
  const { open, setOpen, anchor, close } = usePopover();
  const [q, setQ] = useState("");
  const has = (tag: string) => tags.some((t) => t.toLowerCase() === tag.toLowerCase());
  const options = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of [...tags, ...allTags]) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    const needle = q.trim().toLowerCase();
    return [...seen.values()].filter((t) => t.toLowerCase().includes(needle)).sort((a, b) => a.localeCompare(b));
  }, [tags, allTags, q]);
  const fresh = q.trim();
  const canCreate = fresh.length > 0 && fresh.length <= 40 && !options.some((t) => t.toLowerCase() === fresh.toLowerCase());
  const label = tags.length === 0 ? null : tags.length === 1 ? tags[0] : `${tags.length} tags`;
  return (
    <>
      <button ref={anchor} type="button" className={`tm-kchip ${label ? "" : "icon"}`} disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
        title={tags.length ? tags.join(", ") : "Add tags"} aria-label={tags.length ? `Tags: ${tags.join(", ")}` : "Add tags"}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>
        <Tag size={13} aria-hidden />{label && <span className="truncate">{label}</span>}
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={240} onClose={() => { close(); setQ(""); }} className="tm-e tm-menu">
          <div onClick={(e) => e.stopPropagation()}>
            <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder="Search or add tags…" aria-label="Search or add tags"
              value={q} maxLength={60} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && canCreate) { onToggle(fresh, true); setQ(""); } }} />
            <div className="tm-menu-list" style={{ maxHeight: 220 }}>
              {options.map((tag) => (
                <button key={tag} type="button" role="option" aria-selected={has(tag)} onClick={() => onToggle(tag, !has(tag))}>
                  <span className={`tm-tcb ${has(tag) ? "on" : ""}`}>{has(tag) && <Check size={11} strokeWidth={3} />}</span><span className="flex-1 truncate">{tag}</span>
                </button>
              ))}
              {canCreate && <button type="button" onClick={() => { onToggle(fresh, true); setQ(""); }}><Plus size={14} aria-hidden />Add “{fresh}”</button>}
              {fresh.length > 40 && <p className="tm-fielderr px-2.5 py-1">A tag can be 40 characters at most.</p>}
              {!options.length && !canCreate && fresh.length <= 40 && <p className="tm-muted px-2.5 py-2 text-xs">No tags yet. Type one to add it.</p>}
            </div>
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

export type NewTaskExtras = { assigned_user?: string; due_date?: string; priority?: string };

/** Inline "Add task" card on a column: name + assignee, due date and priority, then Save. */
export function BoardNewTask({ draft, people, onCreate, onDone }: { draft: string; people: string[]; onCreate: (label: string, extras: NewTaskExtras) => void; onDone: () => void }) {
  const [name, setName] = useState(draft);
  const [assignee, setAssignee] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState(CLEAR_PRIORITY);
  const save = () => {
    const label = name.trim();
    if (label) onCreate(label, { assigned_user: assignee || undefined, due_date: due || undefined, priority: priorityValue(priority) });
  };
  return (
    <div className="tm-knew" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <div className="tm-knew-top">
        <input data-esc-local autoFocus autoComplete="off" value={name} maxLength={300} placeholder="Task name" aria-label="New task name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") { e.nativeEvent.stopPropagation(); onDone(); } }} />
        {name.length >= 300 && <span role="alert" className="tm-fielderr">300 characters is the limit.</span>}
        <button type="button" className="tm-btn sm" disabled={!name.trim()} onClick={save}>Save</button>
      </div>
      <div className="tm-knew-row"><User size={14} aria-hidden /><PersonMenu multiple value={assignee || null} people={people} onPick={setAssignee} /></div>
      <label className="tm-knew-row"><Calendar size={14} aria-hidden /><input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" /></label>
      <div className="tm-knew-row"><Flag size={14} aria-hidden />
        <ChoiceMenu label="Priority" value={priority} options={PRIORITY_CHOICES} onPick={setPriority} render={(p) => <PriorityFlag value={p} />} /></div>
      <button type="button" className="tm-link self-start text-xs" onClick={onDone}>Cancel</button>
    </div>
  );
}

/** ClickUp's "+ Add group" at the end of the board: a quiet tile that turns into a name box in place. */
/** A board status column's name, as a button (owner's Loom: "click on this, choose the colour, choose what it says,
 *  and then be able to delete"): the colour applies at once, the name on Enter or when the box closes. */
export function ColumnLabelEditor({ name, color, onRename, onColor, onDelete }: {
  name: string; color: string; onRename?: (name: string) => void; onColor: (color: string) => void; onDelete?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(name);
  const anchor = useRef<HTMLButtonElement>(null);
  const typed = useRef(name);
  typed.current = text;
  const close = useCallback(() => {
    setOpen(false);
    const next = typed.current.trim();
    if (next && next !== name) onRename?.(next);
  }, [name, onRename]);
  const cancel = useCallback(() => setOpen(false), []); // Escape drops a half-typed name
  useEscapeLayer(cancel, open);
  return (
    <>
      <button ref={anchor} type="button" className="tm-klabel" title="Change the name or colour, or delete this column" aria-haspopup="dialog" aria-expanded={open}
        onPointerDown={(e) => e.stopPropagation()} onClick={() => { if (open) { close(); return; } setText(name); setOpen(true); }}>
        <GroupLabel text={name} color={color} />
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={280} onClose={close} className="tm-e tm-menu tm-bi">
          {onRename && <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" value={text} maxLength={40} placeholder="Column name" aria-label="Column name"
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") close(); }} />}
          <ColorSwatches value={color} onPick={onColor} />
          {onDelete && <button type="button" className="danger" onClick={() => { setOpen(false); onDelete(); }}><Trash2 size={14} aria-hidden />Delete column</button>}
        </AnchoredPopover>
      )}
    </>
  );
}

/** "+ Add group": a name and, if wanted, a colour (owner's Loom: "I always want to choose what colour and what it says"). */
export function AddGroupColumn({ onAdd }: { onAdd: (title: string, color?: string) => boolean | Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const close = () => { setOpen(false); setName(""); setColor(undefined); };
  const submit = async () => {
    if (saving) return;
    const title = name.trim();
    if (!title) { close(); return; }
    setSaving(true);
    try { if (await onAdd(title, color)) close(); }
    finally { setSaving(false); }
  };
  if (!open) {
    return <button type="button" className="tm-kaddgroup" onClick={() => setOpen(true)}><span className="tm-kaddgroup-plus" aria-hidden><Plus size={16} /></span>Add list</button>;
  }
  return (
    <div className="tm-kaddgroup on" onPointerDown={(e) => e.stopPropagation()}>
      <input data-esc-local autoFocus autoComplete="off" value={name} maxLength={80} readOnly={saving} placeholder="List name" aria-label="New list name"
        onChange={(e) => setName(e.target.value)} onBlur={() => { if (!name.trim()) close(); }}
        onKeyDown={(e) => { if (e.key === "Enter") void submit(); if (e.key === "Escape") { e.nativeEvent.stopPropagation(); if (!saving) close(); } }} />
      {/* Picking a colour keeps the typing box focused, so the form never closes under the click. */}
      <div onMouseDown={(e) => e.preventDefault()}><ColorSwatches value={color} onPick={setColor} /></div>
      <div className="tm-kaddgroup-foot">
        <span>Enter to add · Esc to cancel</span>
        <button type="button" className="tm-btn sm" disabled={saving || !name.trim()} onMouseDown={(e) => e.preventDefault()} onClick={() => void submit()}>{saving ? "Adding…" : "Add"}</button>
      </div>
    </div>
  );
}

