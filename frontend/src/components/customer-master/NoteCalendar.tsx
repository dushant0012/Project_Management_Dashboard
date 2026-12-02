import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { todayKey } from "./notesJournal";

/* A month grid for the notes journal.
 *
 * The date field started as a hidden native `<input type="date">` behind a
 * chip. It worked, but it answered the wrong question: a native picker tells
 * you what dates EXIST, not which ones this customer has a note on. So finding
 * last Tuesday's note meant guessing dates one at a time.
 *
 * This grid marks every day that has something written, so the month itself is
 * the index — you see where the notes are and click one. */

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

export function NoteCalendar({
  selected,
  written,
  onPick,
  tone,
}: {
  selected: string;
  /** Dates (`YYYY-MM-DD`) that have a note — these get the marker. */
  written: Set<string>;
  onPick: (date: string) => void;
  tone: "indigo" | "cyan";
}) {
  const [cursor, setCursor] = useState(() => {
    const base = new Date(`${selected}T00:00:00`);
    return Number.isNaN(base.getTime()) ? new Date() : base;
  });

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const today = todayKey();

  const cells = useMemo(() => {
    const first = new Date(year, month, 1);
    /* Monday-first: `getDay()` is Sunday-based, so Sunday's 0 becomes 6. */
    const lead = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return [
      ...Array.from({ length: lead }, () => null),
      ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
    ];
  }, [year, month]);

  const accent = tone === "indigo" ? "bg-indigo-600" : "bg-cyan-600";
  const dot = tone === "indigo" ? "bg-indigo-500" : "bg-cyan-500";

  return (
    <div className="w-[228px] rounded-md border border-dark-border bg-dark-bg2 p-2.5 shadow-xl shadow-black/20">
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => setCursor(new Date(year, month - 1, 1))}
          className="grid h-6 w-6 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
        >
          <ChevronLeft size={13} />
        </button>
        <div className="text-[11px] font-bold text-dark-text">
          {cursor.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}
        </div>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => setCursor(new Date(year, month + 1, 1))}
          className="grid h-6 w-6 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
        >
          <ChevronRight size={13} />
        </button>
      </div>

      <div className="mb-1 grid grid-cols-7 gap-0.5">
        {WEEKDAYS.map((label, i) => (
          <div key={`${label}-${i}`} className="text-center text-[8.5px] font-bold uppercase text-dark-text3">
            {label}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-0.5">
        {cells.map((day, index) => {
          if (day === null) return <div key={`pad-${index}`} />;
          const key = keyOf(year, month, day);
          const isSelected = key === selected;
          const isToday = key === today;
          const hasNote = written.has(key);
          /* Future days are not selectable. Notes can only be written on the
             day they happen, and there is nothing to review ahead of today, so
             offering those cells would only invite a click that does nothing. */
          const isFuture = key > today;
          return (
            <button
              key={key}
              type="button"
              onClick={() => { if (!isFuture) onPick(key); }}
              disabled={isFuture}
              title={isFuture ? "Future dates cannot be written" : hasNote ? "Has a note" : undefined}
              className={`relative grid h-7 place-items-center rounded-md text-[10px] font-semibold transition-colors duration-150 ${
                isFuture
                  ? "cursor-default text-dark-text3/30"
                  : isSelected
                  ? `cursor-pointer ${accent} text-white`
                  : isToday
                  ? "cursor-pointer bg-dark-bg3 text-dark-text ring-1 ring-dark-border2"
                  : "cursor-pointer text-dark-text2 hover:bg-dark-bg3"
              }`}
            >
              {day}
              {/* The marker is what makes the month an index rather than a
                  calendar. Kept as a dot under the number so it never competes
                  with the date itself. */}
              {hasNote && (
                <span
                  className={`absolute bottom-[3px] h-1 w-1 rounded-full ${isSelected ? "bg-white" : dot}`}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
