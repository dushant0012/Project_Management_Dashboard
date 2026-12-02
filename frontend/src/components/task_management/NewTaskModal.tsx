/*
 * New task, after ClickUp's: where it goes, a name, a description, then status,
 * assignee, due date, priority and tags as chips. Only what this board really stores.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { Calendar, Check, ChevronDown, CircleDot, Flag, Tag, User } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { DueChip, PriorityChip, TagChip } from "./BoardChips";
import { PlacePicker } from "./DuplicateTaskModal";
import { TaskFormDialog } from "./TaskFormDialog";
import { useEscapeLayer } from "./escape";
import { BOARD_PRIORITY, groupTitleFor, type BoardPriority, type BoardFolder, type BoardList, type BoardSpace, type BoardStatus, type BoardTask, type StatusGroup } from "./model";
import { BoardPriorityFlag, CLEAR_PRIORITY, ChoiceMenu, PersonMenu, PriorityFlag } from "./ui";

export type NewTaskFields = { label: string; board_list: string; note: string; status?: BoardStatus; assigned_user: string; due_date: string; priority: string; tags: string[] };
export type AfterCreate = "close" | "open" | "another";

const GROUPS: [StatusGroup, string][] = [["not_started", "Not started"], ["active", "Active"], ["done", "Closed"]];

function StatusChip({ value, statuses, onPick }: { value: BoardStatus; statuses: BoardStatus[]; onPick: (status: BoardStatus) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); setQuery(""); }, []);
  useEscapeLayer(close, open);
  const words = query.trim().toLowerCase();
  return (
    <>
      <button ref={anchor} type="button" className="tm-nt-status" style={{ ["--c" as string]: value.color }} aria-haspopup="listbox" aria-expanded={open} aria-label={`Status: ${value.name}`}
        onClick={() => setOpen((v) => !v)}>{value.name}</button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={230} onClose={close} className="tm-e tm-menu">
          <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder="Search..." aria-label="Search statuses" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div role="listbox" aria-label="Status" className="tm-menu-list">
            {GROUPS.map(([group, title]) => {
              const list = statuses.filter((s) => s.group === group && s.name.toLowerCase().includes(words));
              return list.length > 0 && (
                <div key={group}>
                  <p className="lbl">{title}</p>
                  {list.map((status) => (
                    <button key={status.id} type="button" role="option" aria-selected={status.id === value.id} onClick={() => { onPick(status); close(); }}>
                      <span className="tm-nt-dot" style={{ background: status.color }} aria-hidden /><span className="min-w-0 flex-1 truncate">{status.name}</span>
                      {status.id === value.id && <Check size={14} aria-hidden />}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

export function NewTaskModal({ spaces, folders, lists, tasks, people, allTags, initialList, focusSpaceId, canStatus, statusesOf, prioritiesOf, onCancel, onCreate }: {
  spaces: BoardSpace[]; folders: BoardFolder[]; lists: BoardList[]; tasks: BoardTask[]; people: string[]; allTags: string[];
  initialList: string; focusSpaceId: string | null; canStatus: boolean; statusesOf: (title: string) => BoardStatus[];
  /** The picked board's own priorities; none = the default four. */
  prioritiesOf?: (title: string) => BoardPriority[];
  onCancel: () => void; onCreate: (fields: NewTaskFields, after: AfterCreate) => Promise<boolean>;
}) {
  const [place, setPlace] = useState(initialList);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [statusId, setStatusId] = useState<string | null>(null);
  const [assignee, setAssignee] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const closeMore = useCallback(() => setMore(false), []);
  useEscapeLayer(closeMore, more);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    tasks.forEach((t) => { const key = groupTitleFor(t, lists); map.set(key, (map.get(key) ?? 0) + 1); });
    return map;
  }, [tasks, lists]);
  const statuses = statusesOf(place);
  const boardPriorities = prioritiesOf?.(place) ?? [];
  // A board priority chosen on one board means nothing on another: picking a new board clears it.
  const pickedOwn = boardPriorities.find((p) => BOARD_PRIORITY + p.id === priority);
  const priorityValue = priority.startsWith(BOARD_PRIORITY) && !pickedOwn ? "" : priority;
  const picked = statuses.find((s) => s.id === statusId);
  const today = new Date().toISOString().slice(0, 10);

  const submit = async (after: AfterCreate) => {
    const label = name.trim();
    if (!label || busy) return;
    setMore(false);
    setBusy(true);
    const ok = await onCreate({ label, board_list: place, note: note.trim(), status: picked, assigned_user: assignee, due_date: due, priority: priorityValue, tags }, after);
    setBusy(false);
    if (!ok) return;
    if (after !== "another") { onCancel(); return; }
    setName(""); setNote(""); setStatusId(null); setAssignee(""); setDue(""); setPriority(""); setTags([]);
    nameRef.current?.focus();
  };

  return (
    <TaskFormDialog title="New task" onClose={onCancel} onSubmit={() => void submit("close")} actions={<>
      <small className="tm-muted">Press Enter in the name to create</small>
      <div className="tm-nt-split">
        <button type="submit" className="tm-btn" disabled={!name.trim() || busy}>{busy ? "Creating…" : "Create Task"}</button>
        <button ref={moreRef} type="button" className="tm-btn" disabled={!name.trim() || busy} aria-label="More ways to create" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((v) => !v)}><ChevronDown size={15} aria-hidden /></button>
      </div>
      {more && (
        <AnchoredPopover anchorRef={moreRef} width={220} onClose={closeMore} className="tm-e tm-menu">
          <div role="menu" aria-label="More ways to create">
            <button type="button" role="menuitem" onClick={() => void submit("open")}>Create and open</button>
            <button type="button" role="menuitem" onClick={() => void submit("another")}>Create and start another</button>
          </div>
        </AnchoredPopover>
      )}
    </>}>
      <div className="tm-nt-place">
        <span>Add to</span>
        <PlacePicker value={place} spaces={spaces} folders={folders} lists={lists} counts={counts} focusSpaceId={focusSpaceId}
          onPick={(next) => { setPlace(next); setStatusId(null); }} />
      </div>
      <div className="tm-nt-main">
        <input ref={nameRef} data-dialog-focus autoComplete="off" className="tm-nt-name" placeholder="Task name" aria-label="Task name" maxLength={300} value={name} onChange={(e) => setName(e.target.value)} />
        {name.length >= 300 && <p role="alert" className="tm-fielderr px-3.5 py-1">You've reached the 300-character limit for a task name.</p>}
        <textarea className="tm-nt-note" rows={3} placeholder="Add a description (optional)" aria-label="Description" maxLength={20000} value={note} onChange={(e) => setNote(e.target.value)} />
        {note.length >= 20000 && <p role="alert" className="tm-fielderr px-3.5 py-1">You've reached the 20,000-character limit for the description.</p>}
      </div>
      <div className="tm-nt-props">
        {canStatus && statuses.length > 0 && <div><span><CircleDot size={14} aria-hidden />Status</span><StatusChip value={picked ?? statuses[0]} statuses={statuses} onPick={(s) => setStatusId(s.id)} /></div>}
        <div><span><User size={14} aria-hidden />Assignee</span><span className="tm-kchip person"><PersonMenu multiple compact value={assignee || null} people={people} onPick={setAssignee} /></span></div>
        <div><span><Calendar size={14} aria-hidden />Due date</span><DueChip value={due || null} overdue={Boolean(due) && due < today} onPick={setDue} /></div>
        <div><span><Flag size={14} aria-hidden />Priority</span>{boardPriorities.length
          ? <ChoiceMenu label="Priority" value={priorityValue || CLEAR_PRIORITY} options={[...boardPriorities.map((p) => BOARD_PRIORITY + p.id), CLEAR_PRIORITY]}
              onPick={(v) => setPriority(v === CLEAR_PRIORITY ? "" : v)}
              render={(v) => { const p = boardPriorities.find((x) => BOARD_PRIORITY + x.id === v); return p ? <BoardPriorityFlag priority={p} /> : <PriorityFlag value={v} />; }} />
          : <PriorityChip value={priority} onPick={setPriority} />}</div>
        <div><span><Tag size={14} aria-hidden />Tags</span><TagChip tags={tags} allTags={allTags} onToggle={(tag, add) => setTags((prev) => (add ? [...prev, tag] : prev.filter((t) => t !== tag)))} /></div>
      </div>
    </TaskFormDialog>
  );
}
