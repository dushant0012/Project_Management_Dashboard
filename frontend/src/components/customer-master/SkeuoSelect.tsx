import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";

/* ── SkeuoSelect ──────────────────────────────────────────────────────────
 * A small dressed-up dropdown for the Styles Bought filters.
 *
 * A native <select> cannot be styled past its box — no gradient, no inset
 * highlight, no coloured active row — and its popup is drawn by the OS, so the
 * two filters would never match each other. This is a button plus a popover:
 * same behaviour, fully themeable, and both filters end up visibly siblings.
 *
 * The skeuomorphic treatment is three cheap layers, not decoration for its own
 * sake: a top-lit gradient so the control reads as raised, a 1px inset
 * highlight along the top edge for the light source, and a soft drop shadow
 * that deepens on hover and collapses when the popover is open — so the button
 * looks pressed exactly while it is.
 */

export type SkeuoOption = {
  value: string;
  label: string;
  hint?: string;
  /* An optional heading this option sits under. Consecutive options sharing one
     `section` are drawn beneath a single label, so a list of fifteen — days,
     ranges and statuses in one menu — reads as three short lists instead of one
     long one. Options without a section are drawn exactly as before, so every
     other menu in the app is untouched. */
  section?: string;
};

const TONES = {
  violet: {
    face: "from-violet-500/[0.14] to-violet-500/[0.04] border-violet-500/35 text-violet-700 dark:text-violet-200",
    icon: "text-violet-600 dark:text-violet-300",
    active: "bg-violet-50 text-violet-700 dark:bg-violet-500/20 dark:text-violet-100",
    ring: "focus-visible:ring-violet-500/40",
  },
  amber: {
    face: "from-amber-500/[0.16] to-amber-500/[0.04] border-amber-500/35 text-amber-800 dark:text-amber-200",
    icon: "text-amber-600 dark:text-amber-300",
    active: "bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-100",
    ring: "focus-visible:ring-amber-500/40",
  },
  indigo: {
    face: "from-indigo-500/[0.14] to-indigo-500/[0.04] border-indigo-500/35 text-indigo-700 dark:text-indigo-200",
    icon: "text-indigo-600 dark:text-indigo-300",
    active: "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-100",
    ring: "focus-visible:ring-indigo-500/40",
  },
  emerald: {
    face: "from-emerald-500/[0.14] to-emerald-500/[0.04] border-emerald-500/35 text-emerald-700 dark:text-emerald-200",
    icon: "text-emerald-600 dark:text-emerald-300",
    active: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-100",
    ring: "focus-visible:ring-emerald-500/40",
  },
  sky: {
    face: "from-sky-500/[0.14] to-sky-500/[0.04] border-sky-500/35 text-sky-700 dark:text-sky-200",
    icon: "text-sky-600 dark:text-sky-300",
    active: "bg-sky-50 text-sky-700 dark:bg-sky-500/20 dark:text-sky-100",
    ring: "focus-visible:ring-sky-500/40",
  },
  rose: {
    face: "from-rose-500/[0.14] to-rose-500/[0.04] border-rose-500/35 text-rose-700 dark:text-rose-200",
    icon: "text-rose-600 dark:text-rose-300",
    active: "bg-rose-50 text-rose-700 dark:bg-rose-500/20 dark:text-rose-100",
    ring: "focus-visible:ring-rose-500/40",
  },
  slate: {
    face: "from-slate-500/[0.10] to-slate-500/[0.02] border-dark-border text-dark-text2",
    icon: "text-dark-text3",
    active: "bg-slate-100 text-slate-800 dark:bg-dark-bg3 dark:text-dark-text",
    ring: "focus-visible:ring-slate-400/40",
  },
} as const;

