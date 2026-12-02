/**
 * Filter bar (doc §18).
 *
 * The first version put nine dropdowns and seven status chips on screen at
 * once, which read as a wall of controls rather than a toolbar. This one keeps
 * only what is reached on most visits in the always-visible row:
 *
 *   search · assignee · status · overdue toggle · count · actions
 *
 * Everything else — department, store, process, system, channel, priority, data
 * state — lives behind a single "Filters" button that shows how many of them are
 * active. The dimensions are all still there and still applied in SQL; they are
 * just not all shouting at once.
 *
 * Status moves from seven chips into one multi-select popover for the same
 * reason: seven is too many to scan, and the count badge tells you at a glance
 * whether the board is filtered.
 *
 * Chrome follows the company's standard controls — `.input-field` from
 * index.css, and the same `bg-dark-bg3 / border-dark-border` pill treatment the
 * work-order toolbars use.
 */
import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Download,
  RotateCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { FilterMeta, TaskFilters, TaskPriority, TaskStatus } from "../../store/taskTrackerApi";
import { STATUS_ORDER, STATUS_STYLE } from "../../store/taskTrackerApi";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";

const PILL =
  "inline-flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 px-2.5 py-1.5 " +
  "text-[11px] font-medium text-dark-text2 transition-colors hover:border-indigo-500/40 hover:text-dark-text";

const DEPT_PILL =
  "inline-flex shrink-0 items-center rounded-lg border px-2.5 py-1.5 text-[10px] font-medium " +
  "transition-colors hover:border-indigo-500/40 hover:text-dark-text";

const PILL_ON =
  "inline-flex items-center gap-1 rounded-lg border border-indigo-500/50 bg-indigo-500/15 px-2.5 py-1.5 " +
  "text-[11px] font-semibold text-indigo-300 transition-colors hover:bg-indigo-500/25";

const MENU =
  "absolute top-full left-0 mt-1 z-40 w-60 rounded-xl border border-dark-border bg-dark-bg2 " +
  "p-2 shadow-[0_12px_45px_rgba(0,0,0,0.45)] ring-1 ring-dark-border backdrop-blur-xl";

const FIELD_LABEL = "text-[9px] font-bold uppercase tracking-wider text-dark-text3";

interface Props {
  meta: FilterMeta | null;
  filters: TaskFilters;
  onChange: (next: TaskFilters) => void;
  total: number;
  loading: boolean;
  onRefresh: () => void;
}

/** Close-on-outside-click, shared by both popovers. */
function usePopover<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  return ref;
}

