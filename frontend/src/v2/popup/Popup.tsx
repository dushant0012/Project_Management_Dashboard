/**
 * The record pop-up every v2 page shares.
 *
 * Built from the dashboard's own pop-up parts, so it looks and behaves like
 * the Master Template pop-up: the same header (breadcrumbs, kind pill, review
 * pill), the same tab bar, the same resizable window that remembers its size,
 * previous/next with an "n / N" counter — and the same Task Management tabs
 * (Subtasks, Checklist, Files & Sheets, Activity) linked to the open row.
 */
import { ChevronLeft, ChevronRight, RotateCcw, X } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { SlotChips, useOverviewPins, type OverviewSlot } from "../ui/columnTools";
import { formatValue } from "../ui/format";

// The pop-up template's Subtasks tab: subtasks that collect time, who, flags, roadblocks and reports.
const RecordSubtasks = lazy(() => import("../tasks/SubtaskWork").then((m) => ({ default: m.RecordSubtasks })));

/** The one pop-up template every v2 pop-up uses. */
export const POPUP_TEMPLATE = "Master template";
import { RESIZE_HANDLES, useResizableDialog } from "../../components/customer-master/useResizableDialog";
import { useProductTaskTabs } from "../../components/custom-pages/useProductTaskTabs";
import { ProductTabIcon } from "../../components/products/ProductPopupHeader";
import { PageOverlay } from "../../components/ui/PageOverlay";
import { OfficialBadge } from "../ui/OfficialBadge";
import { PopupApproval } from "../../components/products/PanelApproval";
import { WorkLog } from "./sharedTabs";
import type { MasterLook } from "../../lib/masterShared";
import type { DateRange, FieldDef, TreeRow } from "../types";

/** Everything a pop-up tab gets to work with. */
export interface PopupContext {
  page: string;
  row: TreeRow;
  fields: FieldDef[];
  range: DateRange;
  /** Open another row in the same pop-up (e.g. a flow's email). */
  openRow: (row: TreeRow) => void;
  /** Switch to another tab of this pop-up (e.g. the task's Subtasks after creating it). */
  openTab: (key: string) => void;
  /** Page-specific extras a template passes down (e.g. audit findings). */
  extras: Record<string, unknown>;
}

export interface PopupTab {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Hide the tab for rows it doesn't apply to. */
  when?: (row: TreeRow) => boolean;
  badge?: (ctx: PopupContext) => ReactNode;
  render: (ctx: PopupContext) => ReactNode;
}

/** Task tab ids from useProductTaskTabs, so other tabs can jump to them. */
export const TASK_TAB = { subtasks: "product-task-steps", checklist: "product-task-checklist", files: "product-task-files", activity: "product-task-activity" } as const;

interface Props {
  design?: MasterLook;
  ctx: Omit<PopupContext, "openRow" | "openTab"> | null;
  tabs: PopupTab[];
  /** Rows in the order the table shows them, for previous/next. */
  sequence: TreeRow[];
  /** Page name for the breadcrumbs, e.g. "Email Marketing". */
  context: string;
  /** What kind of record this is, for the header pill (e.g. "Flow"). */
  kindOf?: (row: TreeRow) => string;
  /** The page carries its own status, so the header shows no review chip. */
  noReview?: boolean;
  /** Extra bits for the one header line (e.g. the MAIN TASK flag and the step number). */
  headerExtra?: (row: TreeRow) => ReactNode;
  /** Small pills under the title (status, type…). */
  subtitle?: (row: TreeRow) => ReactNode;
  /** A picture for the header (e.g. the product photo). */
  imageOf?: (row: TreeRow) => string | undefined;
  /** The Task Management key for a row; when given, the task tabs appear. */
  taskStyle?: (row: TreeRow) => string;
  /** For a row that is itself a task: its id, so the task tabs show exactly that task. */
  taskIdOf?: (row: TreeRow) => number | undefined;
  /** Leave out the "bring this tab to an overview" switches (e.g. a subtask's own pop-up). */
  noOverviewPins?: boolean;
  /** Puts something else in the 3rd tab, where the subtasks usually are, and renames it
   *  (a skill keeps Overview, Analytics, Files and Activity, but has a Skill tab instead of Tasks). */
  third?: { label: string; content: ReactNode };
  /** Ask the pop-up to open on this tab (changes each time it's set). */
  requestedTab?: { key: string; nonce: number } | null;
  onOpen: (row: TreeRow) => void;
  onClose: () => void;
}

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

export function Popup(props: Props) {
  if (!props.ctx) return null;
  return <RecordDialog {...props} ctx={props.ctx} />;
}

