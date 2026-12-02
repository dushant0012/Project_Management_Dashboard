/*
 * Task Management's own left panel, after ClickUp's: My Tasks (Assigned to me,
 * Today & Overdue), All tasks, then Spaces — one per team — each opening into its
 * own lists with task counts. On hover a space's tile turns into its fold arrow and
 * ⋯ / + appear. Hidden, the panel leaves a slim icon rail; hovering the rail opens
 * the whole panel as a flyout. Every action goes through the page's real handlers.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { CalendarClock, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, ChevronsLeft, ChevronsRight, EyeOff, Folder, FolderOpen, Layers, LayoutGrid, Link2, Palette, Pencil, Plus, Search, SquareKanban, Star, Trash2, UserCheck, type LucideIcon } from "lucide-react";
import NavSearchModal, { type NavSearchItem } from "../NavSearchModal";
import { RowMenu, type MenuItem } from "./RowMenu";
import { BoardGlyph, BoardIconButton } from "./BoardIcons";
import { InlineRename } from "./popup/parts";
import { listColor, listName, type BoardFolder, type BoardList, type BoardSpace } from "./model";

export type PanelPlace = { kind: "all" } | { kind: "space"; id: string } | { kind: "list"; title: string } | { kind: "mine"; view: "assigned" | "today" };
/** A search result: the place it opens, and the space / folder to unfold so its row shows in the panel. */
type PanelJump = NavSearchItem & { place: PanelPlace; unfold?: string[] };
const jump = (id: string, label: string, crumbs: string[], icon: LucideIcon, place: PanelPlace, unfold?: string[]): PanelJump => ({ id, label, crumbs, icon, place, unfold });
const SEARCH_LABEL = "Search spaces and boards";

// Favorite and hidden spaces are each person's own view of the panel (like ClickUp's).
const FAV_KEY = "tdo.task_management.favSpaces.v1";
const HIDDEN_KEY = "tdo.task_management.hiddenSpaces.v1";
const readIds = (key: string): string[] => { try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
// Each person's own panel width.
const WIDTH_KEY = "tdo.task_management.panelWidth.v1";
const WIDTH_DEFAULT = 248, WIDTH_MIN = 200, WIDTH_MAX = 480;
const fitWidth = (value: number) => Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, value)));
const readWidth = () => { try { const v = Number(localStorage.getItem(WIDTH_KEY)); return v ? fitWidth(v) : WIDTH_DEFAULT; } catch { return WIDTH_DEFAULT; } };
const saveWidth = (value: number) => { try { localStorage.setItem(WIDTH_KEY, String(value)); } catch { /* not remembered */ } };
const SPACE_COLORS = ["#7B68EE", "#F25C62", "#FDAB3D", "#00C875", "#0AA5A0", "#579BFC", "#A25DDC", "#64748B"];
const initial = (text: string) => text.trim().charAt(0).toUpperCase() || "•";

function Row({ icon, lead, label, count, active, onClick, actions, indent = 0, editing, onRename, onCancelRename }: {
  icon?: ReactNode; lead?: ReactNode; label: string; count?: number; active?: boolean; onClick: () => void; actions?: ReactNode; indent?: number;
  editing?: boolean; onRename?: (text: string) => void; onCancelRename?: () => void;
}) {
  return (
    <div className={`tm-sp-row ${active ? "on" : ""}`} style={{ paddingLeft: 6 + indent * 16 }}>
      {lead}
      {editing && onRename && onCancelRename ? (
        <><span className="tm-sp-ic">{icon}</span><InlineRename value={label} onSave={onRename} onCancel={onCancelRename} /></>
      ) : (
        <button type="button" className="tm-sp-main" onClick={onClick} aria-current={active ? "page" : undefined}>
          {icon && <span className="tm-sp-ic">{icon}</span>}
          <span className="tm-sp-label">{label}</span>
          {count !== undefined && <span className="tm-sp-count">{count}</span>}
        </button>
      )}
      {!editing && actions && <span className="tm-sp-acts">{actions}</span>}
    </div>
  );
}

