/*
 * Duplicate task, after ClickUp's: a name, where it goes (any space, folder or
 * board), and what to copy. The server does the copying, so large files never
 * travel through the browser.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, CheckSquare, ChevronDown, ChevronRight, Folder, Inbox, ListChecks, Search, Sparkles, SlidersHorizontal } from "lucide-react";
import { DuplicateForm } from "./DuplicateForm";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { BoardGlyph } from "./BoardIcons";
import { useEscapeLayer } from "./escape";
import { groupTitleFor, listColor, listName, type BoardFolder, type BoardList, type BoardSpace, type BoardTask } from "./model";
import type { DuplicateOptions } from "../../store/taskManagementApi";

type OptionKey = Exclude<keyof DuplicateOptions, "activity">;
const OPTIONS: { key: OptionKey; label: string }[] = [
  { key: "attachments", label: "Attachments" }, { key: "assignees", label: "Assignees" },
  { key: "checklists", label: "Rules" }, { key: "comments", label: "Comments" },
  { key: "keep_checked", label: "Keep checked items" }, { key: "subtasks", label: "Subtasks" },
  { key: "description", label: "Description" }, { key: "tags", label: "Tags" },
  { key: "due_date", label: "Due date" }, { key: "priority", label: "Priority" },
  { key: "dates", label: "Start & end date" }, { key: "status", label: "Keep task status" },
  { key: "details", label: "Style, content type & image" },
];
const allOn = () => Object.fromEntries(OPTIONS.map((o) => [o.key, true])) as Record<OptionKey, boolean>;

/** Search box and tree of every space, folder and board, like ClickUp's "Browse". */
export function PlacePicker({ value, spaces, folders, lists, counts, onPick, focusSpaceId }: {
  value: string; spaces: BoardSpace[]; folders: BoardFolder[]; lists: BoardList[]; counts: Map<string, number>; onPick: (title: string) => void;
  /** The space you are working in: it comes first, open; the others wait below. */
  focusSpaceId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState<Set<string>>(() => {
    const current = lists.find((l) => l.title === value);
    return new Set([focusSpaceId, current?.space_id, current?.folder_id].filter((id): id is string => Boolean(id)));
  });
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); setQuery(""); }, []);
  useEscapeLayer(close, open);
  const toggle = (id: string) => setUnfolded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const words = query.trim().toLowerCase();
  const matches = (list: BoardList) => !words || listName(list.title).toLowerCase().includes(words);

  const row = (list: BoardList, depth: number) => matches(list) && (
    <button key={list.id} type="button" role="option" aria-selected={list.title === value} style={{ paddingLeft: 10 + depth * 16 }}
      onClick={() => { onPick(list.title); close(); }}>
      <BoardGlyph icon={list.icon} color={listColor(lists, list.title)} size={14} />
      <span className="min-w-0 flex-1 truncate">{listName(list.title)}</span>
      {list.title === value ? <Check size={14} className="tm-dup-tick" aria-hidden /> : <span className="tm-muted text-[12px] tabular-nums">{counts.get(list.title) ?? 0}</span>}
    </button>
  );
  const unspaced = lists.filter((l) => !spaces.some((s) => s.id === l.space_id));
  const shown = (list: BoardList[]) => list.some(matches);
  const focused = !words && spaces.some((s) => s.id === focusSpaceId);
  const ordered = focused ? [...spaces.filter((s) => s.id === focusSpaceId), ...spaces.filter((s) => s.id !== focusSpaceId)] : spaces;
  const home = spaces.find((s) => s.id === lists.find((l) => l.title === value)?.space_id);

  return (
    <>
      <button ref={anchor} type="button" className="tm-dup-field" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ListChecks size={15} aria-hidden /><span className="min-w-0 flex-1 truncate text-left">{listName(value)}{home && <small className="tm-muted"> · {home.title}</small>}</span><ChevronDown size={15} aria-hidden />
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={320} onClose={close} className="tm-e tm-menu tm-dup-tree">
          <label className="tm-dup-search"><Search size={14} aria-hidden />
            <input data-esc-local autoFocus autoComplete="off" placeholder="Search..." aria-label="Search boards" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div role="listbox" aria-label="Where to create the task" className="tm-dup-list">
            {!words && <p className="lbl">{focused ? "This space" : "Browse"}</p>}
            {ordered.map((space, position) => {
              const own = lists.filter((l) => l.space_id === space.id);
              if (words && !shown(own)) return null;
              const isOpen = Boolean(words) || unfolded.has(space.id);
              return (
                <div key={space.id}>
                  {focused && position === 1 && <p className="lbl">Other spaces</p>}
                  <button type="button" aria-expanded={isOpen} onClick={() => toggle(space.id)}>
                    <span className="tm-sp-tile" style={{ background: space.color }} aria-hidden>{space.title.trim().charAt(0).toUpperCase()}</span>
                    <span className="min-w-0 flex-1 truncate">{space.title}</span>
                    <ChevronRight size={14} className={`tm-dup-chev ${isOpen ? "open" : ""}`} aria-hidden />
                  </button>
                  {isOpen && <div className="tm-dup-kids">
                    {folders.filter((f) => f.space_id === space.id).map((folder) => {
                      const inside = own.filter((l) => l.folder_id === folder.id);
                      if (words && !shown(inside)) return null;
                      const folderOpen = Boolean(words) || unfolded.has(folder.id);
                      return (
                        <div key={folder.id}>
                          <button type="button" style={{ paddingLeft: 26 }} aria-expanded={folderOpen} onClick={() => toggle(folder.id)}>
                            <Folder size={14} aria-hidden /><span className="min-w-0 flex-1 truncate">{folder.title}</span>
                            <ChevronRight size={14} className={`tm-dup-chev ${folderOpen ? "open" : ""}`} aria-hidden />
                          </button>
                          {folderOpen && <div className="tm-dup-kids">{inside.map((list) => row(list, 2))}</div>}
                        </div>
                      );
                    })}
                    {own.filter((l) => !l.folder_id || !folders.some((f) => f.id === l.folder_id)).map((list) => row(list, 1))}
                  </div>}
                </div>
              );
            })}
            {shown(unspaced) && <>
              <button type="button" aria-expanded={Boolean(words) || unfolded.has("none")} onClick={() => toggle("none")}>
                <Inbox size={14} aria-hidden /><span className="min-w-0 flex-1 truncate">Not in a space</span>
                <ChevronRight size={14} className={`tm-dup-chev ${words || unfolded.has("none") ? "open" : ""}`} aria-hidden />
              </button>
              {(words || unfolded.has("none")) && <div className="tm-dup-kids">{unspaced.map((list) => row(list, 1))}</div>}
            </>}
            {words && !lists.some(matches) && <p className="tm-muted px-2.5 py-2 text-xs">No board found</p>}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

export function DuplicateTaskModal({ task, spaces, folders, lists, tasks, onCancel, onDuplicate }: {
  task: BoardTask; spaces: BoardSpace[]; folders: BoardFolder[]; lists: BoardList[]; tasks: BoardTask[];
  onCancel: () => void; onDuplicate: (label: string, boardList: string, options: DuplicateOptions) => Promise<boolean>;
}) {
  const [name, setName] = useState(task.image_label);
  const [place, setPlace] = useState(() => groupTitleFor(task, lists));
  const [mode, setMode] = useState<"everything" | "customize">("everything");
  // As in ClickUp, customizing starts with everything on except keeping ticks.
  const [picked, setPicked] = useState<Record<OptionKey, boolean>>(() => ({ ...allOn(), keep_checked: false }));
  const [activity, setActivity] = useState(false);
  const [busy, setBusy] = useState(false);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    tasks.forEach((t) => { const title = groupTitleFor(t, lists); map.set(title, (map.get(title) ?? 0) + 1); });
    return map;
  }, [tasks, lists]);
  const anyOn = OPTIONS.some((o) => picked[o.key]);
  const submit = async () => {
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true);
    const ok = await onDuplicate(label, place, { ...(mode === "everything" ? allOn() : picked), activity });
    setBusy(false);
    if (ok) onCancel();
  };

  return (
    <DuplicateForm title="Duplicate task" canSubmit={Boolean(name.trim())} busy={busy} onCancel={onCancel} onSubmit={() => void submit()}>
      <label className="tm-dup-label" htmlFor="tm-dup-name">New task name</label>
      <div className="tm-dup-field">
        <CheckCircle2 size={15} aria-hidden />
        <input id="tm-dup-name" data-dialog-focus autoComplete="off" value={name} maxLength={300} onChange={(e) => setName(e.target.value)} />
      </div>
      {name.length >= 300 && <p role="alert" className="tm-fielderr">You've reached the 300-character limit for a task name.</p>}

      <p className="tm-dup-label">Where should this task be created?</p>
      <PlacePicker value={place} spaces={spaces} folders={folders} lists={lists} counts={counts} onPick={setPlace} />

      <p className="tm-dup-label">What would you like to copy?</p>
      <div className="tm-dup-copy">
        <div className="tm-dup-seg" role="tablist" aria-label="What to copy">
          <button type="button" role="tab" aria-selected={mode === "everything"} className={mode === "everything" ? "on" : ""} onClick={() => setMode("everything")}><Sparkles size={14} aria-hidden />Everything</button>
          <button type="button" role="tab" aria-selected={mode === "customize"} className={mode === "customize" ? "on" : ""} onClick={() => setMode("customize")}><SlidersHorizontal size={14} aria-hidden />Customize</button>
        </div>
        {mode === "everything"
          ? <p className="tm-dup-hint">All comments, fields, and settings will be duplicated exactly as is.</p>
          : <>
            <div className="tm-dup-custom-head">
              <span>Customize what will be duplicated</span>
              <button type="button" className="tm-link" onClick={() => setPicked(anyOn ? (Object.fromEntries(OPTIONS.map((o) => [o.key, false])) as Record<OptionKey, boolean>) : allOn())}>
                {anyOn ? "Unselect all" : "Select all"}<CheckSquare size={14} aria-hidden />
              </button>
            </div>
            <div className="tm-dup-grid">
              {OPTIONS.map((option) => (
                <label key={option.key}>
                  <input type="checkbox" checked={picked[option.key]} disabled={option.key === "keep_checked" && !picked.checklists}
                    onChange={(e) => setPicked((prev) => ({ ...prev, [option.key]: e.target.checked }))} />
                  {option.label}
                </label>
              ))}
            </div>
          </>}
      </div>

      <label className="tm-dup-switch">
        <span><b>Copy the task activity</b><small>Include the full history and activity on the task in the new task.</small></span>
        <input type="checkbox" role="switch" checked={activity} onChange={(e) => setActivity(e.target.checked)} />
        <i aria-hidden />
      </label>
    </DuplicateForm>
  );
}
