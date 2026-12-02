import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";

/* ── Date & time pickers ──────────────────────────────────────────────────
 * The native <input type="date"> and <input type="time"> popups are drawn by
 * the browser, not the page: they ignore the theme entirely, so on a dark
 * popup they opened as a white OS panel with blue system chrome, and the two
 * controls did not even match each other. These are ordinary elements, so they
 * inherit the design system and the two read as one pair.
 *
 * Both share the same shell: a raised trigger, a popover that closes on
 * outside-click and Escape, and a footer of shortcuts. Nothing here needs a
 * date library — the arithmetic is a month grid and a clamp.
 */

const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const pad = (n: number) => String(n).padStart(2, "0");
const toDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Trigger skin, shared so the date and time fields are visibly siblings. */
const TRIGGER =
  "flex h-9 w-full cursor-pointer items-center gap-2 rounded-md border border-slate-300 bg-gradient-to-b from-white to-slate-50 px-2.5 text-[12px] font-semibold text-slate-800 " +
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1px_2px_rgba(15,23,42,0.06)] transition-[box-shadow,border-color] duration-150 " +
  "hover:border-teal-400 hover:shadow-[0_1px_2px_rgba(15,23,42,0.06),0_0_0_3px_rgba(13,148,136,0.08)] " +
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/35 disabled:cursor-not-allowed disabled:opacity-50 " +
  "dark:border-dark-border dark:from-dark-bg dark:to-dark-bg2 dark:text-dark-text dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";

/* Spatial glass: a translucent blurred ground, a lit hairline along the top
   edge where the light would catch, and an ambient shadow tinted with the
   accent rather than neutral grey — the three things that make a panel read as
   floating ABOVE the form instead of pasted onto it. */
const POPOVER =
  "absolute left-0 top-[calc(100%+6px)] z-50 rounded-xl border border-white/60 bg-white/80 p-3 " +
  "shadow-[0_20px_50px_-16px_rgba(13,148,136,0.35),0_8px_20px_-12px_rgba(15,23,42,0.25)] " +
  "ring-1 ring-inset ring-white/70 backdrop-blur-2xl backdrop-saturate-150 " +
  "dark:border-white/10 dark:bg-dark-bg2/75 dark:ring-white/10 " +
  "dark:shadow-[0_20px_50px_-16px_rgba(13,148,136,0.30),0_8px_24px_-12px_rgba(0,0,0,0.75)]";

/** Closes the popover on outside click / Escape. */
function useDismiss(open: boolean, close: () => void, popupRef?: React.RefObject<HTMLDivElement | null>) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !popupRef?.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); close(); ref.current?.querySelector("button")?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close, popupRef]);
  return ref;
}

/* ── Date ────────────────────────────────────────────────────────────── */

const NAV_BUTTON = "grid h-7 w-7 cursor-pointer place-items-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-800 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text";
const HEADER_BUTTON = "h-7 cursor-pointer rounded-md px-1.5 text-[12.5px] tracking-tight transition-colors duration-150 hover:bg-slate-100 dark:hover:bg-dark-bg3";
const GRID_CELL = "h-9 cursor-pointer rounded-md text-[11.5px] font-semibold transition-colors duration-150";
const GRID_ACTIVE = "bg-teal-600 text-white shadow-[0_2px_8px_-2px_rgba(13,148,136,0.65)]";
const GRID_IDLE = "text-slate-700 hover:bg-teal-50 hover:text-teal-700 dark:text-dark-text2 dark:hover:bg-teal-500/15 dark:hover:text-teal-200";
/** Year pages of 12 (…2016–2027, 2028–2039…), so any year is a click or two away. */
const yearPageStart = (year: number) => year - (((year % 12) + 12) % 12);

