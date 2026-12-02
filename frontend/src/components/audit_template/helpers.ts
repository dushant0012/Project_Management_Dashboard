import { type ChecklistItem } from "../task_management/model";
import { Item, Status, Quick } from "./types";
import { STATUS_KEYS, GroupKey, GROUP_OF } from "./config";

export const listOf = <T,>(raw: string | undefined): T[] => {
  try { const parsed = JSON.parse(raw || "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};
export const tagsOf = (item: Item) => listOf<string>(item.data.tags);
export const subtasksOf = (item: Item) => listOf<ChecklistItem>(item.data.subtasks);
export const titleOf = (item: Item) => item.data.check || "Untitled check";
export const codeOf = (item: Item) => item.data.code || `#${item.id}`;
export const statusOf = (item: Item): Status => (STATUS_KEYS.includes(item.data.status as Status) ? (item.data.status as Status) : "open");
export const groupOf = (item: Item): GroupKey => GROUP_OF[item.data.subcategory ?? ""] ?? "mon";
/** Done subtasks over all subtasks; with none, a passed check counts as complete. */
export const progressOf = (item: Item) => {
  const subs = subtasksOf(item);
  if (subs.length) return Math.round((subs.filter((s) => s.done).length / subs.length) * 100);
  return statusOf(item) === "passed" ? 100 : 0;
};
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export const isLate = (item: Item) => Boolean(item.data.next_check) && item.data.next_check < localToday() && statusOf(item) !== "passed";
/** "Where to look" as steps: the tool path split on its arrows, as template E does. */
export const toolSteps = (item: Item) => (item.data.tool || "").split(/→|\/|;/).map((x) => x.trim()).filter(Boolean);
// audit_items stores SQLite UTC ("YYYY-MM-DD HH:MM:SS", no zone).
export const utc = (value?: string) => (value ? `${value.replace(" ", "T")}Z` : "");
export const emptyQuick = (): Quick => ({ stat: new Set(), pri: new Set() });
export const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
export const tone = (color: string, name = "--c") => ({ [name as string]: color });
