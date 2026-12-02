import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Dot, Lock } from "lucide-react";
import { NoteCalendar } from "./NoteCalendar";
import {
  entryDates, formatEntryDate, getEntry, setEntry, todayKey,
} from "./notesJournal";

/* One dated note field, used by BOTH the Notes tab and the pushable note
   cards — the two carried duplicate textarea markup, and dating them
   separately would have been a third copy.

   The first version of this was write-only: it edited today and listed earlier
   days as read-only text. That made yesterday's note visible but not
   reachable, and gave no way to write against a date you were catching up on.
   This version treats the journal as what it is — a set of dated pages:

     • a date picker and prev/next arrows move to any PAST day, or today
     • only TODAY can be written; earlier days are review-only, so a record of
       what happened cannot be rewritten after the fact
     • a dated index lists every day that actually has something written, so
       nothing is buried, and a dot marks the days that do
     • "Today" jumps back, and is disabled when you are already there

   `value`/`onChange` still speak the full stored string, so the caller's
   existing autosave and the `PUT /notes` endpoint need no changes. */

type Tone = "indigo" | "cyan";

const TONE: Record<Tone, { ring: string; chip: string; active: string }> = {
  indigo: {
    ring: "border-indigo-500/20 focus:border-indigo-500/50 focus:ring-indigo-500/30",
    chip: "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
    active: "bg-indigo-600 text-white ring-indigo-700/40",
  },
  cyan: {
    ring: "border-cyan-500/20 focus:border-cyan-500/50 focus:ring-cyan-500/30",
    chip: "border-cyan-500/25 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
    active: "bg-cyan-600 text-white ring-cyan-700/40",
  },
};

