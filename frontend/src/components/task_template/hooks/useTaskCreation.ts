import { useCallback } from "react";
import { useApplyOpsMutation, useCreateTaskMutation, useSetTaskBoardPriorityMutation } from "../../../store/taskManagementApi";
import { statusPendingApproval } from "../../designer/pipelineShared";
import type { AfterCreate, NewTaskFields } from "../../task_management/NewTaskModal";
import { boardPriorityId, customStatusId, listName, type BoardList, type BoardResponse, type BoardStatus, type Me } from "../../task_management/model";
import { MERGED_STATUS, REVIEW, realStatus } from "../page/statusColumns";

/** The three ways a task is made: typed into a group, the New task modal, and "+" on a status column. */
export function useTaskCreation({ board, me, lists, connectionKey, activeList, customStatuses, listStatuses, statusesOfBoard, show, notifyError, setActiveList, showNewTask, openTask }: {
  board: BoardResponse | undefined; me: Me | undefined; lists: BoardList[]; connectionKey: string; activeList: string;
  customStatuses: BoardStatus[] | null; listStatuses: BoardStatus[]; statusesOfBoard: (list: BoardList) => BoardStatus[];
  show: (text: string, tone?: "ok" | "error") => void; notifyError: (error: unknown) => void;
  setActiveList: (next: (current: string) => string) => void;
  /** Clears the filters that would hide a task that was just made. */
  showNewTask: () => void;
  openTask: (id: number) => void;
}) {
  const [createTask] = useCreateTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [setTaskBoardPriority] = useSetTaskBoardPriorityMutation();

  const onCreate = useCallback(async (groupTitle: string, label: string, priority?: string, note?: string, extras?: { assigned_user?: string; due_date?: string }) => {
    showNewTask();
    try {
      // A task added to DONE starts Done, for people allowed to set that status.
      const status = me?.can_status && groupTitle.trim().toLowerCase() === "done" ? "Done" : undefined;
      await createTask({ connectionKey, label, board_list: groupTitle, status, priority, note, assigned_user: extras?.assigned_user, due_date: extras?.due_date }).unwrap();
      // Stay where you are if the task shows here; otherwise go to the board it went to.
      const target = lists.find((l) => l.title === groupTitle);
      setActiveList((cur) => (cur === "all" || cur === groupTitle || cur === `space:${target?.space_id}` ? cur : groupTitle));
      show(`Task “${label}” added to ${listName(groupTitle)}`);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [createTask, connectionKey, me, show, notifyError, lists]);

  // Board "+" / "Add task" on a status column: one request, so a task can never land in the wrong column.
  // The New task modal: one request for the task, then its tags.
  const createFromModal = useCallback(async (fields: NewTaskFields, after: AfterCreate) => {
    const picked = fields.status;
    const real = picked ? (picked.real === REVIEW ? statusPendingApproval(0) : picked.real ?? realStatus(picked, 0)) : undefined;
    const fallback = me?.can_status && fields.board_list.trim().toLowerCase() === "done" ? "Done" : undefined;
    showNewTask();
    try {
      // A board's own priority: the task gets its level, then the board priority itself.
      const ownId = boardPriorityId(fields.priority);
      const own = ownId ? board?.board_priorities?.[lists.find((l) => l.title === fields.board_list)?.id ?? ""]?.find((p) => p.id === ownId) : undefined;
      const { id } = await createTask({
        connectionKey, label: fields.label, board_list: fields.board_list, status: real === "Open" ? undefined : real ?? fallback, status_id: picked && !picked.real ? picked.id : undefined,
        priority: own ? own.base ?? "" : fields.priority, note: fields.note, assigned_user: fields.assigned_user || undefined, due_date: fields.due_date || undefined,
      }).unwrap();
      if (own) await setTaskBoardPriority({ connectionKey, id, priority_id: own.id, priority: own.base ?? "" }).unwrap();
      if (fields.tags.length) await applyOps({ connectionKey, id, ops: fields.tags.map((tag) => ({ target: "tags" as const, op: "add" as const, value: tag })) }).unwrap();
      const target = lists.find((l) => l.title === fields.board_list);
      setActiveList((cur) => (cur === "all" || cur === fields.board_list || cur === `space:${target?.space_id}` ? cur : fields.board_list));
      show(`Task “${fields.label}” added to ${listName(fields.board_list)}`);
      if (after === "open") openTask(id);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [createTask, applyOps, connectionKey, me, lists, show, notifyError, board?.board_priorities, setTaskBoardPriority]);

  const onCreateInStatus = useCallback(async (status: string, label: string, extras?: { assigned_user?: string; due_date?: string; priority?: string }) => {
    // In a space's status view the card joins that space's first board, or it would vanish from the view.
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    let list = lists.find((l) => (spaceId ? l.space_id === spaceId : l.title === activeList))?.title ?? "TODO";
    let merged: BoardStatus | undefined;
    if (status.startsWith(MERGED_STATUS)) {
      // A merged column: the first board in view that has this name.
      const name = status.slice(MERGED_STATUS.length).trim().toLowerCase();
      for (const candidate of lists.filter((l) => !spaceId || l.space_id === spaceId)) {
        merged = candidate.is_group
          ? (listName(candidate.title).trim().toLowerCase() === name ? listStatuses.find((s) => s.list === candidate.title) : undefined)
          : statusesOfBoard(candidate).find((s) => s.name.trim().toLowerCase() === name);
        if (merged) { list = candidate.title; break; }
      }
    }
    showNewTask();
    try {
      const customId = customStatusId(status);
      const custom = merged?.real || merged?.list ? null : merged ?? (customId ? customStatuses?.find((s) => s.id === customId) : null);
      const picked = merged?.list ? "Open" : merged?.real ?? status;
      const real = custom ? realStatus(custom, 0) : picked === REVIEW ? statusPendingApproval(0) : picked;
      await createTask({ connectionKey, label, board_list: list, status: real === "Open" ? undefined : real, status_id: custom?.id, ...extras }).unwrap();
      show(`Task “${label}” added`);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, [activeList, lists, createTask, connectionKey, show, notifyError, customStatuses, listStatuses, statusesOfBoard]);

  return { onCreate, createFromModal, onCreateInStatus };
}
