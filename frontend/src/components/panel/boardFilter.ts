/* What the panel's filter widgets mean, as one pure function.
 *
 * The widgets used to write their choices into their own settings and stop
 * there — "tick the values you want to keep on the board" kept nothing, because
 * nothing downstream ever read them. The board and the widgets now share this
 * module, so a tick means the same thing in both places and neither can drift
 * from the other.
 *
 * Every rule here is opt-in: a widget with nothing chosen contributes no test,
 * so dropping a filter onto the panel never silently hides rows. Filters
 * combine with AND, which is what people expect from a stack of them.
 */
import { getEffectiveStatus, getPriority, type PipelineItem } from "../designer/pipelineShared";
import type { PipelineStage, WidgetInstance } from "./types";

/** The board value a column name refers to, for one task. */
export const columnValue = (column: string, it: PipelineItem, stages: PipelineStage[]): string => {
  if (column === "status") return getEffectiveStatus(it);
  if (column === "priority") return getPriority(it);
  if (column === "owner") return it.assigned_user?.trim() || "Unassigned";
  if (column === "content_type") return it.content_type?.trim() || "—";
  return stages.find((s) => s.stage_order === it.current_stage_order)?.name || "—";
};

const COLUMN_LABEL: Record<string, string> = {
  status: "Status",
  priority: "Priority",
  owner: "Owner",
  stage: "Stage",
  content_type: "Content type",
};

const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];

export type PanelFilterChip = { uid: string; label: string; value: string };

export type PanelFilter = {
  /** True when at least one widget is actually narrowing the board. */
  active: boolean;
  /** Passes when every active filter accepts the task. */
  test: (it: PipelineItem) => boolean;
  /** One chip per active filter, so the board can say why rows are missing. */
  chips: PanelFilterChip[];
};

export const NO_PANEL_FILTER: PanelFilter = { active: false, test: () => true, chips: [] };

/* ── Host adapters ───────────────────────────────────────────────────────────
 *
 * The panel reads one shape. A host whose board is not the designer pipeline
 * maps its rows into that shape here rather than at the call site, so the
 * translation is reviewable in one place instead of inlined into a page.
 */

/** The little a SOP row and a pipeline task genuinely have in common. */
export type SopLikeRow = {
  sheet_row?: number | null;
  task?: string | null;
  owner?: string | null;
  priority?: string | null;
  /** "done" | "in_progress" | "open" | "on_hold" — SOP's own vocabulary. */
  statusKey?: string | null;
};

const SOP_PRIORITY: Record<string, string> = {
  urgent: "Urgent",
  critical: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** SOP rows in the panel's vocabulary.
 *
 *  Only what maps honestly is carried over. SOP has no stages and no content
 *  type, so those stay empty and the columns keyed to them read "—" rather
 *  than inventing a value that would filter rows away for no stated reason.
 *  Dates are absent too, which is why the date filter is opt-in. */
export function sopRowsToPanelItems(rows: SopLikeRow[]): PipelineItem[] {
  return rows.map((row, i) => {
    const key = (row.statusKey || "open").toLowerCase();
    return {
      id: Number(row.sheet_row ?? i + 1),
      image_url: "",
      image_label: row.task || `Row ${i + 1}`,
      current_stage_order: 1,
      status: key === "done" ? "completed" : "in_progress",
      /* on_hold has no derived equivalent, so it is stated outright. */
      manual_status: key === "on_hold" ? "Stuck" : null,
      created_at: "",
      assigned_user: row.owner?.trim() || null,
      priority: SOP_PRIORITY[(row.priority || "medium").toLowerCase()] ?? "Medium",
    } as PipelineItem;
  });
}

/* Clearing has to know the same four shapes `buildPanelFilter` reads, so it
   lives beside it — a "clear" that missed one would leave the board narrowed
   with nothing on screen explaining why. Widgets it does not filter by are
   returned untouched, so notes and charts keep their settings. */
export function clearPanelFilters(widgets: WidgetInstance[]): WidgetInstance[] {
  return widgets.map((w) => {
    if (w.id === "column_filter") return { ...w, settings: { ...w.settings, values: [] } };
    if (w.id === "dropdown") return { ...w, settings: { ...w.settings, value: "" } };
    if (w.id === "assign") return { ...w, settings: { ...w.settings, active: "" } };
    if (w.id === "date") return { ...w, settings: { ...w.settings, applyToBoard: false } };
    return w;
  });
}

export function buildPanelFilter(
  widgets: WidgetInstance[] | undefined,
  stages: PipelineStage[],
): PanelFilter {
  const tests: ((it: PipelineItem) => boolean)[] = [];
  const chips: PanelFilterChip[] = [];

  for (const w of widgets ?? []) {
    const s = (w.settings ?? {}) as Record<string, unknown>;

    if (w.id === "column_filter") {
      const values = asStrings(s.values);
      if (!values.length) continue;
      const column = (s.column as string) || "status";
      tests.push((it) => values.includes(columnValue(column, it, stages)));
      chips.push({ uid: w.uid, label: COLUMN_LABEL[column] ?? column, value: values.join(", ") });
      continue;
    }

    if (w.id === "dropdown") {
      const source = (s.source as string) || "manual";
      const value = s.value;
      /* A manual list is the user's own vocabulary — it has no column behind it,
         so there is nothing on the board it could match. Only a board-backed
         source can filter. */
      if (source === "manual" || typeof value !== "string" || !value) continue;
      tests.push((it) => columnValue(source, it, stages) === value);
      chips.push({ uid: w.uid, label: COLUMN_LABEL[source] ?? source, value });
      continue;
    }

    if (w.id === "assign") {
      const active = s.active;
      if (typeof active !== "string" || !active) continue;
      tests.push((it) => (it.assigned_user?.trim() || "Unassigned") === active);
      chips.push({ uid: w.uid, label: "Assignee", value: active });
      continue;
    }

    if (w.id === "date") {
      /* Unlike the others a date range is never empty — it always holds a
         preset — so applying it on sight would filter the board the moment the
         widget is added. It narrows only once the user asks it to. */
      if (s.applyToBoard !== true) continue;
      const field = ((s.field as string) || "due_date") as keyof PipelineItem;
      const start = s.start as string | undefined;
      const end = s.end as string | undefined;
      if (!start || !end) continue;
      tests.push((it) => {
        const v = it[field] as string | null | undefined;
        return !!v && v >= start && v <= end;
      });
      chips.push({ uid: w.uid, label: "Date", value: `${start} → ${end}` });
    }
  }

  if (!tests.length) return NO_PANEL_FILTER;
  return { active: true, test: (it) => tests.every((t) => t(it)), chips };
}
