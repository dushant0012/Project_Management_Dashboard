/* Table cells that edit a task in place, shared by the Sheet and Grouping views. */
import { TaskPriorityFlag, TaskPriorityPicker, useTaskLook, BoardStatusPill, useTaskStatuses, ChoiceMenu, StatusPill, TASK_STATUS_OPTIONS } from "../../task_management/ui";
import { COMPLETION_PENDING_STATUS } from "../../designer/pipelineShared";
import { statusHome, listLabel, groupTitleFor, type BoardList, type BoardTask, type Me } from "../../task_management/model";
import type { EditCells } from "./types";

export const stopClick = (e: { stopPropagation: () => void }) => e.stopPropagation();
/** Controls keep their own click; the empty space around them still opens the card. */
export const stopOnControl = (e: { target: EventTarget; currentTarget: HTMLElement; stopPropagation: () => void }) => {
  const control = (e.target as HTMLElement).closest("button, a, input, select, textarea, label, [role=button]");
  if (control && e.currentTarget.contains(control)) e.stopPropagation();
};

/** Status and priority change right in the table, same choices as the pop-up. */
export function StatusCell({ task, level, me, onStatus }: { task: BoardTask; level: string; me: Me; onStatus: EditCells["onStatus"] }) {
  const statuses = useTaskStatuses(task);
  const { editLook } = useTaskLook();
  // "Edit statuses" changes only this task's own board; every other board keeps its own.
  const footer = me.can_edit && editLook ? { label: "Edit statuses", onSelect: () => editLook("status", task) } : undefined;
  if (statuses) {
    const home = statusHome(task, statuses, level);
    if (!me.can_status || (level === COMPLETION_PENDING_STATUS && !me.can_review)) return <BoardStatusPill status={home} />;
    return <ChoiceMenu label="Status" value={home.id} options={statuses.map((s) => s.id)} footer={footer}
      onPick={(id) => onStatus(task, `custom:${id}`)} render={(id) => <BoardStatusPill status={statuses.find((s) => s.id === id) ?? home} />} />;
  }
  if (!me.can_status || (level === COMPLETION_PENDING_STATUS && !me.can_review)) return <StatusPill level={level} />;
  return <ChoiceMenu label="Status" value={level === "Not Started" ? "Open" : level} options={TASK_STATUS_OPTIONS as readonly string[]} footer={footer}
    onPick={(status) => onStatus(task, status)} render={(s) => <StatusPill level={s} />} />;
}

/** Which list (TODO / TODAY / …) a task sits in; same move as dragging it on the Board. */
export function ListCell({ task, lists, me, onMove }: { task: BoardTask; lists: BoardList[]; me: Me; onMove: (task: BoardTask, list: string) => void }) {
  const current = groupTitleFor(task, lists);
  const chip = (title: string) => <span className="tm-cell">{listLabel(title, lists)}</span>;
  if (!me.can_edit || !lists.length) return chip(current);
  return <ChoiceMenu label="List" value={current} options={lists.map((l) => l.title)} onPick={(title) => onMove(task, title)} render={chip} />;
}

export function PriorityCell({ task, me, onPriority }: { task: BoardTask; me: Me; onPriority: EditCells["onPriority"] }) {
  if (!me.can_priority) return <TaskPriorityFlag task={task} />;
  return <TaskPriorityPicker task={task} canEditBoard={me.can_edit} onPick={(value) => onPriority(task, value)} />;
}
