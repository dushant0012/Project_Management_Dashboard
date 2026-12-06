/**
 * A page's tasks as a sheet, in the dashboard's own look (same font, same
 * table as the subtask sheet). Every cell that can change is changed in place;
 * clicking the task's name opens its main pop-up.
 *
 * Every column has the same tools as the master template's sheet: click the
 * name to sort, the funnel to filter, the palette to rename it or colour it.
 * Names and colours are saved with the page, so the whole team sees them.
 */
import { ArrowDown, ArrowUp } from "lucide-react";
import { useMemo, useState } from "react";
import type { BoardTask } from "../../components/task_management/model";
import type { ColumnLook, FieldDef, FieldValue, PageLook } from "../types";
import { HeaderTools, passesFilter, useColumnLookSaver, ValueColor, type ColumnFilter, type FilterKind } from "../ui/columnTools";
import { FlagCell, taskFlag, type CustomFlag } from "./CustomFlag";

export const TASK_STATUSES = ["Not Started", "Working on it", "Stuck", "review", "Done"] as const;
const STATUS_EMOJI: Record<string, string> = { Open: "⚪", "Not Started": "⚪", "Working on it": "🔨", Stuck: "🚧", review: "👀", Done: "✅" };
const STATUS_NAME: Record<string, string> = { review: "Needs review" };
const PRIO_EMOJI: Record<string, string> = { Urgent: "🔥", High: "🔴", Medium: "🟡", Low: "🟢" };
const PRIO_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

export const taskIsDone = (t: BoardTask) => (t.manual_status ?? "").toLowerCase() === "done" || /^done$/i.test(t.board_list ?? "");
const statusOf = (t: BoardTask) => (taskIsDone(t) ? "Done" : t.manual_status || "Not Started");

const th = "whitespace-nowrap border-b border-dark-border bg-dark-bg3/60 px-3 py-2 text-left text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const td = "whitespace-nowrap border-b border-dark-border/60 px-3 py-2 text-[15px] text-dark-text2";
const cell = "h-8 max-w-full rounded-md border border-transparent bg-transparent px-1.5 text-[15px] text-dark-text outline-none hover:border-dark-border focus:border-dark-accent/60 disabled:opacity-60";

/** The sheet's columns. `of` is what sorting and filtering read. */
type ColKey = "name" | "who" | "status" | "priority" | "flag" | "due" | "subtasks";
const field = (key: string, label: string, type: FieldDef["type"]): FieldDef => ({ key, label, type, summary: "none", description: "" });