const shiftDay = (date: string, days: number) => {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  parsed.setDate(parsed.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
};

export function DatedNoteEditor({
  value,
  onChange,
  placeholder,
  disabled = false,
  tone = "indigo",
  minHeight = 160,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  tone?: Tone;
  minHeight?: number;
}) {
  const today = todayKey();
  const [selected, setSelected] = useState<string>(today);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const calendarRef = useRef<HTMLDivElement | null>(null);
  const palette = TONE[tone];

  /* Close on an outside click or Escape — the same dismissal the rest of the
     dashboard's popovers use, so it needs no explanation. */
  useEffect(() => {
    if (!calendarOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!calendarRef.current?.contains(event.target as Node)) setCalendarOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setCalendarOpen(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [calendarOpen]);

  /* A different customer's notes arrive through the same component, so the
     view resets to today rather than staying on a date that meant something
     for the previous record. */
  useEffect(() => { setSelected(today); }, [today]);

  const dates = useMemo(() => entryDates(value), [value]);
  const written = useMemo(
    () => new Set(dates.map(entry => entry.date).filter(Boolean) as string[]),
    [dates],
  );
  const legacy = dates.find(entry => !entry.date);
  const body = getEntry(value, selected);

  /* ── What is typed is what is shown ──────────────────────────
     The stored journal trims every entry, which is right for storage and
     wrong for a text box: rendering the textarea from the re-parsed value
     meant a trailing newline or space was stripped the instant it was typed,
     so Enter did nothing and "hello world" came out "helloworld". The box
     keeps its own draft; the journal still receives (and stores) the tidy
     version. The draft only yields to the stored text when that text REALLY
     changed — another day selected, another customer, a save from elsewhere —
     never merely because storage dropped the whitespace being typed. */
  const [draft, setDraft] = useState(body);
  const draftDay = useRef(selected);
  useEffect(() => {
    if (draftDay.current !== selected) {
      draftDay.current = selected;
      setDraft(body);
      return;
    }
    setDraft(current => (current.trim() === body.trim() ? current : body));
  }, [body, selected]);

  /* ── Today is the only writable day ─────────────────────────
     A note records what happened on a date. Letting someone edit last
     Tuesday's entry today lets the record be rewritten after the fact, and
     letting them write a future date lets it be fabricated in advance —
     neither is a note any more. So earlier days are REVIEW ONLY and future
     days cannot be written at all.

     Enforced on the control itself (`readOnly`), not by discarding keystrokes,
     so the text stays selectable and copyable — reviewing a past note usually
     means quoting it. `disabled` would grey it out and block selection. */
  const isToday = selected === today;
  const isFuture = selected > today;
  const canWrite = !disabled && isToday;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {/* Date navigator */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSelected(shiftDay(selected, -1))}
          title="Previous day"
          className="grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text3 transition-colors duration-150 hover:text-dark-text"
        >
          <ChevronLeft size={12} />
        </button>

        {/* A month grid, not a native date input. The native picker tells you
            which dates EXIST; this one shows which dates have a NOTE, so the
            calendar doubles as the index. */}
        <div ref={calendarRef} className="relative">
          <button
            type="button"
            onClick={() => setCalendarOpen(open => !open)}
            aria-expanded={calendarOpen}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-[3px] text-[10px] font-bold transition-colors duration-150 ${palette.chip}`}
          >
            <CalendarDays size={10} />
            {formatEntryDate(selected)}
          </button>
          {calendarOpen && (
            <div className="absolute left-0 top-full z-50 mt-1">
              <NoteCalendar
                selected={selected}
                written={written}
                tone={tone}
                onPick={date => { setSelected(date); setCalendarOpen(false); }}
              />
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setSelected(shiftDay(selected, 1))}
          disabled={selected >= today}
          title={selected >= today ? "Today is the latest day" : "Next day"}
          className="grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-dark-border bg-dark-bg2 text-dark-text3 transition-colors duration-150 hover:text-dark-text disabled:cursor-default disabled:opacity-40"
        >
          <ChevronRight size={12} />
        </button>

        <button
          type="button"
          onClick={() => setSelected(today)}
          disabled={selected === today}
          className="cursor-pointer rounded-md border border-dark-border bg-dark-bg2 px-2 py-[3px] text-[9px] font-bold uppercase tracking-wider text-dark-text2 transition-colors duration-150 hover:text-dark-text disabled:cursor-default disabled:opacity-40"
        >
          Today
        </button>

        {written.has(selected) && (
          <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-emerald-700 dark:text-emerald-400">
            <Dot size={14} className="-mx-1" /> Has a note
          </span>
        )}
        <div className="h-px min-w-[12px] flex-1 bg-dark-border" />
        <span className="text-[9px] text-dark-text3">
          {written.size} day{written.size === 1 ? "" : "s"} written
        </span>
      </div>

      {!canWrite && (
        /* Says WHY it cannot be edited, and offers the way back to the one day
           that can. Without this a read-only box just looks broken. */
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-dark-border bg-dark-bg3/60 px-2.5 py-1.5 text-[10px] text-dark-text2">
          <Lock size={10} className="shrink-0 text-dark-text3" />
          {disabled
            ? "You do not have permission to edit these notes."
            : isFuture
            ? "Future dates cannot be written."
            : `${formatEntryDate(selected)} is read only — notes can only be written on the day they happen.`}
          {!disabled && !isToday && (
            <button
              type="button"
              onClick={() => setSelected(today)}
              className="ml-auto cursor-pointer rounded-md border border-dark-border bg-dark-bg2 px-2 py-[2px] text-[9px] font-bold uppercase tracking-wider text-dark-text2 transition-colors duration-150 hover:text-dark-text"
            >
              Write today
            </button>
          )}
        </div>
      )}

      <textarea
        value={draft}
        onChange={event => {
          if (!canWrite) return;
          setDraft(event.target.value);
          onChange(setEntry(value, selected, event.target.value));
        }}
        placeholder={
          canWrite
            ? placeholder
            : isFuture
            ? "Future dates cannot be written."
            : `Nothing was written on ${formatEntryDate(selected)}.`
        }
        readOnly={!canWrite}
        aria-readonly={!canWrite}
        style={{ minHeight }}
        className={`min-h-0 flex-1 resize-none rounded-md border p-3 text-[12px] leading-6 text-dark-text outline-none transition-colors duration-150 placeholder:text-dark-text3/70 focus:ring-2 ${
          canWrite ? `bg-dark-bg/60 ${palette.ring}` : "cursor-default border-dark-border bg-dark-bg3/40 focus:ring-0"
        }`}
      />

      {/* The index of everything ever written. This is the part that was
          missing: without it a note from last Tuesday exists but cannot be
          found. */}
      {(dates.length > 0) && (
        <div className="shrink-0">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-[3px] text-[9px] font-bold uppercase tracking-wider text-dark-text3">
              All entries
            </span>
            <div className="h-px flex-1 bg-dark-border" />
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
            {dates.map((entry, index) => {
              const key = entry.date ?? "__legacy";
              const isActive = entry.date === selected;
              return (
                <button
                  key={`${key}-${index}`}
                  type="button"
                  onClick={() => entry.date && setSelected(entry.date)}
                  className={`flex w-full cursor-pointer items-start gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors duration-150 ${
                    isActive
                      ? `border-transparent ring-1 ${palette.active}`
                      : "border-dark-border bg-dark-bg2 hover:border-dark-border2"
                  }`}
                >
                  <span className={`shrink-0 font-mono text-[9px] font-bold uppercase tracking-wider ${isActive ? "text-white/90" : "text-dark-text3"}`}>
                    {formatEntryDate(entry.date)}
                  </span>
                  <span className={`min-w-0 flex-1 truncate text-[10px] ${isActive ? "text-white/90" : "text-dark-text2"}`}>
                    {entry.body.replace(/\s+/g, " ").trim()}
                  </span>
                </button>
              );
            })}
          </div>
          {legacy && (
            <p className="mt-1 text-[9px] italic text-dark-text3">
              "Earlier notes" holds text written before notes were dated — it is kept as-is rather than assigned a date it never had.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