export function DateField({
  value, onChange, disabled, id, portal = false,
}: { value: string; onChange: (v: string) => void; disabled?: boolean; id?: string; portal?: boolean }) {
  const [open, setOpen] = useState(false);
  /* Clicking the month or year in the header swaps the day grid for a 3x4
     month or year grid in the same box, so jumping to 2021 stays inside the
     picker instead of opening a 30-row list. */
  const [view, setView] = useState<"days" | "months" | "years">("days");
  useEffect(() => { if (!open) setView("days"); }, [open]);
  const popupRef = useRef<HTMLDivElement>(null);
  const ref = useDismiss(open, () => setOpen(false), popupRef);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const choose = (day: string) => { if (!disabledRef.current) { onChange(day); setOpen(false); } };
  const selected = value || "";
  const today = toDay(new Date());

  // The month on show. Follows the selection when the field is reopened.
  const [cursor, setCursor] = useState(() => {
    const m = /^(\d{4})-(\d{2})/.exec(selected);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : new Date();
  });
  useEffect(() => {
    if (!open) return;
    const m = /^(\d{4})-(\d{2})/.exec(selected);
    setCursor(m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : new Date());
  }, [open, selected]);

  /* Six full weeks, always. A grid that changes height between months makes
     the popover jump as you page through it. */
  const cells = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [cursor]);

  const label = useMemo(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(selected);
    if (!m) return "Pick a date";
    return `${MONTHS[Number(m[2]) - 1].slice(0, 3)} ${Number(m[3])}, ${m[1]}`;
  }, [selected]);

  const popup = (
        <div className={`${portal ? "rounded-md border border-dark-border bg-dark-bg2 shadow-xl" : `${POPOVER} w-[268px]`} p-2.5`} role="dialog" aria-label="Choose a date">
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button" aria-label={view === "days" ? "Previous month" : view === "months" ? "Previous year" : "Previous 12 years"}
              onClick={() => setCursor(c => view === "days" ? new Date(c.getFullYear(), c.getMonth() - 1, 1)
                : new Date(c.getFullYear() - (view === "months" ? 1 : 12), c.getMonth(), 1))}
              className={NAV_BUTTON}
            >
              <ChevronLeft size={15} />
            </button>
            <div className="flex items-center gap-0.5">
              {view === "days" && (
                <button type="button" onClick={() => setView("months")} aria-label="Choose month" className={`${HEADER_BUTTON} font-bold text-slate-800 dark:text-dark-text`}>
                  {MONTHS[cursor.getMonth()]}
                </button>
              )}
              <button type="button" onClick={() => setView(view === "years" ? "days" : "years")} aria-label="Choose year"
                className={`${HEADER_BUTTON} ${view === "days" ? "font-medium text-slate-400 dark:text-dark-text3" : "font-bold text-slate-800 dark:text-dark-text"}`}>
                {view === "years" ? `${yearPageStart(cursor.getFullYear())} – ${yearPageStart(cursor.getFullYear()) + 11}` : cursor.getFullYear()}
              </button>
            </div>
            <button
              type="button" aria-label={view === "days" ? "Next month" : view === "months" ? "Next year" : "Next 12 years"}
              onClick={() => setCursor(c => view === "days" ? new Date(c.getFullYear(), c.getMonth() + 1, 1)
                : new Date(c.getFullYear() + (view === "months" ? 1 : 12), c.getMonth(), 1))}
              className={NAV_BUTTON}
            >
              <ChevronRight size={15} />
            </button>
          </div>

          {view === "months" && (
            <div className="grid grid-cols-3 gap-1 py-1">
              {MONTHS.map((m, i) => (
                <button key={m} type="button" onClick={() => { setCursor(c => new Date(c.getFullYear(), i, 1)); setView("days"); }}
                  className={`${GRID_CELL} ${i === cursor.getMonth() ? GRID_ACTIVE : GRID_IDLE}`}>
                  {m.slice(0, 3)}
                </button>
              ))}
            </div>
          )}

          {view === "years" && (
            <div className="grid grid-cols-3 gap-1 py-1">
              {Array.from({ length: 12 }, (_, i) => yearPageStart(cursor.getFullYear()) + i).map(y => (
                <button key={y} type="button" onClick={() => { setCursor(c => new Date(y, c.getMonth(), 1)); setView("months"); }}
                  className={`${GRID_CELL} ${y === cursor.getFullYear() ? GRID_ACTIVE : GRID_IDLE}`}>
                  {y}
                </button>
              ))}
            </div>
          )}

          {view === "days" && <>
          {/* A rule under the weekday row separates the labels from the dates,
              so the grid does not read as seven columns of mixed content. */}
          <div className="mb-1 grid grid-cols-7 border-b border-slate-100 pb-1 dark:border-dark-border/60">
            {WEEKDAYS.map(w => (
              <div key={w} className="text-center text-[9px] font-bold uppercase tracking-widest text-slate-400 dark:text-dark-text3">{w}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-y-0.5">
            {cells.map(d => {
              const day = toDay(d);
              const outside = d.getMonth() !== cursor.getMonth();
              const isSel = day === selected;
              const isToday = day === today;
              return (
                <button
                  key={day} type="button"
                  disabled={disabled}
                  onClick={() => choose(day)}
                  className={`relative mx-auto grid h-8 w-8 cursor-pointer place-items-center rounded-full text-[11.5px] font-semibold transition-colors duration-150 ${
                    isSel
                      ? "bg-teal-600 text-white shadow-[0_2px_8px_-2px_rgba(13,148,136,0.65)]"
                      : outside
                      ? "text-slate-300 hover:bg-slate-100 dark:text-dark-text3/40 dark:hover:bg-dark-bg3"
                      : "text-slate-700 hover:bg-teal-50 hover:text-teal-700 dark:text-dark-text2 dark:hover:bg-teal-500/15 dark:hover:text-teal-200"
                  }`}
                >
                  {d.getDate()}
                  {/* Today is a dot under the number, not a ring around it — a
                      ring beside the filled selection read as two selections. */}
                  {isToday && !isSel && (
                    <span className="absolute bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-teal-500 dark:bg-teal-400" />
                  )}
                </button>
              );
            })}
          </div>

          </>}

          <button
            type="button"
            disabled={disabled}
            onClick={() => choose(today)}
            className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 py-1.5 text-[11px] font-bold text-teal-700 transition-colors duration-150 hover:bg-teal-100 dark:border-teal-400/25 dark:bg-teal-500/15 dark:text-teal-200 dark:hover:bg-teal-500/25"
          >
            <Calendar size={11} /> Today
          </button>
        </div>
  );
  return (
    <div className="relative min-w-0 flex-1" ref={ref}>
      <button id={id} type="button" disabled={disabled} onClick={() => setOpen(o => !o)}
        aria-haspopup="dialog" aria-expanded={open} className={TRIGGER}>
        <Calendar size={13} className="shrink-0 text-teal-500 dark:text-teal-300" />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      </button>
      {open && (portal ? <AnchoredPopover anchorRef={ref} panelRef={popupRef} width={268}>{popup}</AnchoredPopover> : popup)}
    </div>
  );
}

/* ── Time ────────────────────────────────────────────────────────────── */

/** `HH:mm` (24h, what the value stays in) <-> the 12-hour parts on screen. */
function parseTime(v: string) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v || "");
  const h24 = m ? Math.min(23, Number(m[1])) : 9;
  const min = m ? Math.min(59, Number(m[2])) : 0;
  return { h24, min, h12: h24 % 12 === 0 ? 12 : h24 % 12, pm: h24 >= 12 };
}
const to24 = (h12: number, pm: boolean) => (h12 % 12) + (pm ? 12 : 0);