export function TaskSheet({ tasks, people, canEdit, flag, page, look, onOpen, onPatch, onFlag }: {
  tasks: BoardTask[];
  people: string[];
  canEdit: boolean;
  /** The team's own flag column, beside Priority. */
  flag: CustomFlag;
  /** The page these tasks belong to; column names and colours are saved there. */
  page: string;
  look?: PageLook;
  onOpen: (id: number) => void;
  onPatch: (task: BoardTask, patch: { status?: string; priority?: string; assigned_user?: string; due_date?: string }) => void;
  onFlag: (task: BoardTask, value: string) => void;
}) {
  const [sort, setSort] = useState<{ key: ColKey; desc: boolean } | null>(null);
  const [filters, setFilters] = useState<Partial<Record<ColKey, ColumnFilter>>>({});
  const saveColumnLook = useColumnLookSaver(page);

  // Each column filters the way its own values work: a search box for names,
  // a tick-list for the set answers, real dates for Due, numbers for Subtasks.
  const columns: { key: ColKey; label: string; field: FieldDef; kind: FilterKind; of: (t: BoardTask) => FieldValue }[] = useMemo(() => [
    { key: "name", label: "Task", field: field("task:name", "Task", "text"), kind: "text", of: (t) => t.image_label || `Task #${t.id}` },
    { key: "who", label: "Who", field: field("task:who", "Who", "text"), kind: "choice", of: (t) => t.assigned_user ?? "" },
    { key: "status", label: "Status", field: field("task:status", "Status", "status"), kind: "choice", of: (t) => STATUS_NAME[statusOf(t)] ?? statusOf(t) },
    { key: "priority", label: "Priority", field: field("task:priority", "Priority", "status"), kind: "choice", of: (t) => t.priority ?? "" },
    { key: "flag", label: flag.label, field: field("task:flag", flag.label, "status"), kind: "choice", of: (t) => taskFlag(t) },
    { key: "due", label: "Due", field: field("task:due", "Due", "date"), kind: "date", of: (t) => t.due_date ?? "" },
    { key: "subtasks", label: "Subtasks", field: field("task:subtasks", "Subtasks", "number"), kind: "number", of: (t) => t.steps_done },
  ], [flag.label]);

  /** The answers actually in a column, so a tick-list only offers what is there. */
  const choicesFor = (c: { key: ColKey; of: (t: BoardTask) => FieldValue }) =>
    [...new Set(tasks.map((t) => String(c.of(t) ?? "")))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));

  const lookOf = (key: ColKey): ColumnLook | undefined => look?.columns?.[`task:${key}`];
  const nameOf = (c: { key: ColKey; label: string }) => lookOf(c.key)?.label || c.label;

  const shown = useMemo(() => {
    const active = columns.filter((c) => filters[c.key]);
    let list = active.length ? tasks.filter((t) => active.every((c) => passesFilter(c.of(t), filters[c.key]))) : tasks;
    if (sort) {
      const col = columns.find((c) => c.key === sort.key)!;
      const rank = (t: BoardTask) => (sort.key === "priority" ? PRIO_RANK[(t.priority ?? "").toLowerCase()] ?? 9 : null);
      list = [...list].sort((a, b) => {
        const ra = rank(a), rb = rank(b);
        if (ra !== null && rb !== null) return sort.desc ? rb - ra : ra - rb;
        const va = col.of(a), vb = col.of(b);
        if (typeof va === "number" && typeof vb === "number") return sort.desc ? vb - va : va - vb;
        return sort.desc ? String(vb ?? "").localeCompare(String(va ?? "")) : String(va ?? "").localeCompare(String(vb ?? ""));
      });
    }
    return list;
  }, [tasks, columns, filters, sort]);

  const toggleSort = (key: ColKey) => setSort((s) => (s?.key !== key ? { key, desc: false } : s.desc ? null : { key, desc: true }));

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {columns.map((c) => {
              const cl = lookOf(c.key);
              return (
                <th key={c.key} className={th} style={cl?.color ? { color: cl.color } : undefined}>
                  <span className="inline-flex items-center gap-1">
                    <button type="button" onClick={() => toggleSort(c.key)} className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-dark-text" title={`Sort by ${nameOf(c)}`}>
                      {nameOf(c)}
                      {sort?.key === c.key && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                    </button>
                    <HeaderTools
                      field={c.field}
                      label={nameOf(c)}
                      kind={c.kind}
                      choices={c.kind === "choice" ? choicesFor(c) : undefined}
                      look={cl}
                      filter={filters[c.key]}
                      onLook={canEdit ? (patch) => saveColumnLook(`task:${c.key}`, patch) : undefined}
                      onFilter={(f) => setFilters((prev) => { const next = { ...prev }; if (f) next[c.key] = f; else delete next[c.key]; return next; })}
                    />
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((t) => {
            const status = statusOf(t);
            const pct = t.steps_total ? Math.round((t.steps_done / t.steps_total) * 100) : 0;
            const who = t.assigned_user ?? "";
            const colorOf = (key: ColKey) => lookOf(key)?.valueColor;
            return (
              <tr key={t.id} className={`hover:bg-dark-bg3/40 ${taskIsDone(t) ? "opacity-60" : ""}`}>
                <td className={`${td} max-w-[420px]`}>
                  <button type="button" onClick={() => onOpen(t.id)} className="block max-w-full truncate text-left font-medium text-dark-text hover:text-dark-accent" title={t.image_label ?? ""}>
                    <ValueColor look={lookOf("name")}>{t.image_label || `Task #${t.id}`}</ValueColor>
                  </button>
                </td>
                <td className={td}>
                  <select value={who} disabled={!canEdit} onChange={(e) => onPatch(t, { assigned_user: e.target.value })} className={cell} aria-label="Who does it" style={colorOf("who") ? { color: colorOf("who"), fontWeight: 600 } : undefined}>
                    <option value="">👤 Nobody yet</option>
                    {[...new Set([who, ...people].filter(Boolean))].map((p) => <option key={p} value={p}>👤 {p}</option>)}
                  </select>
                </td>
                <td className={td}>
                  <select value={status} disabled={!canEdit} onChange={(e) => onPatch(t, { status: e.target.value })} className={cell} aria-label="Status" style={colorOf("status") ? { color: colorOf("status"), fontWeight: 600 } : undefined}>
                    {[...new Set([status, ...TASK_STATUSES])].map((s) => <option key={s} value={s}>{STATUS_EMOJI[s] ?? "⚪"} {STATUS_NAME[s] ?? s}</option>)}
                  </select>
                </td>
                <td className={td}>
                  <select value={t.priority ?? ""} disabled={!canEdit} onChange={(e) => onPatch(t, { priority: e.target.value })} className={cell} aria-label="Priority" style={colorOf("priority") ? { color: colorOf("priority"), fontWeight: 600 } : undefined}>
                    <option value="">⚪ No priority</option>
                    {["Urgent", "High", "Medium", "Low"].map((p) => <option key={p} value={p}>{PRIO_EMOJI[p]} {p}</option>)}
                  </select>
                </td>
                <td className={td}>
                  <FlagCell flag={flag} value={taskFlag(t)} canEdit={canEdit} onChange={(v) => onFlag(t, v)} className={cell} />
                </td>
                <td className={td}>
                  <input type="date" value={t.due_date ?? ""} disabled={!canEdit} onChange={(e) => onPatch(t, { due_date: e.target.value })} className={`${cell} w-[140px]`} aria-label="Due" style={colorOf("due") ? { color: colorOf("due"), fontWeight: 600 } : undefined} />
                </td>
                <td className={td}>
                  <span className="inline-flex items-center gap-2 tabular-nums">
                    <span className="h-1.5 w-16 overflow-hidden rounded-full bg-dark-bg3"><span className="block h-full rounded-full" style={{ width: `${pct}%`, background: lookOf("subtasks")?.valueColor || "rgb(99 102 241)" }} /></span>
                    {t.steps_done}/{t.steps_total}
                  </span>
                </td>
              </tr>
            );
          })}
          {shown.length === 0 && (
            <tr><td colSpan={columns.length} className="px-3 py-10 text-center text-[15px] text-dark-text3">Nothing matches these filters.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
