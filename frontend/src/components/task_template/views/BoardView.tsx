/* Board view: one column per group, cards dragged between and within columns. */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Archive, ChevronsLeft, ChevronsRight, CheckSquare, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { RowMenu, type MenuItem } from "../../task_management/RowMenu";
import { BoardAddButton } from "../../task_management/BoardActionButtons";
import { BoardArrows } from "../../task_management/BoardArrows";
import { AddGroupColumn, BoardBulkBar, BoardNewTask, ColumnLabelEditor, type NewTaskExtras } from "../../task_management/BoardChips";
import { InlineRename } from "../../task_management/popup/parts";
import { GroupLabel, taskStatusLevel } from "../../task_management/ui";
import { COMPLETION_PENDING_STATUS } from "../../designer/pipelineShared";
import { OTHER_GROUP, groupName, sortKey, type BoardTask, type Group } from "../../task_management/model";
import type { TaskViewProps } from "./types";
import { useCardDrag } from "./useCardDrag";
import { BoardCard } from "./BoardCard";

/** Collapsed board columns, remembered per person, per page and per grouping (ClickUp's "Collapse group"). */
function useCollapsedColumns(storageKey: string) {
  const [cols, setCols] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(storageKey) || "[]")); } catch { return new Set(); }
  });
  const toggle = useCallback((key: string) => setCols((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* not remembered */ }
    return next;
  }), [storageKey]);
  return { cols, toggle };
}

