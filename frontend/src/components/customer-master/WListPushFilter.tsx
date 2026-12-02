import { useEffect, useMemo, useRef, useState } from "react";
import { Check, LayoutGrid, Plus } from "lucide-react";
import type { PushedItem, Surface } from "../designer/details/pushedFields";
import { WLIST_FIELDS, WLIST_TAB_LABEL, WLIST_TAB_ORDER, fieldsForTab } from "./registry";
import type { WListFieldTab } from "./types";

/* ── Add Components ────────────────────────────────────────────
 * The Designer's Option 1 control, ported to the W List: a checklist of every
 * component with two independent toggles per row.
 *
 *   O1 = the Whiteboard tab's canvas
 *   O2 = the customer popup's own Overview tab
 *
 * Two surfaces, two toggles, one menu — which is what makes this a picture of
 * where every component currently lives rather than an "add" that leaves
 * removal somewhere else. Green means it is on that surface; pressing a green
 * chip takes it off again.
 *
 * `tab` scopes the list to one popup tab's components; omit it for the whole
 * catalogue, which is what the Whiteboard uses. Every field gets a row —
 * including each of the Link components — so nothing in the registry is
 * reachable from one surface but not the other.
 */

/** One chip per surface. Green and ticked when live, quiet and plussed when
 *  not — so a row reads as two independent switches, not one label. */
