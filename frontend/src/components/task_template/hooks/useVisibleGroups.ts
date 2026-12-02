import { useCallback, useMemo } from "react";
import { passesPrefs, sortTasks, type BoardPrefs } from "../../task_management/BoardToolbar";
import { statusNameOf, taskStatusLevel } from "../../task_management/ui";
import { boardStatusGroups, groupTasks, listName, matchesQuery, matchesTaskOwner, type BoardList, type BoardStatus, type BoardTask, type Group } from "../../task_management/model";
import { MERGED_STATUS, statusGroups } from "../page/statusColumns";
import type { Section } from "../page/SectionTabs";
import type { GroupBy, SourceKey } from "../page/ViewBar";

/** The groups on screen: the open place's tasks, grouped by list or status, then filtered and sorted. */
export function useVisibleGroups({ tasks, lists, activeList, groupBy, statusOrder, statusLabels, customStatuses, openBoard, statusesOfBoard, statusesFor, ownPriorityName, source, person, query: deferredQuery, prefs, section }: {
  tasks: BoardTask[]; lists: BoardList[]; activeList: string; groupBy: GroupBy; statusOrder: string[]; statusLabels: Record<string, string>;
  customStatuses: BoardStatus[] | null; openBoard: BoardList | null;
  statusesOfBoard: (list: BoardList) => BoardStatus[]; statusesFor: (task: BoardTask) => BoardStatus[] | null; ownPriorityName: (task: BoardTask) => string | null;
  source: SourceKey; person: string | null; query: string; prefs: BoardPrefs; section: Section;
}) {
  // ---- filtering: list tab → person → search
  const inScope = useMemo(() => {
    const allGroups = groupTasks(tasks, lists);
    const spaceId = activeList.startsWith("space:") ? activeList.slice(6) : null;
    const byList = activeList === "all" ? allGroups
      : spaceId ? allGroups.filter((group) => group.list?.space_id === spaceId)
        : allGroups.filter((group) => group.title === activeList);
    if (groupBy !== "status") return byList;
    const scoped = byList.flatMap((group) => group.tasks);
    if (customStatuses) return boardStatusGroups(scoped, customStatuses, taskStatusLevel);
    if (openBoard) return statusGroups(scoped, statusOrder, statusLabels);
    // All tasks or a space: every board's column names, and the same name from any board is one column.
    const columns = new Map<string, Group & { rank: number }>();
    const add = (name: string, color: string, rank: number) => {
      const key = name.trim().toLowerCase();
      if (!columns.has(key)) columns.set(key, { title: name, color, list: null, status: `${MERGED_STATUS}${name}`, tasks: [], rank });
      return columns.get(key)!;
    };
    byList.forEach((group) => {
      if (!group.list) return;
      if (group.list.is_group) add(listName(group.list.title), group.list.color, 1);
      else statusesOfBoard(group.list).forEach((s) => add(s.name, s.color, s.group === "not_started" ? 0 : s.group === "done" ? 2 : 1));
    });
    scoped.forEach((task) => add(statusNameOf(task, statusesFor(task)), "#87909E", 1).tasks.push(task));
    return [...columns.values()].sort((a, b) => a.rank - b.rank);
  }, [tasks, lists, activeList, groupBy, statusOrder, statusLabels, customStatuses, openBoard, statusesOfBoard, statusesFor]);
  const scopedTasks = useMemo(() => inScope.flatMap((group) => group.tasks), [inScope]);
  // One filter for the board and every count, so counts always match what's shown.
  const visible = useCallback((task: BoardTask) =>
    (source === "all" || (task.source ?? "team") === source) &&
    matchesTaskOwner(task, person) && matchesQuery(task, deferredQuery)
    && passesPrefs(task, prefs, (t) => statusNameOf(t, statusesFor(t)), ownPriorityName),
    [source, person, deferredQuery, prefs, statusesFor, ownPriorityName]);
  const groups = useMemo<Group[]>(() => inScope.map((group) => ({ ...group, tasks: sortTasks(group.tasks.filter(visible), prefs) })), [inScope, visible, prefs]);
  const shown = groups.reduce((n, group) => n + group.tasks.length, 0);
  const noSourceTasks = section === "tasks" && shown === 0 && source !== "all";
  // Per-source counts follow the search and person filter, like every other count.
  const sourceCount = (key: SourceKey) => scopedTasks.filter((task) =>
    (key === "all" || (task.source ?? "team") === key) &&
    matchesTaskOwner(task, person) && matchesQuery(task, deferredQuery)).length;

  return { inScope, scopedTasks, visible, groups, shown, noSourceTasks, sourceCount };
}