function RecordDialog({ ctx, tabs, sequence, context, kindOf, noReview, headerExtra, subtitle, imageOf, taskStyle, taskIdOf, noOverviewPins, third, requestedTab, onOpen, onClose, design }: Props & { ctx: NonNullable<Props["ctx"]> }) {
  const { row } = ctx;
  const dialog = useResizableDialog(true, "tdo.v2.recordDialogSize.v1");
  const [tabKey, setTabKey] = useState<string>("");

  const taskTabs = useProductTaskTabs(row.fields as Record<string, unknown>, {
    sourceKey: ctx.page,
    taskStyle: taskStyle?.(row) ?? "",
    recordTitle: row.title,
  }, { taskId: taskIdOf?.(row) });

  useEffect(() => {
    if (requestedTab) setTabKey(requestedTab.key);
  }, [requestedTab]);

  const full: PopupContext = { ...ctx, openRow: onOpen, openTab: setTabKey };
  const pins = useOverviewPins(ctx.page, Boolean(noOverviewPins));
  const pageTabs = tabs.filter((t) => !t.when || t.when(row));
  const rawTabs = [
    ...pageTabs.map((t) => ({ id: t.key, label: t.label, icon: t.icon, badge: t.badge?.(full), content: () => t.render(full) })),
    ...(taskStyle ? taskTabs.map((t) => ({ id: t.id, label: t.label, icon: t.icon, badge: t.badge, content: () => t.content(setTabKey) })) : []),
  ];
  // Work and Activity are the same thing (how the work is going), so with a task they live in Subtasks, the 3rd overview.
  const folded = taskStyle ? rawTabs.filter((t) => t.id === "work" || t.id === TASK_TAB.checklist) : [];
  // Activity is its own tab: how fast and how much work got done — the work log, then the task's activity.
  const activityRaw = rawTabs.find((t) => t.id === TASK_TAB.activity);
  const sourceTabs = rawTabs
    .filter((t) => !folded.includes(t))
    .map((t) => (taskStyle && t.id === TASK_TAB.activity && activityRaw ? { ...t, label: "Activity", content: () => <div className="space-y-5"><WorkLog {...full} part="log" />{activityRaw.content()}</div> } : t))
    .map((t) =>
      t.id === TASK_TAB.subtasks
        ? {
            ...t,
            label: third ? third.label : t.label,
            badge: third ? undefined : t.badge,
            content: () => <ThirdOverview ctx={full} pins={pins} folded={folded} noPins={Boolean(noOverviewPins)} subtasks={third ? third.content : <RecordSubtasks style={taskStyle!(row)} title={row.title} taskId={taskIdOf?.(row)} />} pinnedTabs={thirdTabs} />,
          }
        : t,
    );
  const layout = design?.popupTabs ?? [];
  const setting = (id: string) => layout.find(item => item.id === id);
  // A tab renamed in the template's pop-up settings shows its new name everywhere.
  const named = sourceTabs.map((t) => (setting(t.id)?.label ? { ...t, label: setting(t.id)!.label! } : t));
  const sortedTabs = named.filter(t => t.id === "overview" || !setting(t.id)?.hidden).sort((a, b) => {
    if (a.id === "overview") return -1;
    if (b.id === "overview") return 1;
    // A page's own tabs (not in the template's layout) sit right after Work.
    const workAt = layout.findIndex(item => item.id === "work");
    const index = (id: string) => { const i = layout.findIndex(item => item.id === id); return i >= 0 ? i : workAt >= 0 ? workAt + 0.5 : layout.length; };
    return index(a.id) - index(b.id);
  });
  // Tabs brought into the Overview: by the template's layout, or switched on for this page ("2nd overview").
  const embeddedTabs = sortedTabs.filter(t => t.id !== "overview" && (setting(t.id)?.place === "overview" || (!noOverviewPins && pins.secondTabs.includes(t.id))));
  // Tabs switched on for the 3rd overview show under the subtasks (read when the Subtasks tab renders).
  const thirdTabs = noOverviewPins ? [] : sortedTabs.filter((t) => t.id !== TASK_TAB.subtasks && t.id !== "overview" && pins.thirdTabs.includes(t.id));
  const allTabs = sortedTabs.filter(t => t.id === "overview" || setting(t.id)?.place !== "overview");
  const active = allTabs.find((t) => t.id === tabKey) ?? allTabs[0];

  const index = sequence.findIndex((r) => r.id === row.id);
  const prev = index > 0 ? sequence[index - 1] : null;
  const next = index >= 0 && index < sequence.length - 1 ? sequence[index + 1] : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowDown" && next) {
        e.preventDefault();
        onOpen(next);
      } else if (e.key === "ArrowUp" && prev) {
        e.preventDefault();
        onOpen(prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, onOpen, onClose]);

  const navButton = "grid h-8 w-8 place-items-center text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 disabled:pointer-events-none disabled:opacity-30 dark:text-dark-text2 dark:hover:bg-dark-bg3 dark:hover:text-dark-text";
  const iconButton = "grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text";

  return (
    <PageOverlay>
      <div className={`theme-overlay fixed inset-y-0 z-[10040] flex ${design?.popup === "side" ? "justify-end" : "justify-center"} items-center bg-slate-900/45 ${design?.popup && design.popup !== "center" ? "p-0" : "p-4 sm:p-6"} backdrop-blur-lg backdrop-saturate-150 dark:bg-slate-950/65`} onMouseDown={onClose}>
        <div
          ref={dialog.ref}
          role="dialog"
          aria-modal="true"
          aria-label={row.title}
          className={`relative flex min-h-0 min-w-0 max-h-full max-w-none flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-dark-border dark:bg-dark-bg2 ${dialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`}
          style={{ width: design?.popup === "full" ? "100%" : design?.popup === "side" ? "min(860px, 100%)" : dialog.size.w, height: design?.popup && design.popup !== "center" ? "100%" : dialog.size.h, borderRadius: design?.popup && design.popup !== "center" ? 0 : undefined, maxWidth: "100%", maxHeight: "100%" }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {(!design?.popup || design.popup === "center") && RESIZE_HANDLES.map((h) => (
            <div key={h.dir} onPointerDown={(e) => dialog.start(e, h.dir)} className={`absolute z-30 ${h.className}`} aria-hidden />
          ))}
          {/* One line: where you are, the name once, status, who has it — then the gold check. */}
          <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-slate-200 px-4 py-2.5 dark:border-dark-border">
            {sequence.length > 1 && index >= 0 && (
              <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-dark-border dark:bg-dark-bg">
                <button type="button" onClick={() => prev && onOpen(prev)} disabled={!prev} title="Previous (↑)" aria-label="Previous row" className={navButton}>
                  <ChevronLeft size={16} />
                </button>
                <button type="button" onClick={() => next && onOpen(next)} disabled={!next} title="Next (↓)" aria-label="Next row" className={navButton}>
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
            {imageOf?.(row) && (
              <a href={imageOf(row)} target="_blank" rel="noreferrer" className="shrink-0">
                <img src={imageOf(row)} alt={row.title} className="h-9 w-7 rounded object-cover object-top ring-1 ring-slate-200 dark:ring-dark-border" />
              </a>
            )}
            <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-slate-500 dark:text-dark-text3">
              <span className="h-2 w-2 shrink-0 rounded-sm bg-violet-500" />
              <span className="shrink-0">{context}</span>
              <ChevronRight size={12} aria-hidden className="shrink-0" />
              <h2 className="min-w-0 truncate text-[17px] font-bold text-slate-900 dark:text-dark-text" title={row.title}>{row.title}</h2>
            </div>
            {!noReview && <PopupApproval kind={context ?? "detail"} label={(context ?? "Details").replace(/s$/, "")} />}
            {subtitle?.(row)}
            {headerExtra?.(row)}
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {ctx.page !== "template" && <OfficialBadge iconOnly to="/master-template-v2?panel=popup" />}
              <button type="button" onClick={dialog.reset} title="Reset size" aria-label="Reset modal size" className={iconButton}>
                <RotateCcw size={16} />
              </button>
              <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close modal" className={iconButton}>
                <X size={17} />
              </button>
            </span>
          </header>
          <TabBar
            tabs={allTabs}
            active={active?.id ?? ""}
            onChange={setTabKey}
            chips={
              !noOverviewPins && active && active.id !== "overview" ? (
                <span className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-500 dark:text-dark-text3" title="Show this whole tab on an overview too">
                  Show on
                  <SlotChips
                    isOn={(slot: OverviewSlot) => pins[`${slot}Tabs` as const].includes(active.id)}
                    onToggle={(slot: OverviewSlot) => pins.toggleTab(slot, active.id)}
                    canEdit={pins.canEdit}
                    what="this tab"
                  />
                </span>
              ) : null
            }
          />
          <main className="min-h-0 flex-1 overflow-y-auto bg-white p-5 dark:bg-dark-bg/35">{active?.content()}{active?.id === "overview" && embeddedTabs.map(tab => <section key={tab.id} className="mt-6 border-t border-dark-border pt-4" data-master-overview-tab={tab.id}><h3 className="mb-3 text-[15px] font-semibold">{tab.label}</h3>{tab.content()}</section>)}</main>
        </div>
      </div>
    </PageOverlay>
  );
}

/** The pop-up's tab bar: soft pills with icons and counts, and the 1st / 2nd / 3rd switches for the open tab. */
function TabBar({ tabs, active, onChange, chips }: { tabs: { id: string; label: string; icon?: ReactNode; badge?: ReactNode }[]; active: string; onChange: (id: string) => void; chips: ReactNode }) {
  // One tab and nothing to switch: no bar at all (e.g. a subtask's one-page pop-up).
  if (tabs.length <= 1 && !chips) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/80 px-4 py-2 dark:border-dark-border dark:bg-dark-bg/60">
      <nav role="tablist" aria-label="Record sections" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-xl bg-slate-200/60 p-1 dark:bg-dark-bg3/70">
        {tabs.map((tab, i) => {
          const on = tab.id === active;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onChange(tab.id)}
              onKeyDown={(e) => {
                const next = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : -1;
                if (next < 0) return;
                e.preventDefault();
                onChange(tabs[next].id);
                e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[15px] font-semibold transition-all [&_svg]:h-[14px] [&_svg]:w-[14px] ${on ? "bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200 dark:bg-dark-bg2 dark:text-indigo-300 dark:ring-dark-border" : "text-slate-500 hover:bg-white/60 hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg2/60 dark:hover:text-dark-text"}`}
            >
              <ProductTabIcon label={tab.label} icon={tab.icon} />
              <span>{tab.label}</span>
              {tab.badge != null && <span className={`rounded-full px-1.5 text-[13px] tabular-nums ${on ? "bg-indigo-500/10" : "bg-slate-300/60 dark:bg-dark-bg"}`}>{tab.badge}</span>}
            </button>
          );
        })}
      </nav>
      {chips}
    </div>
  );
}

type PinsApi = ReturnType<typeof useOverviewPins>;

/** Subtasks as the pop-up's 3rd overview: numbers switched on for it, the subtasks sheet, tabs brought here, and all the reporting (work + activity). */
function ThirdOverview({ ctx, pins, folded, subtasks, pinnedTabs, noPins }: { ctx: PopupContext; pins: PinsApi; folded: { id: string; label: string; content: () => ReactNode }[]; subtasks: ReactNode; pinnedTabs: { id: string; label: string; content: () => ReactNode }[]; noPins: boolean }) {
  const numbers = noPins ? [] : pins.third.map((k) => ctx.fields.find((f) => f.key === k)).filter((f): f is NonNullable<typeof f> => Boolean(f));
  return (
    <div className="space-y-5">
      {numbers.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {numbers.map((f) => {
            const v = ctx.row.fields[f.key];
            const prev = ctx.row.prev?.[f.key];
            const change = typeof v === "number" && typeof prev === "number" && prev ? ((v - prev) / Math.abs(prev)) * 100 : null;
            return (
              <div key={f.key} className="rounded-xl border border-dark-border bg-dark-bg2 px-3 py-2">
                <div className="flex items-center justify-between gap-1 text-[13px] font-bold uppercase tracking-wide text-dark-text3">
                  <span className="truncate">{f.label}</span>
                  {pins.canEdit && <button type="button" onClick={() => void pins.toggle("third", f.key)} title="Remove from the 3rd overview" className="text-dark-text3 hover:text-red-500">×</button>}
                </div>
                <div className="text-[17px] font-bold tabular-nums text-dark-text">{formatValue(f.type, v)}</div>
                {change !== null && <div className={`text-[13px] tabular-nums ${change >= 0 ? "text-emerald-600" : "text-red-600"}`}>{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(0)}%</div>}
              </div>
            );
          })}
        </div>
      )}
      <Suspense fallback={<p className="text-[15px] text-dark-text3">Loading…</p>}>{subtasks}</Suspense>
      {pinnedTabs.map((t) => (
        <section key={t.id} className="border-t border-dark-border pt-4">
          <h3 className="mb-3 text-[15px] font-semibold">{t.label}</h3>
          {t.content()}
        </section>
      ))}
      {folded.map((t) => (
        <section key={t.id} className="border-t border-dark-border pt-3">
          {t.id === "work" ? <WorkLog {...ctx} part="form" /> : t.content()}
        </section>
      ))}
    </div>
  );
}
