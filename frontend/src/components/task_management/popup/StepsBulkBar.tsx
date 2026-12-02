/*
 * The bar that floats over the Subtasks tab once subtasks are ticked, after ClickUp's.
 * Every action goes out as one request, so the whole selection changes together.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Calendar, Check, CircleDot, Copy, Flag, Plus, Tag, Trash2, User, UserMinus, X } from "lucide-react";
import { AnchoredPopover } from "../../ui/AnchoredPopover";
import { useEscapeLayer } from "../escape";
import { PRIORITY_CHOICES, PriorityFlag, STEP_STATUS_OPTIONS, StatusPill, priorityValue } from "../ui";
import type { Step } from "../model";

export type BulkFields = Partial<Pick<Step, "status" | "priority" | "assignee" | "start_date" | "due_date">>;

function BarMenu({ icon, label, width = 220, children }: { icon: ReactNode; label: string; width?: number; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  return (
    <>
      <button ref={anchor} type="button" className={open ? "on" : ""} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{icon}{label}</button>
      {open && <AnchoredPopover anchorRef={anchor} width={width} onClose={close} className="tm-e tm-menu"><div role="menu" aria-label={label}>{children(close)}</div></AnchoredPopover>}
    </>
  );
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };

function DatesMenu({ onApply, close }: { onApply: (fields: BulkFields) => void; close: () => void }) {
  const [start, setStart] = useState("");
  const [due, setDue] = useState("");
  const late = Boolean(start && due && due < start);
  const quick = (date: string) => { close(); onApply({ due_date: date }); };
  return (
    <>
      <p className="tm-bellh">Due date</p>
      <button type="button" role="menuitem" onClick={() => quick(inDays(0))}>Today</button>
      <button type="button" role="menuitem" onClick={() => quick(inDays(1))}>Tomorrow</button>
      <button type="button" role="menuitem" onClick={() => quick(inDays(7))}>In a week</button>
      <div className="sep" role="separator" />
      <label className="tm-sbulk-date">Start<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      <label className="tm-sbulk-date">Due<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      {late && <p role="alert" className="tm-fielderr px-2.5">Due date is before the start date.</p>}
      <button type="button" role="menuitem" className="tm-sbulk-apply" disabled={(!start && !due) || late}
        onClick={() => { close(); onApply({ ...(start ? { start_date: start } : {}), ...(due ? { due_date: due } : {}) }); }}><Check size={14} aria-hidden />Apply dates</button>
      <button type="button" role="menuitem" className="tm-muted" onClick={() => { close(); onApply({ start_date: "", due_date: "" }); }}><X size={14} aria-hidden />Clear dates</button>
    </>
  );
}

function PeopleMenu({ people, onPick }: { people: string[]; onPick: (name: string) => void }) {
  const [query, setQuery] = useState("");
  const shown = people.filter((name) => name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder="Search people…" aria-label="Search people" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="tm-menu-list">
        {shown.map((name) => <button key={name} type="button" role="menuitem" onClick={() => onPick(name)}><span className="min-w-0 flex-1 truncate">{name}</span></button>)}
        {!shown.length && <p className="tm-muted px-2.5 py-1.5 text-xs">No match</p>}
      </div>
      <div className="sep" role="separator" />
      <button type="button" role="menuitem" className="tm-menu-unassign" onClick={() => onPick("")}><UserMinus size={14} aria-hidden />Unassign</button>
    </>
  );
}

function TagsMenu({ tags, onAdd }: { tags: string[]; onAdd: (tag: string) => void }) {
  const [text, setText] = useState("");
  const value = text.trim();
  const shown = tags.filter((tag) => tag.toLowerCase().includes(value.toLowerCase()));
  const isNew = value && !tags.some((tag) => tag.toLowerCase() === value.toLowerCase());
  return (
    <>
      <input data-esc-local autoFocus autoComplete="off" maxLength={40} className="tm-menu-search" placeholder="Search or add a tag…" aria-label="Tag" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && value) { e.preventDefault(); onAdd(value); } }} />
      <div className="tm-menu-list">
        {shown.map((tag) => <button key={tag} type="button" role="menuitem" onClick={() => onAdd(tag)}><Tag size={14} aria-hidden />{tag}</button>)}
        {isNew && <button type="button" role="menuitem" onClick={() => onAdd(value)}><Plus size={14} aria-hidden />Add “{value}”</button>}
        {!shown.length && !isNew && <p className="tm-muted px-2.5 py-1.5 text-xs">Type a tag name</p>}
      </div>
    </>
  );
}

export function StepsBulkBar({ count, people, tags, onFields, onTag, onCopy, onDelete, onClear }: {
  count: number; people: string[]; tags: string[]; onFields: (fields: BulkFields) => void; onTag: (tag: string) => void; onCopy: () => void; onDelete: () => void; onClear: () => void;
}) {
  return (
    <div className="tm-sbulk" role="toolbar" aria-label="Selected subtasks">
      <span className="tm-sbulk-count">{count} {count === 1 ? "Subtask" : "Subtasks"} selected
        <button type="button" aria-label="Clear selection" title="Clear selection" onClick={onClear}><X size={14} /></button></span>
      <BarMenu icon={<CircleDot size={15} aria-hidden />} label="Status">{(close) => STEP_STATUS_OPTIONS.map((status) => (
        <button key={status} type="button" role="menuitem" onClick={() => { close(); onFields({ status }); }}><StatusPill level={status} /></button>))}</BarMenu>
      <BarMenu icon={<User size={15} aria-hidden />} label="Assignees" width={250}>{(close) => <PeopleMenu people={people} onPick={(assignee) => { close(); onFields({ assignee }); }} />}</BarMenu>
      <BarMenu icon={<Calendar size={15} aria-hidden />} label="Dates" width={240}>{(close) => <DatesMenu close={close} onApply={onFields} />}</BarMenu>
      <BarMenu icon={<Flag size={15} aria-hidden />} label="Priority">{(close) => PRIORITY_CHOICES.map((p) => (
        <button key={p} type="button" role="menuitem" onClick={() => { close(); onFields({ priority: priorityValue(p) }); }}><PriorityFlag value={p} /></button>))}</BarMenu>
      <BarMenu icon={<Tag size={15} aria-hidden />} label="Tags" width={240}>{(close) => <TagsMenu tags={tags} onAdd={(tag) => { close(); onTag(tag); }} />}</BarMenu>
      <span className="tm-sbulk-sep" aria-hidden />
      <button type="button" onClick={onCopy}><Copy size={15} aria-hidden />Copy</button>
      <button type="button" className="danger" aria-label="Delete selected subtasks" title="Delete" onClick={onDelete}><Trash2 size={15} aria-hidden /></button>
    </div>
  );
}
