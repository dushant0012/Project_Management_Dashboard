import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import type { SopTask } from "../../../lib/api";
import { encodeTaskChoice, type TrackerDepartmentGroup } from "../trackerTasks";

/* ── The First Overview task picker ────────────────────────────────────────
 * Which task's sections the First Overview canvas is bound to — chosen from
 * BOTH sources the SOP dashboard has: its own Listings SOP sheet, and every
 * department in the Responsibility Tracker (Customer Service, Content,
 * Finance, …). Picking a department's task here is what lets its popup's
 * details be put on the canvas without leaving this tab to go and open that
 * department first.
 *
 * A native <select> did this before and could not be made to read well: an
 * <optgroup> cannot carry a colour, a count or a search, and with a dozen
 * departments and a few hundred rows behind them the list was a wall of
 * identical text. This is the same control the Push to Overview menu is —
 * trigger plus popover, click-away and Escape — so the two sit on one row
 * looking like one family rather than a styled button beside an OS widget.
 */

/* One tone per department. Colour is a far faster "which group is this" cue
   than reading the word, and it keeps a task's origin visible on the trigger
   after the menu is closed. Light and dark are a PAIR: a 300-weight ink
   chosen for dark is unreadable on the light sheet.
   Every class is spelled out in full — a string assembled at runtime is
   invisible to Tailwind's static scan and would ship no CSS at all. */
const TONES = [
  "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300",
  "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300",
  "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
  "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
  "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300",
  "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700 dark:border-fuchsia-500/40 dark:bg-fuchsia-500/15 dark:text-fuchsia-300",
  "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300",
];
/* The tracker's departments are not a fixed list — one can be added to the
   sheet at any time — so the tone is derived from the NAME rather than a
   hand-kept map that a new department would fall out of. Same name, same
   colour, every session. */
const toneFor = (name: string) => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return TONES[hash % TONES.length];
};

/** The label the SOP sheet's own tasks are grouped under. Named, not blank:
 *  beside a dozen department groups an unlabelled one reads as a mistake. */
const SHEET_GROUP = "SOP Sheet";

type Row = { department: string | null; task: string; value: string };

