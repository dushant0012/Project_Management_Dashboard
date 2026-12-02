/*
 * Checklist subtasks on a Board card and under a Sheet row: the Task Template's subtask pieces
 * (StepAdder, SubtaskChip, the tm-ksub / tm-steprow rows) for pages whose subtasks are a plain
 * list of { id, text, done } — audit checks, health items, onboarding people — not full tasks.
 * The page owns saving: every change hands back the whole next list, as those servers store it.
 */
import { useCallback, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { Check, ChevronDown, ChevronRight, CirclePlus, Plus, X } from "lucide-react";
import { InlineRename } from "../../task_management/popup/parts";
import { StepsProgress, SubtaskIcon } from "../../task_management/ui";
import { newClientId, type ChecklistItem } from "../../task_management/model";
import { StepAdder } from "./steps";

export type { ChecklistItem };
/** The most subtasks one item keeps (the servers refuse more). */
export const MAX_SUBTASKS = 100;
const MAX_TEXT = 500;
export const nameKey = (name: string) => name.trim().toLowerCase().replaceAll(/\s+/g, " ");

export function duplicateSubtaskMessage(next: ChecklistItem[], previous: ChecklistItem[]): string | null {
  const counts = new Map<string, number>();
  const existing = new Map<string, number>();
  for (const item of previous) {
    const name = nameKey(item.text);
    existing.set(name, (existing.get(name) ?? 0) + 1);
  }
  for (const item of next) {
    const name = nameKey(item.text);
    const count = (counts.get(name) ?? 0) + 1;
    if (count > 1 && count > (existing.get(name) ?? 0)) {
      return `A subtask named "${item.text}" already exists on this check.`;
    }
    counts.set(name, count);
  }
  return null;
}

// Clicks, drags and keys inside the subtasks stay there: the card or row around them opens,
// drags, or reacts to Enter / Space on its own.
const keep = (e: SyntheticEvent) => e.stopPropagation();

type Removed = { sub: ChecklistItem; index: number };
/** The next whole list after one change, and what a deletion needs to be undone. */
export const checklist = {
  add: (list: ChecklistItem[], text: string): ChecklistItem[] => [...list, { id: newClientId("s"), text, done: false }],
  toggle: (list: ChecklistItem[], id: string) => list.map((x) => (x.id === id ? { ...x, done: !x.done } : x)),
  rename: (list: ChecklistItem[], id: string, text: string) => list.map((x) => (x.id === id ? { ...x, text } : x)),
  remove: (list: ChecklistItem[], id: string) => list.filter((x) => x.id !== id),
  /** The subtask a change deleted, if it deleted one. */
  removed: (before: ChecklistItem[], next: ChecklistItem[]): Removed | null => {
    const index = before.findIndex((x) => !next.some((y) => y.id === x.id));
    return index < 0 ? null : { sub: before[index], index };
  },
  /** Puts a deleted subtask back where it was, unless it is back already. */
  restore: (list: ChecklistItem[], { sub, index }: Removed) =>
    list.some((x) => x.id === sub.id) ? list : [...list.slice(0, index), sub, ...list.slice(index)],
};

const messageOf = (error: unknown) => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail;
  return typeof detail === "string" ? detail : error instanceof Error ? error.message : "Couldn't save the subtasks";
};

/** Saving a page's subtask lists (item key -> list) through the page's own request for one item.
 *  A change shows at once; one item's saves go one at a time, in order, so quick ticks can't land
 *  out of order; the item shows what was typed until a server read that began after its last save
 *  arrives (readAt: when the shown server copy was requested, undefined while one is on its way).
 *  change() resolves to null, or to why the save failed (the item then shows the server's list). */