export function SkeuoSelect({
  value,
  options,
  onChange,
  tone = "violet",
  icon,
  ariaLabel,
  widthClass = "w-[168px]",
  emptyLabel = "No options",
  searchable = false,
  searchPlaceholder = "Search...",
  sizeClass = "h-7 text-[10px]",
  align = "right",
}: {
  value: string;
  options: SkeuoOption[];
  onChange: (value: string) => void;
  tone?: keyof typeof TONES;
  icon?: React.ReactNode;
  ariaLabel: string;
  widthClass?: string;
  emptyLabel?: string;
  /** Adds a search box above the list. Worth it past a dozen options — the
   *  country filter holds hundreds, and scrolling to Guatemala is not a filter. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Every control in one bar passes the same value. That is what makes a row
   *  of these read as one set of filters rather than five near-misses. */
  sizeClass?: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const t = TONES.indigo;
  const selected = options.find(o => o.value === value);

  /* Matched on label AND value, so "US" finds the United States whether the
     list stores the name or the code. */
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searchable || !q) return options;
    return options.filter(o => `${o.label} ${o.value}`.toLowerCase().includes(q));
  }, [options, query, searchable]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Open onto the current choice rather than the top of a long list.
  useEffect(() => {
    if (!open) { setQuery(""); return; }
    setActive(Math.max(0, options.findIndex(o => o.value === value)));
    if (searchable) requestAnimationFrame(() => searchRef.current?.focus());
  }, [open, options, value, searchable]);

  const commit = (v: string) => { onChange(v); setOpen(false); };

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => {
          if (!open) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setActive(i => (i + 1) % Math.max(shown.length, 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive(i => (i - 1 + shown.length) % Math.max(shown.length, 1)); }
          else if (e.key === "Enter" && shown[active]) { e.preventDefault(); commit(shown[active].value); }
        }}
        className={`input-field group inline-flex cursor-pointer items-center gap-1.5 font-medium focus-visible:ring-2 ${t.ring} ${widthClass} ${sizeClass} ${open ? "border-indigo-500/50" : ""}`}
      >
        {icon && <span className="shrink-0 text-dark-text3">{icon}</span>}
        <span className="min-w-0 flex-1 truncate text-left">{selected?.label ?? emptyLabel}</span>
        <ChevronDown size={11} className={`shrink-0 text-dark-text3 transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute ${align === "left" ? "left-0" : "right-0"} top-[calc(100%+5px)] z-40 min-w-full overflow-hidden rounded-md border border-slate-200 bg-white shadow-xl shadow-slate-900/10 dark:border-dark-border dark:bg-dark-bg2 dark:shadow-black/50`}
        >
          {searchable && (
            <div className="flex items-center gap-1.5 border-b border-slate-200 px-2.5 py-1.5 dark:border-dark-border">
              <Search size={11} className={`shrink-0 ${t.icon}`} />
              <input
                ref={searchRef}
                value={query}
                onChange={e => { setQuery(e.target.value); setActive(0); }}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="w-full min-w-[130px] bg-transparent text-[11px] font-semibold text-slate-700 outline-none placeholder:font-normal placeholder:text-slate-400 dark:text-dark-text dark:placeholder:text-dark-text3"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => { setQuery(""); searchRef.current?.focus(); }}
                  aria-label="Clear search"
                  className="shrink-0 cursor-pointer rounded p-0.5 text-slate-400 transition-colors duration-150 hover:text-slate-700 dark:text-dark-text3 dark:hover:text-dark-text"
                >
                  <X size={10} />
                </button>
              )}
            </div>
          )}
          <div className="max-h-64 overflow-auto py-1">
          {shown.length === 0 ? (
            <div className="px-3 py-3 text-center text-[10px] text-slate-400 dark:text-dark-text3">{query ? `Nothing matches "${query}"` : emptyLabel}</div>
          ) : shown.map((o, i) => (
            <Fragment key={o.value}>
            {/* A heading is drawn only where the section CHANGES, and never as
                the first thing a filtered search shows out of context. */}
            {o.section && o.section !== shown[i - 1]?.section && (
              <div className="px-3 pb-1 pt-2 text-[9px] font-bold uppercase tracking-wider text-slate-400 first:pt-1 dark:text-dark-text3">
                {o.section}
              </div>
            )}
            <button
              type="button"
              role="option"
              aria-selected={o.value === value}
              onMouseEnter={() => setActive(i)}
              onClick={() => commit(o.value)}
              className={`flex w-full cursor-pointer items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-[11px] font-semibold transition-colors duration-150 ${
                i === active ? t.active : "text-slate-700 dark:text-dark-text2"
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {/* The count as a chip rather than loose mono text: it is a
                  count of rows, and it lines up in a column down the menu
                  instead of floating at a different distance on every row.
                  `rounded-full` per the radius rule — this is a badge. */}
              {o.hint && (
                <span className="shrink-0 rounded-full border border-slate-200 bg-slate-100/70 px-1.5 py-[1px] font-mono text-[9px] font-bold tabular-nums text-slate-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3">
                  {o.hint}
                </span>
              )}
              {o.value === value && <Check size={11} className={`shrink-0 ${t.icon}`} />}
            </button>
            </Fragment>
          ))}
          </div>
        </div>
      )}
    </div>
  );
}