function SurfaceChip({ label, fieldLabel, active, onToggle }: {
  label: "Overview 1" | "Overview 2";
  fieldLabel: string;
  active: boolean;
  onToggle: () => void;
}) {
  const short = label === "Overview 1" ? "O1" : "O2";
  return (
    <button
      type="button"
      onClick={onToggle}
      title={active ? `Remove from ${label}` : `Add to ${label}`}
      aria-label={active ? `Remove ${fieldLabel} from ${label}` : `Add ${fieldLabel} to ${label}`}
      aria-pressed={active}
      className={`group/chip relative inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[10px] font-bold tracking-wide transition-all duration-200 ease-out active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
        active
          ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-700 shadow-[0_0_0_1px_rgba(16,185,129,0.15),0_0_10px_-2px_rgba(16,185,129,0.55)] dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-300 dark:shadow-[0_0_0_1px_rgba(52,211,153,0.15),0_0_12px_-2px_rgba(52,211,153,0.45)]"
          : "border-dark-border/70 bg-dark-bg/60 text-dark-text3 backdrop-blur-sm hover:border-dark-accent/40 hover:bg-dark-accent/[0.06] hover:text-dark-text2"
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

/* A tinted plate per group, so the section headings read as labels rather than
   as more shouting uppercase. Lighter weight than the row titles beneath them
   on purpose — a heading louder than its own content inverts the hierarchy. */
/* One tone per group, used for BOTH the group heading and the icon plate on
   every row inside it — so a row is visibly a member of its group even once
   the heading has scrolled out of sight. */
const GROUP_TONE: Record<string, string> = {
  /* Customer Details now holds nine rows — the whole box plus each field on its
     own. Without a tone of its own it fell through to the neutral fallback and
     read as an ungrouped pile at the top of the menu, which is exactly the
     group that most needs a heading. */
  /* Orange, not indigo: the blue read as the app's accent colour, so Customer
     Info looked like a selected state rather than a group. */
  profile:   "border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300",
  reach:     "border-cyan-200 bg-cyan-50 text-cyan-700 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300",
  work:      "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  analytics: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300",
  notes:     "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-300",
};
/* A "Main" row pushes a WHOLE tab. It wears the app's own indigo accent in
   every group, a step stronger than the group tints, so "this takes the
   whole tab" reads at a glance within the company palette. */
const WHOLE_TAB_TONE =
  "border-indigo-400/60 bg-indigo-500/15 text-indigo-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-indigo-400/40 dark:bg-indigo-500/20 dark:text-indigo-200";
const GROUP_FALLBACK =
  "border-slate-200 bg-slate-100 text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2";

export default function WListPushFilter({
  overview1Items, overview2Items, onToggle, tab, label = "Add Components",
}: {
  /** What is currently on the Whiteboard canvas. */
  overview1Items: PushedItem[];
  /** What is currently on the popup's Overview tab. */
  overview2Items: PushedItem[];
  onToggle: (surface: Surface, fieldId: string) => void;
  tab?: WListFieldTab;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);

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

  const groups = useMemo(() => (
    tab
      ? [{ tab, fields: fieldsForTab(tab) }]
      : WLIST_TAB_ORDER.map(t => ({ tab: t, fields: fieldsForTab(t) })).filter(g => g.fields.length)
  ), [tab]);

  /* How many of the listed components are live on either surface — shown on
     the trigger, so the state is readable without opening the menu. */
  const count = WLIST_FIELDS.filter(f => on1.has(f.id) || on2.has(f.id)).length;

  return (
    <div ref={wrap} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Add or remove components on either Overview"
        className={`btn-secondary group inline-flex h-9 cursor-pointer items-center gap-1.5 px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          open
            ? "border-indigo-500/50 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
            : ""
        }`}
      >
        <LayoutGrid className="h-3.5 w-3.5 transition-transform duration-200 group-hover:rotate-3" />
        <span>{label}</span>
        {count > 0 && (
          <span className="ml-0.5 inline-flex h-4 shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 text-[9px] font-black text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
            </span>
            {count}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div
            role="menu"
            className="absolute right-0 top-full z-[61] mt-2 w-[340px] max-w-[calc(100vw-2rem)] origin-top-right animate-expand-down overflow-hidden rounded-2xl border border-dark-border2/80 bg-dark-bg2/95 p-1.5 shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_20px_50px_-12px_rgba(0,0,0,0.45)] backdrop-blur-xl [animation-fill-mode:both] dark:shadow-[0_1px_0_rgba(255,255,255,0.05)_inset,0_20px_50px_-12px_rgba(0,0,0,0.65)]"
          >
            <div className="flex items-center justify-between gap-2 border-b border-dark-border/60 px-2.5 pb-2 pt-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">
                Pin components
              </span>
              {/* What O1 and O2 mean, said once, where the chips are. */}
              <span className="flex items-center gap-1 text-[9px] font-semibold text-dark-text3">
                <span className="rounded-full border border-dark-border/70 px-1.5 py-0.5">O1 Whiteboard</span>
                <span className="rounded-full border border-dark-border/70 px-1.5 py-0.5">O2 Popup</span>
              </span>
            </div>

            <div className="max-h-80 space-y-0.5 overflow-y-auto py-1">
              {groups.map((group, i) => (
                <div
                  key={group.tab}
                  className={i > 0 ? "mt-1.5 border-t border-dark-border/50 pt-1.5" : ""}
                >
                  <div className="px-1.5 pb-1 pt-1">
                    <span
                      className={`inline-flex items-center rounded-md border px-2 py-[3px] text-[9.5px] font-semibold uppercase tracking-[0.07em] ${
                        GROUP_TONE[group.tab] ?? GROUP_FALLBACK
                      }`}
                    >
                      {WLIST_TAB_LABEL[group.tab]}
                    </span>
                  </div>

                  {group.fields.map(field => {
                    const live = on1.has(field.id) || on2.has(field.id);
                    const tone = GROUP_TONE[group.tab] || GROUP_FALLBACK;
                    return (
                    <div
                      key={field.id}
                      className="group/row flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-dark-bg3/60"
                    >
                      {/* The icon plate wears its GROUP's colour rather than one
                          grey for everything, so a row still says which tab it
                          came from once the heading has scrolled away, and the
                          menu reads as coloured families instead of one long
                          grey list. Emerald overrides it while the component is
                          live, because "is it on" outranks "where is it from". */}
                      <span
                        className={`grid h-7 w-7 shrink-0 place-items-center rounded-md border shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] transition-all duration-150 group-hover/row:scale-105 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] motion-reduce:transform-none ${
                          live
                            ? "border-emerald-400/45 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : field.wholeTab ? WHOLE_TAB_TONE : tone
                        }`}
                      >
                        <field.Icon className="h-3.5 w-3.5" />
                      </span>

                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        {/* The label is a PILL, matching the Columns menu and the
                            sheet's own header plates — one visual language for
                            "this names a thing you can switch on". A whole-tab
                            row is bolder and wears its group's colour, so it
                            reads as a different KIND of entry from the fields
                            listed under it rather than just another row. */}
                        <span
                          /* Every label wears its group's colour — a Customer Info
                             field should look as much a part of Customer Info as
                             the whole-tab row above it, and a neutral grey pill
                             made those rows look like leftovers. The whole-tab
                             row is the same colour but louder: bold, uppercase
                             and tinted, so the two are told apart by WEIGHT
                             rather than by belonging to different families. */
                          className={`min-w-0 truncate rounded-md border px-2 py-0.5 text-[11px] tracking-tight ${
                            field.wholeTab
                              ? `${WHOLE_TAB_TONE} font-bold uppercase tracking-wider`
                              : `${tone} font-semibold opacity-80`
                          }`}
                          title={field.wholeTab ? `${field.label} — pushes everything on the tab` : field.label}
                        >
                          {field.menuLabel ?? field.label}
                          {field.wholeTab && <span aria-hidden> *</span>}
                        </span>
                      </span>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <SurfaceChip
                          label="Overview 1"
                          fieldLabel={field.label}
                          active={on1.has(field.id)}
                          onToggle={() => onToggle("overview1", field.id)}
                        />
                        {/* A permanent card is always on Overview 2, so there is
                            no toggle to offer there — but it is an ordinary,
                            addable component on the Whiteboard, which is why it
                            keeps its Overview 1 chip. Showing a dead "on" toggle
                            would invite a click that cannot do anything. */}
                        {!field.permanent && (
                          <SurfaceChip
                            label="Overview 2"
                            fieldLabel={field.label}
                            active={on2.has(field.id)}
                            onToggle={() => onToggle("overview2", field.id)}
                          />
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