export default function FirstOverviewTaskPicker({
  sheetTasks,
  groups,
  value,
  onChange,
  loading = false,
  error = null,
}: {
  /** Tasks from the Listings SOP sheet — the dashboard's own source. */
  sheetTasks: SopTask[];
  /** Every department's tasks from the Responsibility Tracker. */
  groups: TrackerDepartmentGroup[];
  /** The stored choice: a bare task name for the sheet, `Department::Task`
   *  for the tracker. */
  value: string;
  onChange: (next: string) => void;
  loading?: boolean;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrap = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  /* Click-away and Escape — the same pair the Push to Overview menu uses, so
     both controls on this row dismiss identically. */
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /* Opening lands the caret in the search box: with several hundred tasks
     behind a dozen departments, typing is the fast path and it should not cost
     a second click to reach. The query is cleared on close so the menu never
     re-opens already filtered by something typed minutes ago. */
  useEffect(() => {
    if (open) searchRef.current?.focus();
    else setQuery("");
  }, [open]);

  /* One flat list of every choice, built once. The search then filters this
     rather than re-walking both sources per keystroke. */
  const allRows = useMemo<Row[]>(() => [
    ...sheetTasks.map(t => ({ department: null, task: t.task, value: t.task })),
    ...groups.flatMap(g =>
      g.tasks.map(t => ({
        department: g.department,
        task: t.task,
        value: encodeTaskChoice(g.department, t.task),
      })),
    ),
  ], [sheetTasks, groups]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q
      ? allRows.filter(r => r.task.toLowerCase().includes(q) || (r.department ?? SHEET_GROUP).toLowerCase().includes(q))
      : allRows;
    /* Regrouped AFTER filtering, so a department whose every task was typed
       away takes its heading with it instead of leaving an empty label. */
    const out: { department: string; rows: Row[] }[] = [];
    for (const r of rows) {
      const name = r.department ?? SHEET_GROUP;
      const last = out[out.length - 1];
      if (last && last.department === name) last.rows.push(r);
      else out.push({ department: name, rows: [r] });
    }
    return out;
  }, [allRows, query]);

  /* Only a TRACKER task names its department on the trigger. The SOP sheet is
     this dashboard's own default source, so labelling it there says nothing a
     reader did not already assume — the label only earns its space when it
     distinguishes one "Daily Check" from another department's. */
  const current = allRows.find(r => r.value === value) ?? null;

  return (
    <div ref={wrap} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Choose which task this canvas is built from"
        className={`group inline-flex h-8 max-w-[280px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[11px] font-semibold transition-all duration-200 ease-out active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          open
            ? "border-indigo-300 bg-dark-bg2 text-dark-text shadow-sm dark:border-dark-accent/50"
            : "border-dark-border bg-dark-bg2 text-dark-text hover:border-indigo-300 hover:bg-indigo-50/50 dark:hover:border-dark-accent/40 dark:hover:bg-dark-accent/[0.06]"
        }`}
      >
        {/* The department, quietly, as a prefix — not a coloured pill. The
            trigger sits beside three other controls on one row; a second badge
            of chrome there competed with all of them, and the one thing a
            reader needs from it is WHICH task is on the canvas. Colour still
            does its job inside the menu, where the grouping is the point. */}
        {current?.department && (
          <span className="hidden shrink-0 text-dark-text3 sm:inline">{current.department} ·</span>
        )}
        <span className="min-w-0 flex-1 truncate text-left">{current?.task ?? "Select a task…"}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="listbox"
          /* Right-aligned: the control sits at the right end of its row, and a
             left-aligned panel would hang off the canvas. `max-w-[calc(100vw-2rem)]`
             keeps it on screen on a phone, where 320px plus margins would not
             fit. */
          className="absolute right-0 top-full z-50 mt-2 w-[320px] max-w-[calc(100vw-2rem)] origin-top-right overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl"
        >
          <div className="border-b border-dark-border/70 p-2">
            <div className="flex h-8 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg px-2 focus-within:border-indigo-400">
              <Search className="h-3.5 w-3.5 shrink-0 text-dark-text3" />
              <input
                ref={searchRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search tasks or departments…"
                className="min-w-0 flex-1 bg-transparent text-[11px] text-dark-text outline-none placeholder:text-dark-text3"
              />
            </div>
          </div>

          {/* ONE scroller, and it keeps its scroll to itself: without
              `overscroll-contain` reaching the end of this list carries on
              scrolling the canvas behind it. */}
          <div className="max-h-[320px] overflow-y-auto overscroll-contain p-1.5"><PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="departments" kind="list" rows={3} />}>{<>
            {shown.map(group => (
              <div key={group.department} className="mb-1 last:mb-0">
                {/* Sticky, so the department a row belongs to stays legible
                    while scrolling through a long one. */}
                <div className="sticky top-0 z-10 -mx-1.5 bg-dark-bg2/95 px-1.5 py-1 backdrop-blur-[2px]">
                  <span className={`inline-flex items-center gap-1 rounded border px-2 py-[2px] text-[9.5px] font-black uppercase tracking-wider ${toneFor(group.department)}`}>
                    {group.department}
                    <span className="opacity-60">{group.rows.length}</span>
                  </span>
                </div>
                {group.rows.map(row => {
                  const active = row.value === value;
                  return (
                    <button
                      key={row.value}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => { onChange(row.value); setOpen(false); }}
                      className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] font-medium transition-colors duration-150 ${
                        active
                          ? "bg-indigo-50 text-indigo-700 dark:bg-dark-accent/15 dark:text-dark-accent"
                          : "text-dark-text2 hover:bg-dark-bg3/70 hover:text-dark-text"
                      }`}
                    >
                      <Check className={`h-3.5 w-3.5 shrink-0 transition-opacity duration-150 ${active ? "opacity-100" : "opacity-0"}`} strokeWidth={3} />
                      <span className="min-w-0 flex-1 truncate">{row.task}</span>
                    </button>
                  );
                })}
              </div>
            ))}

            {/* Said inside the list, which is where the reader is looking when
                the departments they expect are not there yet. */}
            
            {!loading && error && (
              <p className="px-2 py-3 text-center text-[11px] text-amber-600 dark:text-amber-400">
                Departments unavailable — {error}
              </p>
            )}
            {!loading && !error && !shown.length && (
              <p className="px-2 py-3 text-center text-[11px] text-dark-text3">
                {query ? `Nothing matches “${query}”` : "No tasks to choose from yet"}
              </p>
            )}
          </>}</PageLoadingBoundary></div>
        </div>
      )}
    </div>
  );
}