export function BoardView(props: TaskViewProps) {
  const { groups, me } = props;
  const [over, setOver] = useState<string | null>(null);
  const [overBefore, setOverBefore] = useState<number | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  // A task waiting for approval moves only for the people who review it.
  const canLift = (task: BoardTask) => me.can_review || taskStatusLevel(task) !== COMPLETION_PENDING_STATUS;
  const canDropOn = (group: Group) => (group.list ? me.can_edit : Boolean(group.status) && me.can_status);
  const dropOn = (title: string, taskId: number, beforeId: number | null = null) => {
    const group = groups.find((g) => g.title === title);
    const task = groups.flatMap((g) => g.tasks).find((t) => t.id === taskId);
    if (!group || !task || !canDropOn(group) || !canLift(task)) return;
    const sameColumn = group.tasks.some((t) => t.id === taskId);
    // Its new neighbours in the target column decide its place (between them).
    const rest = group.tasks.filter((t) => t.id !== taskId);
    const at = beforeId == null ? rest.length : Math.max(0, rest.findIndex((t) => t.id === beforeId));
    const prev = rest[at - 1], next = rest[at];
    const unchanged = sameColumn && group.tasks.indexOf(task) === at;
    if (!unchanged && props.onReorder && me.can_edit) {
      const position = prev && next ? (sortKey(prev) + sortKey(next)) / 2 : prev ? sortKey(prev) + 1 : next ? sortKey(next) - 1 : sortKey(task);
      props.onReorder(task, position);
    }
    if (sameColumn) return;
    // A list column moves the task to that list; a status column sets that status.
    if (group.list) props.onMove(task, group.list.title);
    else if (group.status) props.onStatus(task, group.status);
  };
  const strip = useRef<HTMLDivElement>(null);
  // The board also moves from its empty space: a sideways swipe below the columns, or press and drag.
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement;
      // Only the page background around the board (its ancestors); the strip scrolls itself.
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || el === target || !target.contains(el)) return;
      el.scrollBy({ left: e.deltaX, behavior: "instant" });
    };
    const down = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      const empty = target.contains(el) || (el.contains(target) && !target.closest(".tm-kcard, .tm-kh, button, a, input, textarea, select, [role=button], .tm-knew"));
      if (e.button !== 0 || e.pointerType === "touch" || !empty) return;
      const startX = e.clientX, startLeft = el.scrollLeft;
      let moved = false;
      const move = (m: PointerEvent) => {
        if (!moved && Math.abs(m.clientX - startX) < 6) return;
        moved = true;
        document.body.classList.add("tm-dragging");
        m.preventDefault();
        el.scrollTo({ left: startLeft - (m.clientX - startX), behavior: "instant" });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        document.body.classList.remove("tm-dragging");
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    document.addEventListener("wheel", wheel, { passive: true });
    document.addEventListener("pointerdown", down);
    return () => { document.removeEventListener("wheel", wheel); document.removeEventListener("pointerdown", down); };
  }, []);
  const [openCards, setOpenCards] = useState<Set<number>>(new Set());
  const toggleCard = (id: number) => setOpenCards((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const { dragging, start } = useCardDrag({ enabled: me.can_edit || me.can_status,
    onOver: (title, before) => { setOver(title); setOverBefore(before ?? null); }, onDrop: dropOn });
  // Whole columns move by their header (native drag; cards use pointer drag, so the two never mix).
  const [movingCol, setMovingCol] = useState<string | null>(null);
  const [colOver, setColOver] = useState<string | null>(null);
  const reorder = props.onReorderColumns;
  const { cols: collapsed, toggle: toggleCol } = useCollapsedColumns(props.collapsedColumnsKey ?? "tdo.task_template.collapsedColumns.v1");
  // Column ⋯ → Select all: tick cards, then change them together in the bulk bar.
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const selecting = picked.size > 0;
  const pickToggle = (id: number) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const pickedTasks = groups.flatMap((g) => g.tasks).filter((t) => picked.has(t.id));
  const statusChoices = groups.filter((g) => !g.list && g.status).map((g) => ({ label: g.title, value: g.status! }));
  const every = (fn: (t: BoardTask) => void) => { pickedTasks.forEach(fn); setPicked(new Set()); };
  const colKey = (group: Group) => `${group.list ? "list" : "status"}:${group.title}`;
  // A status column takes new tasks too; without status access only the Open column does.
  const canAddTo = (group: Group) => me.can_create && (Boolean(group.list) || Boolean(props.onCreateInStatus && (me.can_status ? group.status : group.status === "Open")));
  // The form closes at once and the card is already on the board; a failed save brings the name back.
  const [draft, setDraft] = useState("");
  const create = (group: Group, label: string, extras: NewTaskExtras) => {
    setAdding(null);
    setDraft("");
    void (group.list ? props.onCreate(group.title, label, extras) : props.onCreateInStatus!(group.status!, label, extras))
      .then((ok) => { if (!ok) { setDraft(label); setAdding(group.title); } });
  };

  // Rename right on the column header: a list renames for real, a status column gets a team name.
  const [renamingCol, setRenamingCol] = useState<string | null>(null);
  const canRename = (group: Group) => group.list
    ? Boolean(props.onRenameList) && group.list.title.trim().toLowerCase() !== "todo"
    : Boolean(props.onRenameStatus && group.status && !group.status.startsWith("merged:"));
  const saveName = (group: Group, text: string) => {
    setRenamingCol(null);
    if (group.list) props.onRenameList?.(group.list, text);
    else if (group.status) props.onRenameStatus?.(group.status, text === group.title ? "" : text);
  };
  // One board's own status column (not a list, not a merged all-boards column, not "Other"): colour and delete.
  const ownStatus = (group: Group) => !group.list && Boolean(group.status) && !group.status!.startsWith("merged:");
  const columnMenu = (group: Group): MenuItem[] => {
    const own = (props.groupMenuFor(group) ?? []).filter((item) => !("label" in item && item.label === "Rename list"));
    return [
      { heading: "Column options" },
      { label: "Collapse column", icon: <ChevronsLeft size={14} />, onSelect: () => toggleCol(colKey(group)) },
      ...(canRename(group) ? [{ label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenamingCol(group.title) }] : []),
      ...(!group.list && group.label && props.onRenameStatus ? [{ label: `Reset name (${group.title})`, icon: <RotateCcw size={14} />, onSelect: () => props.onRenameStatus!(group.status!, "") }] : []),
      ...(props.onEditStatuses ? [{ label: "Edit statuses", icon: <Pencil size={14} />, onSelect: props.onEditStatuses }] : []),
      ...(canAddTo(group) ? [{ label: "Add task", icon: <Plus size={14} />, onSelect: () => setAdding(group.title) }] : []),
      { separator: true as const },
      { label: "Select all", icon: <CheckSquare size={14} />, disabled: !group.tasks.length, hint: "No tasks here",
        onSelect: () => setPicked((prev) => new Set([...prev, ...group.tasks.map((t) => t.id)])) },
      ...(props.onArchive && me.can_edit ? [{ label: "Archive all in this column", icon: <Archive size={14} />, danger: true, disabled: !group.tasks.length, hint: "No tasks here",
        onSelect: () => props.onArchive!(group.tasks, group.title) }] : []),
      ...(props.onDeleteStatus && ownStatus(group) ? [{ label: "Delete status", icon: <Trash2 size={14} />, danger: true, onSelect: () => props.onDeleteStatus!(group) }] : []),
      ...(own.length ? [{ separator: true as const }, ...own] : []),
      // A section made with Add group (also when shown as a status column): delete the group itself.
      ...((() => {
        const section = group.list ?? props.lists.find((l) => l.is_group && l.title.split(" ~~")[0].trim().toLowerCase() === groupName(group).trim().toLowerCase());
        return props.onDeleteColumn && section?.is_group && !own.length ? [{ separator: true as const }, { label: "Delete list", icon: <Trash2 size={14} />, danger: true, onSelect: () => props.onDeleteColumn!(section) }] : [];
      })()),
    ];
  };

  return (
    <div className="tm-kwrap">
    {selecting && (
      <BoardBulkBar count={picked.size} people={props.people} statuses={statusChoices} canStatus={me.can_status && statusChoices.length > 0}
        canPriority={me.can_priority} canEdit={me.can_edit}
        onStatus={(s) => every((t) => props.onStatus(t, s))} onPriority={(p) => every((t) => props.onPriority(t, p))}
        onAssignee={(name) => every((t) => props.onAssignee(t, name))}
        onDelete={() => { props.onArchive?.(pickedTasks, `${picked.size} selected`); setPicked(new Set()); }}
        onClear={() => setPicked(new Set())} />
    )}
    <BoardArrows strip={strip} />
    <div className="tm-kan" ref={strip}>
      {groups.map((group) => collapsed.has(colKey(group)) ? (
        <button key={group.title} type="button" className="tm-kcol tm-kcol-min" style={{ ["--c" as string]: group.color }}
          onClick={() => toggleCol(colKey(group))} title={`Expand ${groupName(group)}`} aria-label={`Expand ${groupName(group)} column (${group.tasks.length} tasks)`}
          data-col={canDropOn(group) ? group.title : undefined}>
          <ChevronsRight size={14} aria-hidden />
          <span className="tm-kmin-label"><GroupLabel text={groupName(group)} color={group.color} /></span>
          <span className="tm-n">{group.tasks.length}</span>
        </button>
      ) : (
        <div key={group.title} data-col={canDropOn(group) ? group.title : undefined}
          className={`tm-kcol ${over === group.title ? "over" : ""} ${movingCol === group.title ? "moving" : ""} ${colOver === group.title && movingCol !== group.title ? "colover" : ""}`}
          style={{ ["--c" as string]: group.color }}
          onDragOver={reorder && movingCol ? (e) => { e.preventDefault(); setColOver(group.title); } : undefined}
          onDrop={reorder && movingCol ? (e) => { e.preventDefault(); if (movingCol !== group.title) reorder(movingCol, group.title); setMovingCol(null); setColOver(null); } : undefined}>
          <div className={`tm-kh ${reorder ? "tm-kh-drag" : ""}`} draggable={Boolean(reorder)} title={reorder ? "Drag to move this column" : undefined}
            onDragStart={reorder ? (e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", group.title); setMovingCol(group.title); } : undefined}
            onDragEnd={() => { setMovingCol(null); setColOver(null); }}>
            {renamingCol === group.title
              ? <span className="tm-kh-rename" onPointerDown={(e) => e.stopPropagation()}>
                  <InlineRename value={groupName(group)} placeholder="Column name" onSave={(text) => saveName(group, text)} onCancel={() => setRenamingCol(null)} />
                </span>
              : props.onRecolorStatus && ownStatus(group)
                ? <span><ColumnLabelEditor name={groupName(group)} color={group.color} onColor={(color) => props.onRecolorStatus!(group, color)}
                    onRename={canRename(group) ? (text) => saveName(group, text) : undefined} onDelete={props.onDeleteStatus ? () => props.onDeleteStatus!(group) : undefined} /></span>
                : <span onDoubleClick={canRename(group) ? () => setRenamingCol(group.title) : undefined} title={canRename(group) ? "Double-click to rename" : undefined}>
                    <GroupLabel text={groupName(group)} color={group.color} /></span>}
            <span className="tm-n">{group.tasks.length}</span>
            <span className="flex-1" />
            <span className="tm-kh-acts">
              {canRename(group) && renamingCol !== group.title && (
                <button type="button" className="tm-ibtn sm" aria-label={`Rename ${groupName(group)}`} title="Rename"
                  onClick={() => setRenamingCol(group.title)}><Pencil size={14} /></button>
              )}
              {props.onDeleteColumn && group.list && group.list.title.trim().toLowerCase() !== "todo" && (
                <button type="button" className="tm-ibtn sm tm-kdel" aria-label={`Delete ${group.title} board`} title="Delete this board"
                  onClick={() => props.onDeleteColumn!(group.list!)}><Trash2 size={14} /></button>
              )}
              <RowMenu items={columnMenu(group)} label={`${group.title} column options`} alwaysVisible />
              {canAddTo(group) && <BoardAddButton label={`Add task to ${group.title}`} title="Add task" onClick={() => setAdding(group.title)} />}
            </span>
          </div>
          <div className="tm-kbody">
            {adding === group.title && (
              <BoardNewTask draft={draft} people={props.people} onCreate={(label, extras) => create(group, label, extras)} onDone={() => setAdding(null)} />
            )}
            {group.tasks.map((task) => (
              <Fragment key={task.id}>
                {dragging !== null && over === group.title && overBefore === task.id && <div className="tm-kdrop" aria-hidden />}
                <BoardCard task={task} props={props} dragging={dragging === task.id} onPointerDown={(e) => { if (canLift(task)) start(e, task.id); }}
                  expanded={Boolean(props.allSubtasks) !== openCards.has(task.id)} onToggleSubs={() => toggleCard(task.id)}
                  selecting={selecting} selected={picked.has(task.id)} onSelect={() => pickToggle(task.id)} />
              </Fragment>
            ))}
            {dragging !== null && over === group.title && overBefore === null && <div className="tm-kdrop" aria-hidden />}
            {!group.tasks.length && adding !== group.title && group.title !== OTHER_GROUP && <div className="tm-kempty">Drop a task here</div>}
            {canAddTo(group) && adding !== group.title && (
              <button type="button" className="tm-kadd" onClick={() => setAdding(group.title)}><Plus size={14} />Add task</button>
            )}
          </div>
        </div>
      ))}
      {props.onAddGroup && (groups.length
        ? <AddGroupColumn onAdd={props.onAddGroup} />
        : <div className="tm-kfirst"><AddGroupColumn onAdd={props.onAddGroup} /></div>)}
    </div>
    </div>
  );
}
