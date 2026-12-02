import { useEffect, useMemo, useRef, useState } from "react";
import { Check, LayoutGrid, Plus } from "lucide-react";
import type { PushedItem, Surface } from "../../designer/details/pushedFields";
import { SOP_FIELDS, SOP_TAB_LABEL, SOP_TAB_ORDER, sopFieldsForTab } from "./registry";
import type { SopFieldTab } from "./types";

/* ── "Push to Overview" ────────────────────────────────────────────────────
 * The Designer's Option 1 control, brought to SOP with BOTH of its surfaces:
 *
 *   01 = the SOP dashboard's "First Overview" department tab
 *   02 = this popup's own Overview tab
 *
 * Two independent toggles per row, so the menu is a picture of where every
 * component currently lives rather than an "add" whose removal lives somewhere
 * else. Green and ticked means it is on that surface; pressing a green chip
 * takes it off again.
 *
 * This used to carry ONE toggle, because SOP had a single Overview surface and
 * a second button that could only repeat the first would have implied a
 * destination that did not exist. The First Overview tab is that second
 * destination, so the pair is now real.
 *
 * `tab` scopes the list to a single drawer tab's components — which is what
 * every tab in the popup passes, so opening the menu from Asset offers Asset's
 * components and nothing else. Omitting it lists the whole catalogue, grouped
 * by source tab, which is what the Overview surfaces themselves use: Overview
 * is a destination, never a source, so it has no components of its own to scope
 * to.
 */

/** One chip per surface. Green and ticked when live, quiet and plussed when
 *  not — so a row reads as two independent switches, not one label. */
function SurfaceChip({ surface, fieldLabel, active, onToggle }: {
  surface: Surface;
  fieldLabel: string;
  active: boolean;
  onToggle: () => void;
}) {
  const short = surface === "overview1" ? "01" : "02";
  const name = surface === "overview1" ? "First Overview" : "this popup's Overview";
  return (
    <button
      type="button"
      onClick={onToggle}
      title={active ? `Remove from ${name}` : `Add to ${name}`}
      aria-label={active ? `Remove ${fieldLabel} from ${name}` : `Add ${fieldLabel} to ${name}`}
      aria-pressed={active}
      className={`group/chip inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[10px] font-bold tracking-wide transition-all duration-200 ease-out active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
        active
          ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-700 dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-300"
          : "border-dark-border/70 bg-dark-bg/60 text-dark-text3 hover:border-dark-accent/40 hover:bg-dark-accent/[0.06] hover:text-dark-text2"
      }`}
    >
      {active ? (
        <Check className="h-3 w-3 shrink-0 transition-transform duration-200 group-hover/chip:scale-110" strokeWidth={3} />
      ) : (
        <Plus className="h-3 w-3 shrink-0 opacity-50 transition-all duration-200 group-hover/chip:scale-110 group-hover/chip:opacity-100" strokeWidth={3} />
      )}
      {short}
    </button>
  );
}

/* One tone per source tab. Colour is a far faster "which group is this" cue
   than reading the word, and it ties each heading to the section it came from.
   Light and dark are a PAIR — a 300-weight ink chosen for dark is unreadable on
   the light sheet. */
const GROUP_TONE: Record<string, string> = {
  asset:     "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300",
  sop:       "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300",
  workflow:  "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300",
  activity:  "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
  history:   "border-slate-300 bg-slate-100 text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2",
  resources: "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300",
  insight:   "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
};
const GROUP_FALLBACK =
  "border-slate-200 bg-slate-100 text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2";

