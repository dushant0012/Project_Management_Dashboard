/**
 * The record pop-up every v2 page shares.
 *
 * Built from the dashboard's own pop-up parts, so it looks and behaves like
 * the Master Template pop-up: the same header (breadcrumbs, kind pill, review
 * pill), the same tab bar, the same resizable window that remembers its size,
 * previous/next with an "n / N" counter — and the same Task Management tabs
 * (Subtasks, Checklist, Files & Sheets, Activity) linked to the open row.
 */
import { ChevronLeft, ChevronRight, ClipboardCheck, RotateCcw, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { RESIZE_HANDLES, useResizableDialog } from "../../components/customer-master/useResizableDialog";
import { useProductTaskTabs } from "../../components/custom-pages/useProductTaskTabs";
import { ProductPopupHeader, ProductPopupTabs } from "../../components/products/ProductPopupHeader";
import { PageOverlay } from "../../components/ui/PageOverlay";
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
  /** Small pills under the title (status, type…). */
  subtitle?: (row: TreeRow) => ReactNode;
  /** A picture for the header (e.g. the product photo). */
  imageOf?: (row: TreeRow) => string | undefined;
  /** The Task Management key for a row; when given, the task tabs appear. */
  taskStyle?: (row: TreeRow) => string;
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

function RecordDialog({ ctx, tabs, sequence, context, kindOf, subtitle, imageOf, taskStyle, requestedTab, onOpen, onClose, design }: Props & { ctx: NonNullable<Props["ctx"]> }) {
  const { row } = ctx;
  const dialog = useResizableDialog(true, "tdo.v2.recordDialogSize.v1");
  const [tabKey, setTabKey] = useState<string>("");

  const taskTabs = useProductTaskTabs(row.fields as Record<string, unknown>, {
    sourceKey: ctx.page,
    taskStyle: taskStyle?.(row) ?? "",
    recordTitle: row.title,
  });

  useEffect(() => {
    if (requestedTab) setTabKey(requestedTab.key);
  }, [requestedTab]);

  const full: PopupContext = { ...ctx, openRow: onOpen, openTab: setTabKey };
  const pageTabs = tabs.filter((t) => !t.when || t.when(row));
  const sourceTabs = [
    ...pageTabs.map((t) => ({ id: t.key, label: t.label, icon: t.icon, badge: t.badge?.(full), content: () => t.render(full) })),
    ...(taskStyle ? taskTabs.map((t) => ({ id: t.id, label: t.label, icon: t.icon, badge: t.badge, content: () => t.content(setTabKey) })) : []),
  ];
  const layout = design?.popupTabs ?? [];
  const setting = (id: string) => layout.find(item => item.id === id);
  const sortedTabs = sourceTabs.filter(t => t.id === "overview" || !setting(t.id)?.hidden).sort((a, b) => {
    if (a.id === "overview") return -1;
    if (b.id === "overview") return 1;
    const index = (id: string) => { const i = layout.findIndex(item => item.id === id); return i < 0 ? layout.length : i; };
    return index(a.id) - index(b.id);
  });
  const embeddedTabs = sortedTabs.filter(t => t.id !== "overview" && setting(t.id)?.place === "overview");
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
  const kind = kindOf?.(row) ?? "Record";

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
          <ProductPopupHeader
            title={row.title}
            context={context}
            kind={
              <span className="tm-pillbtn">
                <ClipboardCheck size={13} />
                {kind}
              </span>
            }
            subtitle={subtitle?.(row)}
            image={
              imageOf?.(row) ? (
                <a href={imageOf(row)} target="_blank" rel="noreferrer" className="shrink-0">
                  <img src={imageOf(row)} alt={row.title} className="h-16 w-12 rounded-lg object-cover object-top ring-1 ring-slate-200 dark:ring-dark-border" />
                </a>
              ) : undefined
            }
            navigation={
              sequence.length > 1 && index >= 0 ? (
                <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-dark-border dark:bg-dark-bg">
                  <button type="button" onClick={() => prev && onOpen(prev)} disabled={!prev} title="Previous (↑)" aria-label="Previous row" className={navButton}>
                    <ChevronLeft size={16} />
                  </button>
                  <span className="border-x border-slate-200 px-2.5 text-[11px] font-semibold tabular-nums text-slate-500 dark:border-dark-border dark:text-dark-text3">
                    {index + 1} / {sequence.length}
                  </span>
                  <button type="button" onClick={() => next && onOpen(next)} disabled={!next} title="Next (↓)" aria-label="Next row" className={navButton}>
                    <ChevronRight size={16} />
                  </button>
                </div>
              ) : undefined
            }
            actions={
              <>
                <button type="button" onClick={dialog.reset} title="Reset size" aria-label="Reset modal size" className={iconButton}>
                  <RotateCcw size={16} />
                </button>
                <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close modal" className={iconButton}>
                  <X size={17} />
                </button>
              </>
            }
          />
          <ProductPopupTabs tabs={allTabs.map(({ id, label, icon, badge }) => ({ id, label, icon, badge }))} active={active?.id ?? ""} onChange={setTabKey} ariaLabel="Record sections" />
          <main className="min-h-0 flex-1 overflow-y-auto bg-white p-5 dark:bg-dark-bg/35">{active?.content()}{active?.id === "overview" && embeddedTabs.map(tab => <section key={tab.id} className="mt-6 border-t border-dark-border pt-4" data-master-overview-tab={tab.id}><h3 className="mb-3 text-sm font-semibold">{tab.label}</h3>{tab.content()}</section>)}</main>
        </div>
      </div>
    </PageOverlay>
  );
}
