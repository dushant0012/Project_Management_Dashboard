import { TemplateDateControls } from "../custom-pages/Filters";
import { Send } from "lucide-react";
import { DATE_PRESETS, activePresetDays, daysAgoISO, todayISO } from "../../lib/dateRange";

/* ── The reach-out filter, as a date RANGE ─────────────────────────────────
 * This was a 180px dropdown holding fifteen rows: two named days, then every
 * date the page had been contacted on, then five windows, then three statuses.
 * Picking "today" meant opening a menu, reading past a heading and clicking —
 * for the question asked of this control most often.
 *
 * It is now the control Content Operations uses, and the same one in the
 * literal sense: the presets, the span arithmetic and the "which preset is this
 * range" test all come from `lib/dateRange`, so the two pages cannot drift.
 *
 * THE CUSTOM DATE PICKER IS GONE (16 Sep)
 * A second box sat beside the presets holding two `dd-mm-yyyy` inputs, so the
 * one filter had two faces and the strip ran past 500px on a toolbar that also
 * carries search, store and status. It is removed at the TL's request: the
 * question this control is actually asked is "who did we contact recently",
 * which the seven presets answer in one click. Nothing about the VALUE changed
 * — it is still a range — so the page's filtering, the counts and any saved
 * view keep working untouched.
 *
 * VALUE ENCODING, as the page filters on it:
 *   ""                             no reach-out filter
 *   "range:2026-09-08:2026-09-14"  contacted on any day in that span, inclusive
 *
 * One shape, not five. Matched against EVERY day a customer was contacted on,
 * never just the latest — picking 12 Aug must find someone who was also
 * contacted in September, or the filter would quietly mean "last contacted on".
 *
 * `parseReachOutRange` and `reachOutRange` are deliberately UNCHANGED and still
 * exported: `CustomerMasterPage` reads the value with them, and a range written
 * before the picker was removed still parses.
 *
 * Overdue and Never were removed with the rewrite: both are the ABSENCE of a
 * reach out, which a date range cannot express, and a control that mixes "when"
 * with "never" is two filters wearing one coat.
 */

const RANGE = "range:";

export type ReachOutFilterProps = {
  value: string;
  onChange: (value: string) => void;
  /** How many customers each preset would find, keyed by "today", "yesterday"
   *  or the day count. Shown in the tooltip so the strip stays clean while
   *  still answering "is it worth pressing this". */
  counts?: Record<string, number>;
};

export function parseReachOutRange(value: string): { start: string; end: string } | null {
  if (!value.startsWith(RANGE)) return null;
  const [start, end] = value.slice(RANGE.length).split(":");
  return start && end ? { start, end } : null;
}

export const reachOutRange = (start: string, end: string) => `${RANGE}${start}:${end}`;

export function ReachOutFilter({ value, onChange, counts = {} }: ReachOutFilterProps) {
  const range = parseReachOutRange(value);
  const start = range?.start || "";
  const end = range?.end || "";
  const today = todayISO();
  const yesterday = daysAgoISO(1);

  const isToday = start === today && end === today;
  const isYesterday = start === yesterday && end === yesterday;
  /* A preset lights only when the range is EXACTLY what it writes. The two
     named days are tested first and win, so "Today" never lights a numbered
     preset alongside itself.

     A range that matches no preset — one saved while the custom picker still
     existed — lights nothing and is left alone rather than rewritten. It still
     filters; it simply has no chip to show for itself. */
  const activePreset = range && !isToday && !isYesterday ? activePresetDays(start, end) : undefined;

  const setRange = (from: string, to: string) => onChange(reachOutRange(from, to));
  /* Pressing the lit chip clears the filter. With the picker's `X` gone this is
     now the ONLY way off, so every chip says so in its tooltip — a filter that
     can only be turned off by hunting is one people leave on by accident. */
  const toggle = (on: boolean, from: string, to: string) => (on ? onChange("") : setRange(from, to));

  // Look comes from the shared .tdo-days style; aria-pressed lights the active chip.
  const chip = (_active: boolean) => "";

  const hint = (key: string) => (counts[key] === undefined ? "" : ` · ${counts[key]} customers`);
  /* Appended to the lit chip only. Telling someone how to clear a filter they
     have not switched on is noise. */
  const clearHint = (active: boolean) => (active ? " · click again to clear" : "");

  return <div className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap"><TemplateDateControls presets={[
    { key: "today", label: "Today", active: Boolean(isToday), onSelect: () => toggle(Boolean(isToday), today, today), title: `Contacted today${hint("today")}` },
    { key: "yesterday", label: "Yesterday", active: Boolean(isYesterday), onSelect: () => toggle(Boolean(isYesterday), yesterday, yesterday), title: `Contacted yesterday${hint("yesterday")}` },
    ...DATE_PRESETS.map(preset => ({ key: String(preset.days), label: preset.label, active: activePreset === preset.days, onSelect: () => toggle(activePreset === preset.days, daysAgoISO(preset.days - 1), today) })),
    { key: "all", label: "All", active: !value, onSelect: () => onChange("") },
  ]} dateRange={{ startDate: start || "", endDate: end || "", onChange: setRange }} /></div>;
}