export function TimeField({
  value, onChange, disabled, id,
}: { value: string; onChange: (v: string) => void; disabled?: boolean; id?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const { h12, min, pm } = parseTime(value);

  const hourRef = useRef<HTMLDivElement | null>(null);
  const minRef = useRef<HTMLDivElement | null>(null);

  /* Centre the current hour and minute when the panel opens, so it never
     starts at 1 o'clock with the real value somewhere off screen. */
  useEffect(() => {
    if (!open) return;
    [hourRef, minRef].forEach(r => {
      const el = r.current?.querySelector<HTMLElement>("[data-on='1']");
      if (el && r.current) r.current.scrollTop = el.offsetTop - r.current.clientHeight / 2 + el.clientHeight / 2;
    });
  }, [open]);

  const set = (nh12: number, nmin: number, npm: boolean) => onChange(`${pad(to24(nh12, npm))}:${pad(nmin)}`);

  /* `mask-image` fades the ends of each column instead of cutting them at a
     hard edge — it is what makes a scroll list read as a wheel that continues
     past the frame rather than a box with rows clipped off. */
  const FADE: React.CSSProperties = {
    maskImage: "linear-gradient(to bottom, transparent, #000 18%, #000 82%, transparent)",
    WebkitMaskImage: "linear-gradient(to bottom, transparent, #000 18%, #000 82%, transparent)",
  };

  const cell = (on: boolean) =>
    `w-full shrink-0 snap-start cursor-pointer rounded-md py-1 text-center font-mono text-[12.5px] tabular-nums transition-colors duration-150 ${
      on
        ? "bg-teal-600 font-bold text-white shadow-[0_3px_10px_-2px_rgba(13,148,136,0.6)]"
        : "font-semibold text-slate-500 hover:bg-teal-50 hover:text-teal-700 dark:text-dark-text3 dark:hover:bg-teal-500/15 dark:hover:text-teal-200"
    }`;

  return (
    <div className="relative min-w-0 flex-1" ref={ref}>
      <button
        id={id} type="button" disabled={disabled}
        onClick={() => setOpen(o => !o)}
        aria-haspopup="dialog" aria-expanded={open}
        className={TRIGGER}
      >
        <Clock size={13} className="shrink-0 text-teal-500 dark:text-teal-300" />
        <span className="min-w-0 flex-1 truncate text-left">
          {pad(h12)}:{pad(min)}
          <span className="ml-1 text-[10px] font-bold text-slate-400 dark:text-dark-text3">{pm ? "PM" : "AM"}</span>
        </span>
      </button>

      {open && (
        <div className={`${POPOVER} w-[212px] p-2.5`} role="dialog" aria-label="Choose a time">
          {/* The value being built, large enough to confirm at a glance without
              looking back up at the closed field. */}
          <div className="mb-2 rounded-md bg-slate-50 py-1.5 text-center font-mono text-[17px] font-bold tabular-nums tracking-tight text-slate-800 dark:bg-dark-bg/60 dark:text-dark-text">
            {pad(h12)}<span className="text-teal-500 dark:text-teal-400">:</span>{pad(min)}
            <span className="ml-1 text-[11px] font-bold text-slate-400 dark:text-dark-text3">{pm ? "PM" : "AM"}</span>
          </div>

          <div className="flex gap-2">
            {[
              { label: "Hour", ref: hourRef, items: Array.from({ length: 12 }, (_, i) => i + 1), on: h12,
                pick: (v: number) => set(v, min, pm) },
              { label: "Min", ref: minRef, items: Array.from({ length: 60 }, (_, i) => i), on: min,
                pick: (v: number) => set(h12, v, pm) },
            ].map(colDef => (
              <div key={colDef.label} className="min-w-0 flex-1">
                <div className="mb-1 text-center text-[8.5px] font-bold uppercase tracking-widest text-slate-400 dark:text-dark-text3">
                  {colDef.label}
                </div>
                <div
                  ref={colDef.ref}
                  style={FADE}
                  className="h-[148px] snap-y space-y-0.5 overflow-y-auto scroll-smooth px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {colDef.items.map(v => (
                    <button
                      key={v} type="button" data-on={v === colDef.on ? "1" : "0"}
                      onClick={() => colDef.pick(v)}
                      className={cell(v === colDef.on)}
                    >
                      {pad(v)}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* AM/PM as a segmented tab with a sliding thumb: the indicator moves
              between the two rather than the labels swapping colour, so the
              change is legible as motion. */}
          <div className="relative mt-2 grid grid-cols-2 rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-dark-border dark:bg-dark-bg/70">
            <span
              aria-hidden
              className={`absolute inset-y-0.5 w-[calc(50%-2px)] rounded-[5px] bg-teal-600 shadow-[0_2px_8px_-2px_rgba(13,148,136,0.65)] transition-transform duration-200 ease-out ${
                pm ? "translate-x-[calc(100%+2px)]" : "translate-x-0.5"
              }`}
            />
            {([false, true] as const).map(p => (
              <button
                key={String(p)} type="button" aria-pressed={pm === p}
                onClick={() => set(h12, min, p)}
                className={`relative z-10 cursor-pointer rounded-[5px] py-1 text-[11px] font-bold transition-colors duration-150 ${
                  pm === p ? "text-white" : "text-slate-500 hover:text-slate-800 dark:text-dark-text3 dark:hover:text-dark-text"
                }`}
              >
                {p ? "PM" : "AM"}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              const n = new Date();
              onChange(`${pad(n.getHours())}:${pad(n.getMinutes())}`);
              setOpen(false);
            }}
            className="mt-1.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 py-1.5 text-[11px] font-bold text-teal-700 transition-colors duration-150 hover:bg-teal-100 dark:border-teal-400/25 dark:bg-teal-500/15 dark:text-teal-200 dark:hover:bg-teal-500/25"
          >
            <Clock size={11} /> Now
          </button>
        </div>
      )}
    </div>
  );
}