export function SidePanel({ spaces: allSpaces, folders, lists, counts, total, myOpen, myToday, place, canEdit, collapsed, onPlace, onCollapse, onExpand,
  onNewSpace, onRenameSpace, onDeleteSpace, onNewList, onRenameList, onDeleteList, onMoveList, onDropList, onLookList, onNewFolder, onRenameFolder, onDeleteFolder, onColorSpace, onCopyLink }: {
  spaces: BoardSpace[]; folders: BoardFolder[]; lists: BoardList[]; counts: Record<string, number>; total: number; myOpen: number; myToday: number;
  place: PanelPlace; canEdit: boolean; collapsed: boolean; onPlace: (place: PanelPlace) => void; onCollapse: () => void; onExpand: () => void;
  onNewSpace: (title: string) => void; onRenameSpace: (space: BoardSpace, title: string) => void; onDeleteSpace: (space: BoardSpace) => void;
  onNewList: (space: BoardSpace, title: string, folder?: BoardFolder) => void; onRenameList: (list: BoardList, title: string) => void;
  onDeleteList: (list: BoardList) => void; onMoveList: (list: BoardList, space: BoardSpace | null, folder?: BoardFolder | null) => void;
  onDropList: (list: BoardList, to: BoardList, after: boolean) => void;
  onLookList: (list: BoardList, icon: string | null, color: string | null) => void;
  onNewFolder: (space: BoardSpace, title: string) => void; onRenameFolder: (folder: BoardFolder, title: string) => void; onDeleteFolder: (folder: BoardFolder) => void;
  onColorSpace: (space: BoardSpace, color: string) => void; onCopyLink: (space: BoardSpace) => void;
}) {
  const [width, setWidth] = useState(readWidth);
  const changeWidth = (value: number) => { const next = fitWidth(value); setWidth(next); saveWidth(next); };
  // Drag the panel's right edge. The page may be CSS-zoomed, so pointer px are scaled back.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const panelEl = event.currentTarget.previousElementSibling as HTMLElement;
    const zoom = panelEl.getBoundingClientRect().width / panelEl.offsetWidth || 1;
    const startX = event.clientX, startWidth = width;
    let latest = startWidth;
    const move = (e: PointerEvent) => { latest = fitWidth(startWidth + (e.clientX - startX) / zoom); setWidth(latest); };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.classList.remove("tm-resizing");
      saveWidth(latest);
    };
    document.body.classList.add("tm-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const [favs, setFavs] = useState<string[]>(() => readIds(FAV_KEY));
  const [hidden, setHidden] = useState<string[]>(() => readIds(HIDDEN_KEY));
  const [showHidden, setShowHidden] = useState(false);
  const flip = (list: string[], id: string, key: string, set: (v: string[]) => void) => {
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    set(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* not remembered */ }
  };
  // Favorites first, then the rest; hidden ones only when asked for.
  const visibleSpaces = allSpaces.filter((s) => showHidden || !hidden.includes(s.id));
  const spaces = [...visibleSpaces.filter((s) => favs.includes(s.id)), ...visibleSpaces.filter((s) => !favs.includes(s.id))];
  const hiddenCount = allSpaces.filter((s) => hidden.includes(s.id)).length;
  const [open, setOpen] = useState<Record<string, boolean>>({});   // every visit starts with all spaces folded
  const [renaming, setRenaming] = useState<string | null>(null);   // "space:<id>" | "list:<id>" | "folder:<id>"
  const [coloring, setColoring] = useState<string | null>(null);    // space id whose colour row is open
  const [adding, setAdding] = useState<string | null>(null);       // "list:<space>" | "list:<space>:<folder>" | "folder:<space>" | "space"
  const [dragList, setDragList] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);
  // Hidden panel: hovering the rail "peeks" the full panel as a flyout (ClickUp's hover menus).
  const [peek, setPeek] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  useEffect(() => { if (!collapsed) setPeek(false); }, [collapsed]);
  const enter = () => { window.clearTimeout(leaveTimer.current); setPeek(true); };
  // A short grace period so moving from the rail into the flyout (or into one of its menus) doesn't close it.
  const leave = () => { leaveTimer.current = window.setTimeout(() => { if (!document.querySelector(".tm-menu")) setPeek(false); }, 220); };

  const isOpen = (id: string) => open[id] === true;                // spaces and folders start folded
  const anyOpen = Object.values(open).some(Boolean);
  // One button both ways: collapse when anything is open, otherwise expand every space (it looked dead when all started folded: BUG-195).
  const toggleAll = () => setOpen(anyOpen ? {} : Object.fromEntries(spaces.map((s) => [s.id, true])));
  const setFold = (id: string, value: boolean) => setOpen((prev) => ({ ...prev, [id]: value }));
  // A space shows only its own lists (inside its folders, or loose); lists with no space live under All tasks.
  // Groups (Add group) live on their view, so the panel lists only boards; their tasks still count.
  const boards = lists.filter((l) => !l.is_group);
  const listsOf = (space: BoardSpace) => boards.filter((l) => l.space_id === space.id);
  const foldersOf = (space: BoardSpace) => folders.filter((f) => f.space_id === space.id);
  const looseLists = (space: BoardSpace) => listsOf(space).filter((l) => !l.folder_id || !folders.some((f) => f.id === l.folder_id));
  const listsIn = (folder: BoardFolder) => boards.filter((l) => l.folder_id === folder.id);
  const spaceCount = (space: BoardSpace) => lists.filter((l) => l.space_id === space.id).reduce((n, l) => n + (counts[l.title.toLowerCase()] ?? 0), 0);
  const isTodo = (list: BoardList) => list.title.trim().toLowerCase() === "todo";
  // Boards that lost their space (or never had one) stay reachable here, except the original status buckets.
  const BUCKETS = new Set(["todo", "today", "in progress", "done"]);
  const unspaced = boards.filter((l) => !allSpaces.some((s) => s.id === l.space_id) && !BUCKETS.has(l.title.trim().toLowerCase()));
  const go = (next: PanelPlace) => { setPeek(false); onPlace(next); };
  // The header's search, like the other two panels': everything this panel can open, in panel order.
  const [searching, setSearching] = useState(false);
  const openSearch = () => { setPeek(false); setSearching(true); };
  const searchItems = (): PanelJump[] => {
    const board = (list: BoardList, crumbs: string[], unfold?: string[]) => jump(`list:${list.id}`, listName(list.title), crumbs, SquareKanban, { kind: "list", title: list.title }, unfold);
    return [
      jump("mine:assigned", "Assigned to me", ["My Tasks"], UserCheck, { kind: "mine", view: "assigned" }),
      jump("mine:today", "Today & Overdue", ["My Tasks"], CalendarClock, { kind: "mine", view: "today" }),
      jump("all", "All tasks", ["Spaces"], LayoutGrid, { kind: "all" }),
      ...spaces.flatMap((space) => [
        jump(`space:${space.id}`, space.title, ["Spaces"], Layers, { kind: "space", id: space.id }),
        ...foldersOf(space).flatMap((folder) => listsIn(folder).map((list) => board(list, [space.title, folder.title], [space.id, folder.id]))),
        ...looseLists(space).map((list) => board(list, [space.title], [space.id])),
      ]),
      ...unspaced.map((list) => board(list, ["Not in a space"])),
    ];
  };
  const searchModal = searching && (
    <NavSearchModal title={SEARCH_LABEL} items={searchItems()} onClose={() => setSearching(false)}
      onPick={(item) => { item.unfold?.forEach((id) => setFold(id, true)); go(item.place); }} />
  );
  const startList = (space: BoardSpace, folder?: BoardFolder) => {
    setFold(space.id, true);
    if (folder) setFold(folder.id, true);
    setAdding(folder ? `list:${space.id}:${folder.id}` : `list:${space.id}`);
  };

  const spaceMenu = (space: BoardSpace): MenuItem[] => [
    { label: favs.includes(space.id) ? "Remove from favorites" : "Add to favorites", icon: <Star size={14} />, onSelect: () => flip(favs, space.id, FAV_KEY, setFavs) },
    { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => onCopyLink(space) },
    { separator: true as const },
    { heading: "Create new" },
    { label: "Board", icon: <Plus size={14} />, onSelect: () => startList(space) },
    { label: "Folder", icon: <Folder size={14} />, onSelect: () => { setFold(space.id, true); setAdding(`folder:${space.id}`); } },
    { separator: true as const },
    { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(`space:${space.id}`) },
    { label: "Color", icon: <Palette size={14} />, onSelect: () => setColoring(coloring === space.id ? null : space.id) },
    { label: hidden.includes(space.id) ? "Show in sidebar" : "Hide space", icon: <EyeOff size={14} />, hint: "Only for you", onSelect: () => flip(hidden, space.id, HIDDEN_KEY, setHidden) },
    { separator: true as const },
    { label: "Delete space", danger: true, onSelect: () => onDeleteSpace(space) },
  ];
  const listMenu = (list: BoardList): MenuItem[] => [
    ...(isTodo(list) ? [] : [{ label: "Rename", onSelect: () => setRenaming(`list:${list.id}`) }]),
    ...(spaces.length ? [{ heading: "Move to" },
      ...spaces.flatMap((s) => [
        ...(s.id === list.space_id && !list.folder_id ? [] : [{ label: s.title, onSelect: () => onMoveList(list, s, null) }]),
        ...foldersOf(s).filter((f) => f.id !== list.folder_id).map((f) => ({ label: `${s.title} › ${f.title}`, onSelect: () => onMoveList(list, s, f) })),
      ])] : []),
    ...(list.space_id ? [{ label: "Remove from space", onSelect: () => onMoveList(list, null) }] : []),
    ...(isTodo(list) ? [] : [{ separator: true as const }, { label: "Delete board", icon: <Trash2 size={14} />, danger: true, onSelect: () => onDeleteList(list) }]),
  ];

  // Pointer drag, like the Board's cards: a row is mostly a button, and browsers won't start a native drag from one.
  const liftList = (event: ReactPointerEvent<HTMLElement>, list: BoardList) => {
    if (!canEdit || event.button !== 0 || event.pointerType === "touch" || (event.target as HTMLElement).closest(".tm-sp-acts, .tm-bi-btn, input")) return;
    const startX = event.clientX, startY = event.clientY;
    let lifted = false;
    let target: { id: string; after: boolean } | null = null;
    const rowAt = (x: number, y: number) => {
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-list-id]");
      const to = lists.find((l) => l.id === row?.dataset.listId);
      // A board leaves its space only through the menu's "Remove from space".
      if (!row || !to || to.id === list.id || (list.space_id && !to.space_id)) return null;
      const r = row.getBoundingClientRect();
      return { id: to.id, after: y > r.top + r.height / 2 };
    };
    const move = (e: PointerEvent) => {
      if (!lifted) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
        lifted = true;
        document.body.classList.add("tm-dragging");
        setDragList(list.id);
      }
      e.preventDefault();
      target = rowAt(e.clientX, e.clientY);
      setDropAt(target);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", key, true);
      document.body.classList.remove("tm-dragging");
      setDragList(null);
      setDropAt(null);
    };
    const up = () => {
      stop();
      if (!lifted) return;
      // The click that follows a drag must not open the board.
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      const to = target && lists.find((l) => l.id === target?.id);
      if (to && target) onDropList(list, to, target.after);
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && lifted) { e.stopPropagation(); lifted = false; stop(); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", key, true);
  };

  const listRow = (list: BoardList, indent: number) => (
    <div key={list.id} data-list-id={list.id} onPointerDown={(e) => liftList(e, list)}
      className={`tm-sp-item ${dragList === list.id ? "lifted" : ""} ${dropAt?.id === list.id ? (dropAt.after ? "drop-after" : "drop-before") : ""}`}>
    <Row indent={indent} lead={canEdit
      ? <BoardIconButton name={listName(list.title)} icon={list.icon} color={listColor(lists, list.title)} onChange={(icon, color) => onLookList(list, icon, color)} />
      : <span className="tm-bi-btn"><BoardGlyph icon={list.icon} color={listColor(lists, list.title)} /></span>}
      label={listName(list.title)} count={counts[list.title.toLowerCase()] ?? 0}
      active={place.kind === "list" && place.title === list.title} onClick={() => go({ kind: "list", title: list.title })}
      editing={renaming === `list:${list.id}`} onRename={(t) => { setRenaming(null); onRenameList(list, t); }} onCancelRename={() => setRenaming(null)}
      actions={canEdit ? <>
        <RowMenu items={listMenu(list)} label={`${listName(list.title)} list options`} />
        {!isTodo(list) && <button type="button" className="tm-ibtn sm tm-rowmenu" aria-label={`Delete ${listName(list.title)}`} title="Delete board" onClick={() => onDeleteList(list)}><Trash2 size={13} /></button>}
      </> : undefined} />
    </div>
  );

  const panel = (
    <aside className={`tm-sp ${collapsed ? "tm-sp-flyout" : ""}`} style={{ ["--tm-sp-w" as string]: `${width}px` }} aria-label="Task Management navigation"
      onMouseEnter={collapsed ? enter : undefined} onMouseLeave={collapsed ? leave : undefined}>
      <div className="tm-sp-head">
        <b>Tasks</b>
        <button type="button" className="tm-ibtn sm" aria-label={SEARCH_LABEL} title={SEARCH_LABEL} onClick={openSearch}><Search size={15} /></button>
        <button type="button" className="tm-ibtn sm" aria-label={anyOpen ? "Collapse all spaces" : "Expand all spaces"} title={anyOpen ? "Collapse all spaces" : "Expand all spaces"} onClick={toggleAll}>{anyOpen ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}</button>
        {collapsed
          ? <button type="button" className="tm-ibtn sm" aria-label="Keep panel open" title="Keep panel open" onClick={onExpand}><ChevronsRight size={15} /></button>
          : <button type="button" className="tm-ibtn sm" aria-label="Hide panel" title="Hide panel" onClick={onCollapse}><ChevronsLeft size={15} /></button>}
      </div>

      <div className="tm-sp-group">
        <p className="tm-sp-title">My Tasks</p>
        <Row icon={<UserCheck size={15} />} label="Assigned to me" count={myOpen} active={place.kind === "mine" && place.view === "assigned"}
          onClick={() => go({ kind: "mine", view: "assigned" })} />
        <Row icon={<CalendarClock size={15} />} label="Today & Overdue" count={myToday} active={place.kind === "mine" && place.view === "today"}
          onClick={() => go({ kind: "mine", view: "today" })} />
      </div>

      <div className="tm-sp-group tm-sp-spaces">
        <p className="tm-sp-title">Spaces
          {canEdit && <button type="button" className="tm-ibtn sm" aria-label="New space" title="New space" onClick={() => setAdding("space")}><Plus size={14} /></button>}
        </p>
        <Row icon={<LayoutGrid size={15} />} label="All tasks" count={total} active={place.kind === "all"} onClick={() => go({ kind: "all" })} />
        {spaces.map((space) => {
          const own = listsOf(space);
          const expanded = isOpen(space.id);
          return (
            <div key={space.id} className="tm-sp-space">
              <Row
                lead={
                  // The tile turns into the fold arrow on hover, like ClickUp.
                  <button type="button" className="tm-sp-lead" aria-expanded={expanded} aria-label={expanded ? `Fold ${space.title}` : `Open ${space.title}`}
                    onClick={() => setFold(space.id, !expanded)}>
                    <span className="tm-sp-tile" style={{ background: space.color }} aria-hidden>{initial(space.title)}</span>
                    <span className="tm-sp-arrow" aria-hidden>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
                  </button>}
                label={favs.includes(space.id) ? `${space.title} ★` : space.title} count={spaceCount(space)} active={place.kind === "space" && place.id === space.id}
                onClick={() => { go({ kind: "space", id: space.id }); if (!expanded) setFold(space.id, true); }}
                editing={renaming === `space:${space.id}`} onRename={(t) => { setRenaming(null); onRenameSpace(space, t); }} onCancelRename={() => setRenaming(null)}
                actions={canEdit ? <>
                  <RowMenu items={spaceMenu(space)} label={`${space.title} space options`} />
                  <button type="button" className="tm-ibtn sm tm-rowmenu" aria-label={`Rename ${space.title}`} title="Rename space" onClick={() => setRenaming(`space:${space.id}`)}><Pencil size={13} /></button>
                  <button type="button" className="tm-ibtn sm tm-rowmenu" aria-label={`New board in ${space.title}`} title="New board" onClick={() => startList(space)}><Plus size={14} /></button>
                </> : undefined} />
              {coloring === space.id && (
                <div className="tm-sp-colors" role="group" aria-label={`${space.title} colour`}>
                  {SPACE_COLORS.map((c) => (
                    <button key={c} type="button" className={c === space.color ? "on" : ""} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={c === space.color}
                      onClick={() => { setColoring(null); if (c !== space.color) onColorSpace(space, c); }} />
                  ))}
                </div>
              )}
              <div className={`tm-sp-lists ${expanded ? "open" : ""}`}>
                <div>
                  {foldersOf(space).map((folder) => {
                    const fOpen = isOpen(folder.id);
                    const inside = listsIn(folder);
                    return (
                      <div key={folder.id} className="tm-sp-folder">
                        <Row indent={1}
                          lead={<button type="button" className="tm-sp-lead" aria-expanded={fOpen} aria-label={fOpen ? `Fold ${folder.title}` : `Open ${folder.title}`}
                            onClick={() => setFold(folder.id, !fOpen)}>
                            <span className="tm-sp-tile tm-sp-ficon" aria-hidden>{fOpen ? <FolderOpen size={15} /> : <Folder size={15} />}</span>
                            <span className="tm-sp-arrow" aria-hidden>{fOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
                          </button>}
                          label={folder.title} count={inside.reduce((n, l) => n + (counts[l.title.toLowerCase()] ?? 0), 0)}
                          onClick={() => setFold(folder.id, !fOpen)}
                          editing={renaming === `folder:${folder.id}`} onRename={(t) => { setRenaming(null); onRenameFolder(folder, t); }} onCancelRename={() => setRenaming(null)}
                          actions={canEdit ? <>
                            <RowMenu label={`${folder.title} folder options`} items={[
                              { label: "Rename", onSelect: () => setRenaming(`folder:${folder.id}`) },
                              { label: "New board", onSelect: () => startList(space, folder) },
                              { separator: true as const },
                              { label: "Delete folder", danger: true, hint: "Its lists stay in the space", onSelect: () => onDeleteFolder(folder) },
                            ]} />
                            <button type="button" className="tm-ibtn sm tm-rowmenu" aria-label={`New board in ${folder.title}`} title="New board" onClick={() => startList(space, folder)}><Plus size={14} /></button>
                          </> : undefined} />
                        <div className={`tm-sp-lists ${fOpen ? "open" : ""}`}>
                          <div>
                            {inside.map((list) => listRow(list, 2))}
                            {!inside.length && adding !== `list:${space.id}:${folder.id}` && <p className="tm-sp-empty" style={{ paddingLeft: 58 }}>Empty folder</p>}
                            {adding === `list:${space.id}:${folder.id}` && (
                              <div className="tm-sp-row tm-sp-new" style={{ paddingLeft: 46 }}>
                                <InlineRename value="" placeholder="Board name, then Enter" onSave={(t) => { setAdding(null); onNewList(space, t, folder); }} onCancel={() => setAdding(null)} />
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {adding === `folder:${space.id}` && (
                    <div className="tm-sp-row tm-sp-new" style={{ paddingLeft: 30 }}>
                      <InlineRename value="" placeholder="Folder name, then Enter" onSave={(t) => { setAdding(null); onNewFolder(space, t); }} onCancel={() => setAdding(null)} />
                    </div>
                  )}
                  {looseLists(space).map((list) => listRow(list, 1))}
                  {!own.length && !foldersOf(space).length && adding !== `list:${space.id}` && adding !== `folder:${space.id}` && (
                    <div className="tm-sp-emptyrow">
                      <span>No boards yet</span>
                      {canEdit && <button type="button" className="tm-sp-emptyadd" onClick={() => startList(space)}><Plus size={12} aria-hidden />Add board</button>}
                    </div>
                  )}
                  {adding === `list:${space.id}` && (
                    <div className="tm-sp-row tm-sp-new" style={{ paddingLeft: 30 }}>
                      <InlineRename value="" placeholder="Board name, then Enter" onSave={(t) => { setAdding(null); onNewList(space, t); }} onCancel={() => setAdding(null)} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {unspaced.length > 0 && (
          <div className="tm-sp-orphans">
            <p className="tm-sp-sub">Not in a space</p>
            {unspaced.map((list) => listRow(list, 0))}
          </div>
        )}
        {adding === "space" && (
          <div className="tm-sp-row tm-sp-new"><InlineRename value="" placeholder="Space name, then Enter" onSave={(t) => { setAdding(null); onNewSpace(t); }} onCancel={() => setAdding(null)} /></div>
        )}
        {canEdit && adding !== "space" && (
          <button type="button" className="tm-sp-add" onClick={() => setAdding("space")}><Plus size={14} aria-hidden />New space</button>
        )}
        {hiddenCount > 0 && (
          <button type="button" className="tm-sp-add" onClick={() => setShowHidden((v) => !v)}>
            <EyeOff size={14} aria-hidden />{showHidden ? "Hide hidden spaces" : `Show hidden spaces (${hiddenCount})`}</button>
        )}
      </div>
    </aside>
  );

  if (!collapsed) return (
    <>
      {panel}
      {searchModal}
      <div className="tm-sp-resize" role="separator" aria-orientation="vertical" aria-label="Resize panel" tabIndex={0}
        aria-valuemin={WIDTH_MIN} aria-valuemax={WIDTH_MAX} aria-valuenow={width} title="Drag to resize, double-click to reset"
        onPointerDown={startResize} onDoubleClick={() => changeWidth(WIDTH_DEFAULT)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") { e.preventDefault(); changeWidth(width - 16); }
          if (e.key === "ArrowRight") { e.preventDefault(); changeWidth(width + 16); }
        }} />
    </>
  );
  return (
    <>
    <div className={`tm-sp-railwrap ${peek ? "peek" : ""}`} onMouseLeave={leave}>
      <nav className="tm-sp-rail" aria-label="Task Management navigation (collapsed)" onMouseEnter={enter} onFocus={enter}>
        {/* Its focus stays its own: the search dialog hands focus back here on closing, which must not peek the panel. */}
        <button type="button" aria-label={SEARCH_LABEL} title={SEARCH_LABEL} onFocus={(e) => e.stopPropagation()} onClick={openSearch}><Search size={17} /></button>
        <span className="tm-sp-rail-sep" aria-hidden />
        <button type="button" className={place.kind === "mine" && place.view === "assigned" ? "on" : ""} aria-label="Assigned to me" onClick={() => go({ kind: "mine", view: "assigned" })}><UserCheck size={17} /></button>
        <button type="button" className={place.kind === "mine" && place.view === "today" ? "on" : ""} aria-label="Today & Overdue" onClick={() => go({ kind: "mine", view: "today" })}><CalendarClock size={17} /></button>
        <span className="tm-sp-rail-sep" aria-hidden />
        <button type="button" className={place.kind === "all" ? "on" : ""} aria-label="All tasks" onClick={() => go({ kind: "all" })}><LayoutGrid size={17} /></button>
        {spaces.map((space) => (
          <button key={space.id} type="button" className={place.kind === "space" && place.id === space.id ? "on" : ""} aria-label={space.title}
            onClick={() => go({ kind: "space", id: space.id })}>
            <span className="tm-sp-tile" style={{ background: space.color }} aria-hidden>{initial(space.title)}</span>
          </button>
        ))}
      </nav>
      {peek && panel}
    </div>
    {searchModal}
    </>
  );
}
