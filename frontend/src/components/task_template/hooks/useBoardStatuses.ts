import { useCallback, useMemo } from "react";
import { COMPLETION_PENDING_STATUS } from "../../designer/pipelineShared";
import { CLEAR_PRIORITY, priorityChoice, priorityLevel, taskStatusLevel } from "../../task_management/ui";
import { groupTitleFor, listName, priorityHome, type BoardList, type BoardPriority, type BoardResponse, type BoardStatus, type BoardTask } from "../../task_management/model";
import { REVIEW, STATUS_COLUMNS, byOrder, isSectionList } from "../page/statusColumns";
import type { GroupBy } from "../page/ViewBar";

/** Which statuses and priorities apply where: the open board's own, or the defaults, and what the Filter offers. */
export function useBoardStatuses({ board, lists, activeList, chosenGroupBy, statusOrder }: {
  board: BoardResponse | undefined; lists: BoardList[]; activeList: string; chosenGroupBy: GroupBy; statusOrder: string[];
}) {
  // Column names belong to one board. A new board starts with the default names.
  const labelScope = activeList === "all" ? "all" : activeList.startsWith("space:") ? activeList.slice(6) : lists.find((l) => l.title === activeList)?.id ?? "all";
  // The open board's own statuses, if someone has set them with Edit statuses.
  const openBoard = lists.find((l) => l.title === activeList) ?? null;
  const customStatuses = openBoard ? board?.board_statuses?.[openBoard.id] ?? null : null;
  const groupBy: GroupBy = openBoard ? "status" : chosenGroupBy;
  // Wherever a task shows, it reads its own board's statuses.
  // Group by List: every section is a status. A task waiting for approval keeps its review controls.
  const listStatuses = useMemo(() => lists.map((l): BoardStatus => ({
    id: `list:${l.id}`, name: listName(l.title), color: l.color, group: "active", list: l.title, owns: (task) => groupTitleFor(task, lists) === l.title,
  })), [lists]);
  // Group by Status outside one board: the default columns, then the added sections.
  const statusView = groupBy === "status" && !openBoard;
  // One board's columns: its own statuses, or the defaults under its own names.
  const statusesOfBoard = useCallback((list: BoardList): BoardStatus[] => {
    const own = board?.board_statuses?.[list.id];
    if (own) return own; // a board's own columns, none at all included (a new board starts empty)
    const labels: Record<string, string> = board?.status_labels?.[list.id] ?? {};
    return [...STATUS_COLUMNS].sort((a, b) => byOrder(statusOrder)(a.title) - byOrder(statusOrder)(b.title)).map((c): BoardStatus => ({
      id: `def:${c.title}`, name: labels[c.status ?? ""] || c.title, color: c.color, group: c.status === "Done" ? "done" : c.status === "Open" ? "not_started" : "active",
      // A renamed In review column no longer means "send for approval".
      real: c.status === REVIEW && !/\breview/i.test(labels[REVIEW] || c.title) ? "Working on it" : c.status,
      owns: (task) => !isSectionList(groupTitleFor(task, lists), lists) && c.levels.includes(taskStatusLevel(task)),
    }));
  }, [board?.board_statuses, board?.status_labels, statusOrder, lists]);
  const statusesFor = useCallback((task: BoardTask): BoardStatus[] | null => {
    const title = groupTitleFor(task, lists);
    if (groupBy === "list") return lists.some((l) => l.title === title) && taskStatusLevel(task) !== COMPLETION_PENDING_STATUS ? listStatuses : null;
    const home = lists.find((l) => l.title === title);
    if (!home) return null;
    if (home.is_group) return [...listStatuses.filter((s) => s.list === home.title), ...statusesOfBoard(lists[0])];
    const own = statusesOfBoard(home);
    return own.length ? own : null; // a board with no columns yet: the task keeps the plain statuses
  }, [lists, groupBy, listStatuses, statusesOfBoard]);
  const statusFilterOptions = useMemo(() => {
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    const scope = openBoard ? [openBoard] : spaceId ? lists.filter((l) => l.space_id === spaceId) : lists;
    if (groupBy === "list") return [...new Set(scope.map((l) => listName(l.title)))];
    return [...new Set(scope.flatMap((l) => statusesOfBoard(l).map((s) => s.name)))];
  }, [activeList, openBoard, lists, groupBy, statusesOfBoard]);
  const statusLabels = useMemo(() => ({ ...board?.status_labels?.[labelScope] }), [board?.status_labels, labelScope]);
  // A task's own board priority name (null when its board uses the default four), for Filter.
  const ownPriorityName = useCallback((task: BoardTask): string | null => {
    const list = lists.find((l) => l.title === groupTitleFor(task, lists));
    const own = list && !list.is_group ? board?.board_priorities?.[list.id] : null;
    if (!own?.length) return null;
    const cleared = priorityChoice(task.priority) === CLEAR_PRIORITY;
    return priorityHome({ priority: cleared ? "" : priorityLevel(task.priority), priority_id: task.priority_id }, own)?.name ?? null;
  }, [lists, board?.board_priorities]);
  // Board priorities in view (same name on two boards = one chip), offered in Filter after the four levels.
  const priorityFilterOptions = useMemo(() => {
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    const scope = openBoard ? [openBoard] : spaceId ? lists.filter((l) => l.space_id === spaceId) : lists;
    const seen = new Map<string, BoardPriority>();
    for (const l of scope) for (const p of board?.board_priorities?.[l.id] ?? []) if (!seen.has(p.name.trim().toLowerCase())) seen.set(p.name.trim().toLowerCase(), p);
    return [...seen.values()];
  }, [activeList, openBoard, lists, board?.board_priorities]);

  return { labelScope, openBoard, customStatuses, groupBy, listStatuses, statusView, statusesOfBoard, statusesFor, statusFilterOptions, statusLabels, ownPriorityName, priorityFilterOptions };
}