export function useSubtaskSaving(server: Record<string, ChecklistItem[]> | undefined, readAt: number | undefined,
  save: (key: string, next: ChecklistItem[], previous: ChecklistItem[]) => Promise<unknown>) {
  const [local, setLocal] = useState<Record<string, { list: ChecklistItem[]; doneAt: number }>>({});
  const queues = useRef(new Map<string, Promise<string | null>>());
  const send = useRef(save);
  send.current = save;
  const lists = useMemo(() => {
    const out: Record<string, ChecklistItem[]> = { ...server };
    for (const [key, entry] of Object.entries(local)) if (!entry.doneAt || !readAt || readAt <= entry.doneAt) out[key] = entry.list;
    return out;
  }, [server, local, readAt]);
  const current = useRef(lists);
  current.current = lists;
  const change = useCallback((key: string, next: ChecklistItem[]) => {
    const previous = current.current[key] ?? [];
    const duplicate = duplicateSubtaskMessage(next, previous);
    if (duplicate) return Promise.resolve(duplicate);
    current.current = { ...current.current, [key]: next };
    setLocal((prev) => ({ ...prev, [key]: { list: next, doneAt: 0 } }));
    const last = () => queues.current.get(key) === job;
    const job: Promise<string | null> = (queues.current.get(key) ?? Promise.resolve(null)).then(() => send.current(key, next, previous)).then(
      () => { if (last()) setLocal((prev) => ({ ...prev, [key]: { list: next, doneAt: Date.now() } })); return null; },
      (error) => {
        if (last()) setLocal((prev) => { const rest = { ...prev }; delete rest[key]; return rest; });
        return messageOf(error);
      });
    queues.current.set(key, job);
    return job;
  }, []);
  return { lists, change };
}

/** One subtask: tick it, click its name to rename it, × (on hover) to delete it. */
export function SubtaskLine({ list, sub, canEdit, onChange }: {
  list: ChecklistItem[]; sub: ChecklistItem; canEdit: boolean; onChange: (next: ChecklistItem[]) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <span className="tm-tname sub tm-stepname" onClick={keep} onPointerDown={keep} onKeyDown={keep}>
      <button type="button" className={`tm-circ ${sub.done ? "done" : ""}`} disabled={!canEdit}
        aria-label={sub.done ? `Mark ${sub.text} not done` : `Mark ${sub.text} done`} onClick={() => onChange(checklist.toggle(list, sub.id))}>
        {sub.done && <Check size={10} strokeWidth={3} />}
      </button>
      {renaming
        ? <InlineRename value={sub.text} max={MAX_TEXT} placeholder="Subtask name" onCancel={() => setRenaming(false)}
            onSave={(text) => { setRenaming(false); onChange(checklist.rename(list, sub.id, text)); }} />
        : <button type="button" className={`tm-tt tm-steptitle ${sub.done ? "tm-struck" : ""}`} disabled={!canEdit}
            title={canEdit ? "Click to rename" : sub.text} onClick={() => setRenaming(true)}>{sub.text}</button>}
      {canEdit && !renaming && (
        <button type="button" className="tm-ibtn sm tm-stepopen" aria-label={`Delete subtask ${sub.text}`} title="Delete subtask"
          onClick={() => onChange(checklist.remove(list, sub.id))}><X size={13} /></button>
      )}
    </span>
  );
}

/** "Add subtask, then Enter" under a list; nothing once the item is full or for viewers.
 *  onDismiss: clicked away from it empty (or Escape), so a Sheet row opened just to add can fold back. */
export function SubtaskAdder({ list, canEdit, onChange, autoFocus, compact, onDismiss }: {
  list: ChecklistItem[]; canEdit: boolean; onChange: (next: ChecklistItem[]) => void; autoFocus?: boolean; compact?: boolean; onDismiss?: () => void;
}) {
  if (!canEdit) return null;
  if (list.length >= MAX_SUBTASKS) return <span className="tm-stepadd tm-muted">{MAX_SUBTASKS} subtasks is the most one item can have</span>;
  return <StepAdder compact={compact} autoFocus={autoFocus} onDismiss={onDismiss} onAdd={(text) => onChange(checklist.add(list, text))} />;
}