export default function TaskFilterToolbar({
  meta,
  filters,
  onChange,
  total,
  loading,
  onRefresh,
}: Props) {
  const [statusOpen, setStatusOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const statusRef = usePopover<HTMLDivElement>(() => setStatusOpen(false));
  const moreRef = usePopover<HTMLDivElement>(() => setMoreOpen(false));

  const set = (patch: Partial<TaskFilters>) => onChange({ ...filters, ...patch, offset: 0 });

  const selectedStatuses = filters.status || [];
  const toggleStatus = (status: TaskStatus) =>
    set({
      status: selectedStatuses.includes(status)
        ? selectedStatuses.filter((s) => s !== status)
        : [...selectedStatuses, status],
    });

  /* Only the dimensions tucked behind "Filters" are counted, so the badge
     answers "is there something hidden that I should know about?". */
  const hiddenActive = [
    filters.tag_store,
    filters.tag_process,
    filters.tag_system,
    filters.tag_channel,
    filters.priority?.length ? filters.priority[0] : null,
    filters.sync_status,
  ].filter((value) => value !== null && value !== undefined && value !== "").length;

  const anyActive =
    hiddenActive +
    (selectedStatuses.length ? 1 : 0) +
    (filters.assignee_id ? 1 : 0) +
    (filters.department_id ? 1 : 0) +
    (filters.overdue ? 1 : 0) +
    (filters.q?.trim() ? 1 : 0);

  const isEmployee = meta?.my_role === "employee";

  const clearAll = () =>
    onChange({
      sort: filters.sort,
      direction: filters.direction,
      limit: filters.limit,
      offset: 0,
    });

  /* One row of paired label + select inside the "Filters" popover. */
  const menuSelect = (
    label: string,
    value: string | number | null | undefined,
    options: { value: string | number; label: string }[],
    apply: (next: string) => void,
  ) =>
    options.length > 0 && (
      <label className="flex flex-col gap-1">
        <span className={FIELD_LABEL}>{label}</span>
        <select className="input-field w-full" value={value ?? ""} onChange={(e) => apply(e.target.value)}>
          <option value="">All</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );

  const asOptions = (values: string[]) => values.map((value) => ({ value, label: value }));

  return (
    <div className="border-b border-dark-border bg-dark-bg2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        {/* ── Search ─────────────────────────────────────────── */}
        <div className="relative">
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            className="input-field w-60 pl-7"
            placeholder="Search title, description or TSK id"
            value={filters.q || ""}
            onChange={(e) => set({ q: e.target.value })}
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => set({ department_id: null })}
            className={`${DEPT_PILL} ${
              filters.department_id == null
                ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300"
                : "border-dark-border bg-dark-bg3 text-dark-text2"
            }`}
          >
            All
          </button>
          {(meta?.departments || []).map((department) => (
            <button
              key={department.id}
              type="button"
              onClick={() =>
                set({ department_id: filters.department_id === department.id ? null : department.id })
              }
              className={`${DEPT_PILL} ${
                filters.department_id === department.id
                  ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300"
                  : "border-dark-border bg-dark-bg3 text-dark-text2"
              }`}
              title={department.name}
            >
              {department.name}
            </button>
          ))}
        </div>

        {/* ── Assignee ───────────────────────────────────────── */}
        <select
          className="input-field w-40"
          value={filters.assignee_id ?? ""}
          onChange={(e) => set({ assignee_id: e.target.value ? Number(e.target.value) : null })}
          aria-label="Assignee"
          disabled={isEmployee}
          title={isEmployee ? "You only ever see your own tasks" : undefined}
        >
          <option value="">Anyone</option>
          {meta?.assignees.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </select>
{/* ── Status multi-select ────────────────────────────── */}
        <div className="relative" ref={statusRef}>
          <button
            type="button"
            onClick={() => setStatusOpen((open) => !open)}
            className={selectedStatuses.length ? PILL_ON : PILL}
            aria-expanded={statusOpen}
          >
            Status
            {selectedStatuses.length > 0 && (
              <span className="rounded bg-indigo-500/30 px-1 text-[9px] font-bold tabular-nums">
                {selectedStatuses.length}
              </span>
            )}
            <ChevronDown size={11} className={statusOpen ? "rotate-180 transition-transform" : "transition-transform"} />
          </button>

          {statusOpen && (
            <div className={MENU}>
              <div className="flex flex-col gap-0.5">
                {STATUS_ORDER.map((status) => {
                  const on = selectedStatuses.includes(status);
                  return (
                    <button
                      key={status}
                      type="button"
                      onClick={() => toggleStatus(status)}
                      className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-medium transition-colors ${
                        on ? "bg-dark-bg3 text-dark-text" : "text-dark-text2 hover:bg-dark-bg3"
                      }`}
                    >
                      <span className={`rounded border px-1.5 py-0.5 text-[9px] ${STATUS_STYLE[status]}`}>
                        {status}
                      </span>
                      <span className="flex-1" />
                      {on && <Check size={11} className="text-indigo-300" />}
                    </button>
                  );
                })}
              </div>
              {selectedStatuses.length > 0 && (
                <button
                  type="button"
                  onClick={() => set({ status: [] })}
                  className="mt-1 w-full rounded-md px-2 py-1 text-[10px] text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"
                >
                  Clear status
                </button>
              )}
            </div>
          )}
        </div>

        {/* ── Overdue ────────────────────────────────────────── */}
        <button
          type="button"
          onClick={() => set({ overdue: filters.overdue ? null : true })}
          className={
            filters.overdue
              ? "inline-flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-rose-300 transition-colors hover:bg-rose-500/25"
              : PILL
          }
        >
          Overdue
        </button>

        {/* ── Everything else ────────────────────────────────── */}
        <div className="relative" ref={moreRef}>
          <button
            type="button"
            onClick={() => setMoreOpen((open) => !open)}
            className={hiddenActive ? PILL_ON : PILL}
            aria-expanded={moreOpen}
          >
            <SlidersHorizontal size={11} />
            Filters
            {hiddenActive > 0 && (
              <span className="rounded bg-indigo-500/30 px-1 text-[9px] font-bold tabular-nums">
                {hiddenActive}
              </span>
            )}
          </button>

          {moreOpen && (
            <div className={`${MENU} w-72 space-y-2`}>
              {menuSelect("Store", filters.tag_store, asOptions(meta?.tags.store || []), (next) =>
                set({ tag_store: next || null }),
              )}
              {menuSelect("Process", filters.tag_process, asOptions(meta?.tags.process || []), (next) =>
                set({ tag_process: next || null }),
              )}
              {menuSelect("System", filters.tag_system, asOptions(meta?.tags.system || []), (next) =>
                set({ tag_system: next || null }),
              )}
              {menuSelect("Channel", filters.tag_channel, asOptions(meta?.tags.channel || []), (next) =>
                set({ tag_channel: next || null }),
              )}
              {menuSelect(
                "Priority",
                (filters.priority || [])[0],
                Array.from(new Set((meta?.priorities || []).map((priority) => cleanTaskPriorityText(priority)))).map((priority) => ({ value: priority, label: priority })),
                (next) => set({ priority: next ? [next as TaskPriority] : [] }),
              )}
              {menuSelect(
                "Data state",
                filters.sync_status,
                asOptions(meta?.sync_statuses || []),
                (next) => set({ sync_status: (next || null) as TaskFilters["sync_status"] }),
              )}
            </div>
          )}
        </div>

        <div className="flex-1" />

        {/* ── Count & actions ────────────────────────────────── */}
        <span className="text-[11px] font-medium tabular-nums text-dark-text3">
          {loading ? "Loading…" : `${total} task${total === 1 ? "" : "s"}`}
        </span>

        {anyActive > 0 && (
          <button type="button" onClick={clearAll} className={PILL} title="Clear every filter">
            <X size={11} />
            Clear
          </button>
        )}

        <button type="button" onClick={onRefresh} className={PILL} title="Reload from the server" aria-busy={loading} disabled={loading}>
          <RotateCw size={11} />
        {loading && <span className="sr-only">Working…</span>}</button>

        {meta && !isEmployee && (
          <a href="/api/v1/tasks/export/csv" className={PILL} title="Download as CSV">
            <Download size={11} />
          </a>
        )}
      </div>
    </div>
  );
}
