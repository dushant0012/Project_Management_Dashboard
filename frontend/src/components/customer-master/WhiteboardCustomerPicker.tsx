import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search, UserRound, X } from "lucide-react";

/* ── the whiteboard's subject ──────────────────────────────────
 * A canvas of customer cards with no named customer is a canvas nobody can
 * trust, so the subject is stated rather than implied. This is the control
 * that states it.
 *
 * It replaces a bare `<select>`, which was the wrong control twice over. A
 * native select cannot be searched, and this list is as long as the page the
 * Overview tab has loaded — scrolling five hundred names to find one is not a
 * picker, it is a punishment. It also gave no account of itself when empty:
 * an empty `<select>` and a still-loading one look identical, which is exactly
 * the state the reader was stuck in with nothing on screen to explain it.
 *
 * The list it offers is the customers the Overview tab currently holds. That
 * is a real limit and the control says so out loud rather than quietly
 * offering a subset — the alternative would be a picker that claims to search
 * 11,500 customers and silently searches 500.
 *
 * The menu is portalled and pinned to the trigger, so it escapes the toolbar's
 * own overflow instead of being clipped by it.
 */

export interface PickerCustomer {
  customer_name: string;
  store?: string;
  customer_country?: string;
}

export default function WhiteboardCustomerPicker({
  customers, value, loading = false, onChange,
}: {
  customers: PickerCustomer[];
  value: string;
  loading?: boolean;
  onChange: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [box, setBox] = useState<{ top: number; left: number; width: number } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const names = useMemo(() => {
    const seen = new Set<string>();
    const out: PickerCustomer[] = [];
    for (const c of customers) {
      const name = (c?.customer_name || "").trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
    /* Preserve the order supplied by the Overview query. That list already
       carries the active column sort; alphabetising it here made First
       Overview silently ignore the sort selected on the customer table. */
    return out;
  }, [customers]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return names;
    return names.filter(c =>
      c.customer_name.toLowerCase().includes(q) ||
      (c.store || "").toLowerCase().includes(q) ||
      (c.customer_country || "").toLowerCase().includes(q),
    );
  }, [names, query]);

  /* Pin the menu under the trigger. Recomputed on scroll and resize, because a
     portalled menu does not move with the page on its own. */
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = trigger.current?.getBoundingClientRect();
      if (!r) return;
      setBox({
        top: r.bottom + 6,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 312)),
        width: Math.max(r.width, 300),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
    else setQuery("");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menu.current?.contains(t) || trigger.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);

  const picked = value.trim();

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Choose the customer this whiteboard describes"
        className={`input-field inline-flex h-9 max-w-[280px] cursor-pointer items-center gap-2 text-xs font-medium focus-visible:ring-2 focus-visible:ring-indigo-500 ${picked ? "border-indigo-500/40" : ""}`}
      >
        <UserRound size={13} aria-hidden className="shrink-0 opacity-70" />
        <span className="text-[9.5px] font-bold uppercase tracking-[0.08em] opacity-60">Showing</span>
        <span className="min-w-0 flex-1 truncate text-left">
          {picked || "Pick a customer"}
        </span>
        <ChevronDown size={13} aria-hidden className="shrink-0 opacity-60" />
      </button>

      {open && box && createPortal(
        <div
          ref={menu}
          role="listbox"
          aria-label="Customers"
          style={{ top: box.top, left: box.left, width: box.width }}
          className="fixed z-[120] flex max-h-[340px] flex-col overflow-hidden rounded-md border border-slate-200 bg-white shadow-[0_20px_44px_-14px_rgba(15,23,42,0.35)] dark:border-dark-border2 dark:bg-dark-bg2 dark:shadow-[0_20px_44px_-14px_rgba(0,0,0,0.75)]"
        >
          <div className="relative shrink-0 border-b border-slate-200 p-2 dark:border-dark-border">
            <Search size={13} aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search name, store or country…"
              className="h-[32px] w-full rounded-md border border-slate-200 bg-white pl-7 pr-2 text-[12px] text-slate-900 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
            {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="Whiteboard Customer Picker" kind="list" avatar rows={4} />}>{loading ? null : !names.length ? (
              /* Said plainly. This is the state that previously showed an empty
                 dropdown with no explanation at all. */
              <p className="px-3 py-6 text-center text-[11.5px] leading-relaxed text-slate-500 dark:text-dark-text3">
                No customers loaded yet.<br />
                Open the <span className="font-semibold text-slate-700 dark:text-dark-text2">Overview</span> tab
                first — this picker offers the customers it has fetched.
              </p>
            ) : !shown.length ? (
              <p className="px-3 py-6 text-center text-[11.5px] text-slate-500 dark:text-dark-text3">
                Nothing matches “{query}”.
              </p>
            ) : (
              shown.map(c => {
                const on = c.customer_name.toLowerCase() === picked.toLowerCase();
                return (
                  <button
                    key={c.customer_name}
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => { onChange(c.customer_name); setOpen(false); }}
                    className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                      on
                        ? "bg-indigo-50 dark:bg-indigo-500/15"
                        : "hover:bg-slate-100 dark:hover:bg-dark-bg3"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-[12px] font-semibold ${
                        on ? "text-indigo-800 dark:text-indigo-200" : "text-slate-800 dark:text-dark-text"
                      }`}>
                        {c.customer_name}
                      </span>
                      {(c.store || c.customer_country) && (
                        <span className="mt-0.5 block truncate text-[10.5px] text-slate-500 dark:text-dark-text3">
                          {[c.store, c.customer_country].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </span>
                    {on && <Check size={13} aria-hidden className="shrink-0 text-indigo-600 dark:text-indigo-300" />}
                  </button>
                );
              })
            )}</PageLoadingBoundary>}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 px-2.5 py-1.5 dark:border-dark-border">
            <span className="text-[10.5px] tabular-nums text-slate-500 dark:text-dark-text3">
              {shown.length} of {names.length} loaded
            </span>
            {picked && (
              <button
                type="button"
                onClick={() => { onChange(""); setOpen(false); }}
                className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] font-semibold text-slate-600 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-dark-text2 dark:hover:text-dark-text"
              >
                <X size={11} aria-hidden />
                Clear
              </button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