/** "+ New …, then Enter": a new item from just its name, as Task Management's add-row box. Used by a board
 *  column's + (onClose: the box goes away once added) and at the end of a Sheet section (stays, just empties).
 *  onAdd resolves to whether it was added. */
export function NewItemBox({ placeholder, label, onAdd, onClose, autoFocus = true }: {
  placeholder: string; label: string; onAdd: (name: string) => Promise<boolean>; onClose?: () => void; autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const name = text.trim();
    if (!name || busy) return;
    setBusy(true);
    const ok = await onAdd(name);
    setBusy(false);
    if (ok) { setText(""); onClose?.(); }
  };
  return (
    <span className="tm-stepadd compact" onClick={keep} onPointerDown={keep} onKeyDown={keep}>
      <Plus size={13} aria-hidden />
      <input data-esc-local autoFocus={autoFocus} autoComplete="off" value={text} disabled={busy} maxLength={MAX_TEXT} placeholder={placeholder} aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (!text.trim()) onClose?.(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
          if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setText(""); onClose?.(); }
        }} />
    </span>
  );
}

/** ⊕ for a card's top row: starts a subtask (shows on hover, like the card's ⋯). In a card's hover
 *  action bar (tm-kc2-acts) pass className="tm-kact", as Task Management's cards do. */
export function AddSubtaskButton({ name, count, onClick, className = "tm-ibtn sm tm-rowmenu" }: { name: string; count: number; onClick: () => void; className?: string }) {
  const full = count >= MAX_SUBTASKS;
  return (
    <button type="button" className={className} disabled={full} aria-label={`Add a subtask to ${name}`}
      title={full ? `${MAX_SUBTASKS} subtasks is the most one item can have` : "Add subtask"}
      onPointerDown={keep} onKeyDown={keep} onClick={(e) => { e.stopPropagation(); onClick(); }}><CirclePlus size={14} /></button>
  );
}

/** A Board card's subtasks, as on Task Management's cards: "▸ N subtasks  2/5" opens the list
 *  (tick, rename, delete, add more), and ⊕ (adding) opens "Subtask name, then Enter". */
export function CardSubtasks({ list, canEdit, onChange, adding, onAdding }: {
  list: ChecklistItem[]; canEdit: boolean; onChange: (next: ChecklistItem[]) => void; adding: boolean; onAdding: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const tooLong = text.trim().length > MAX_TEXT;
  const add = () => {
    const value = text.trim();
    if (!value || tooLong || list.length >= MAX_SUBTASKS) return;
    onChange(checklist.add(list, value));
    setText("");
    onAdding(false);
  };
  return (
    <>
      {list.length > 0 && (
        <button type="button" className="tm-ksubs" aria-expanded={open} onPointerDown={keep} onKeyDown={keep}
          onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>
          {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
          <SubtaskIcon size={13} />{list.length} {list.length === 1 ? "subtask" : "subtasks"}
          <span className="flex-1" />
          <StepsProgress done={list.filter((x) => x.done).length} total={list.length} />
        </button>
      )}
      {open && list.length > 0 && (
        <div className="tm-ksublist" onClick={keep} onPointerDown={keep} onKeyDown={keep}>
          {list.map((sub) => <div key={sub.id} className="tm-ksub tm-ksub-edit"><SubtaskLine list={list} sub={sub} canEdit={canEdit} onChange={onChange} /></div>)}
          <SubtaskAdder compact list={list} canEdit={canEdit} onChange={onChange} />
        </div>
      )}
      {adding && canEdit && (
        <div className="tm-kstepadd" onClick={keep} onPointerDown={keep} onKeyDown={keep}>
          <input data-esc-local autoFocus value={text} placeholder="Subtask name, then Enter" aria-label="New subtask name" aria-invalid={tooLong}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => { if (!text.trim()) onAdding(false); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setText(""); onAdding(false); }
            }} />
          {tooLong && <span role="alert" className="tm-fielderr">Too long: {text.trim().length} characters. Keep it to {MAX_TEXT} or fewer.</span>}
        </div>
      )}
    </>
  );
}