export default function SopPushFilter({
  overview1Items,
  overview2Items,
  onToggle,
  availableTabs,
  tab,
  /* "Add Components" on an Overview surface — the whole catalogue, which is
     what the Designer and the W List popup both call it there. A tab that
     scopes the menu to its own pieces passes "Push to Overview" instead, so
     all three dashboards name the same control the same way. */
  label = "Add Components",
  canEdit = true,
}: {
  /** What is currently on the First Overview canvas. */
  overview1Items: PushedItem[];
  /** What is currently on this popup's own Overview tab. */
  overview2Items: PushedItem[];
  onToggle: (surface: Surface, fieldId: string) => void;
  /** The tabs this popup actually has. A component whose tab is absent is not
   *  offered — a task with no subtasks has no Workflow tab, and offering a
   *  Workflow card there would invent a section that does not exist. */
  availableTabs?: Set<string>;
  /** Scope the menu to ONE tab's components. Omit for the whole catalogue. */
  tab?: SopFieldTab;
  label?: string;
  canEdit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const editAccess = useRef(canEdit);
  editAccess.current = canEdit;
  useEffect(() => { if (!canEdit) setOpen(false); }, [canEdit]);

  /* Click-away and Escape. The old full-viewport catcher closed on a click but
     left the keyboard with no way out of the menu. */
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

  const on1 = useMemo(() => new Set(overview1Items.map(i => i.fieldId)), [overview1Items]);
  const on2 = useMemo(() => new Set(overview2Items.map(i => i.fieldId)), [overview2Items]);

  const has = (t: string) => !availableTabs || availableTabs.has(t);

  /* Scoped to the active tab, or the whole catalogue when no tab is given.
     Either way a tab the popup does not actually have is filtered out. */
  const groups = useMemo(() => (
    tab
      ? (has(tab) ? [{ tab, fields: sopFieldsForTab(tab) }] : [])
      : SOP_TAB_ORDER.filter(has).map(t => ({ tab: t, fields: sopFieldsForTab(t) }))
  ), [tab, availableTabs]).filter(g => g.fields.length);

  /* How many of the LISTED components are live on either surface — the count
     has to follow the same scope as the menu, or the trigger claims components
     the menu does not show. */
  const offered = useMemo(
    () => (tab ? sopFieldsForTab(tab) : SOP_FIELDS).filter(f => has(f.tab)),
    [tab, availableTabs],
  );
  const count = offered.filter(f => on1.has(f.id) || on2.has(f.id)).length;

  /* Nothing to offer — a task with no subtasks opening the menu from a tab
     whose only component is the workflow board. A trigger that opens an empty
     sheet is worse than no trigger. */
  if (!groups.length) return null;

  return (
    <div ref={wrap} className="relative shrink-0">
      <button
        type="button"
        disabled={!canEdit}
        onClick={() => { if (editAccess.current) setOpen(o => !o); }}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Push this tab's components to either Overview"
        className={`group inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border pl-2.5 pr-3 text-[11px] font-bold tracking-tight transition-all duration-200 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          open
            ? "border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-dark-accent/50 dark:bg-dark-accent/10 dark:text-dark-accent"
            : "border-dark-border bg-dark-bg2 text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-dark-border/80 dark:bg-dark-bg2/80 dark:text-dark-text3 dark:hover:text-dark-text2"
        }`}
      >
        <LayoutGrid className="h-3.5 w-3.5 transition-transform duration-200 group-hover:rotate-3" />
        <span>{label}</span>
        {count > 0 && (
          <span className="ml-0.5 inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-1.5 text-[9px] font-black text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
            {count}
          </span>
        )}
      </button>

      {open && canEdit && (
        <div
          role="menu"
          className="tdo-menu-in absolute right-0 top-full z-[61] mt-2 w-[340px] max-w-[calc(100vw-2rem)] origin-top-right overflow-hidden rounded-2xl border border-dark-border2/80 bg-dark-bg2/95 p-1.5 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.35)] backdrop-blur-xl dark:shadow-[0_20px_50px_-12px_rgba(0,0,0,0.65)]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-dark-border/60 px-2.5 pb-2 pt-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">
              Send to an Overview
            </span>
            {/* What 01 and 02 mean, said once, where the chips are. */}
            <span className="flex items-center gap-1 text-[9px] font-semibold text-dark-text3">
              <span className="rounded-full border border-dark-border/70 px-1.5 py-0.5">01 First</span>
              <span className="rounded-full border border-dark-border/70 px-1.5 py-0.5">02 Popup</span>
            </span>
          </div>

          <div className="max-h-80 space-y-0.5 overflow-y-auto py-1">
            {groups.map((group, i) => (
              <div
                key={group.tab}
                className={i > 0 ? "mt-1.5 border-t border-dark-border/50 pt-1.5" : ""}
              >
                {/* The heading sits at a LIGHTER weight than the rows beneath
                    it — a group label louder than its own contents inverts the
                    hierarchy. Dropped entirely when the menu is scoped to one
                    tab: the trigger was pressed FROM that tab, so naming it
                    again says nothing the reader does not already know. */}
                {!tab && (
                  <div className="px-1.5 pb-1 pt-1">
                    <span
                      className={`inline-flex items-center rounded-md border px-2 py-[3px] text-[9.5px] font-semibold uppercase tracking-[0.07em] ${
                        GROUP_TONE[group.tab] ?? GROUP_FALLBACK
                      }`}
                    >
                      {SOP_TAB_LABEL[group.tab]}
                    </span>
                  </div>
                )}

                {group.fields.map(field => (
                  <div
                    key={field.id}
                    className="flex items-center gap-2.5 rounded-xl px-2 py-2 transition-colors duration-150 hover:bg-dark-bg3/60"
                  >
                    <span
                      className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors duration-150 ${
                        on1.has(field.id) || on2.has(field.id)
                          ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                          : "border-dark-border/60 bg-dark-bg3/80 text-dark-text3"
                      }`}
                    >
                      <field.Icon className="h-3.5 w-3.5" />
                    </span>

                    <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-dark-text">
                      {field.label}
                    </span>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <SurfaceChip
                        surface="overview1"
                        fieldLabel={field.label}
                        active={on1.has(field.id)}
                        onToggle={() => { if (editAccess.current) onToggle("overview1", field.id); }}
                      />
                      <SurfaceChip
                        surface="overview2"
                        fieldLabel={field.label}
                        active={on2.has(field.id)}
                        onToggle={() => { if (editAccess.current) onToggle("overview2", field.id); }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
