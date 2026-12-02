import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { daysAgoISO, diffDays, todayISO } from "../lib/dateRange";
import { calendarDateFilters } from "./custom-pages/Filters";

type Range = { start: string; end: string };
type Filters = Range & { refreshKey: number; refresh: () => void; setStart: (value: string) => void; setEnd: (value: string) => void; setRange: (start: string, end: string) => void };
export const MarketingFiltersContext = createContext<Filters | null>(null);

export function MarketingFiltersProvider({ children }: { children: ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [stored, setRange] = useUserPreferenceState<Range & { days?: number }>("marketing.dateRange", () => ({ start: daysAgoISO(29), end: todayISO(), days: 30 }));
  // A range ending today is kept as "last N days" so it rolls forward instead of freezing on the day it was saved.
  const range = stored.days ? { start: daysAgoISO(stored.days - 1), end: todayISO() } : stored;
  const filters = useMemo(() => ({ ...range, refreshKey, refresh: () => setRefreshKey(key => key + 1),
    setStart: (start: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return;
      setRange(p => {
        const end = p.days ? todayISO() : p.end;
        const s = start > end ? end : start;
        return { start: s, end, days: end === todayISO() ? diffDays(s, end) : undefined };
      });
    },
    setEnd: (end: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return;
      setRange(p => {
        const e = end > todayISO() ? todayISO() : end;
        const start = p.days ? daysAgoISO(p.days - 1) : p.start;
        const s = start > e ? e : start;
        return { start: s, end: e, days: e === todayISO() ? diffDays(s, e) : undefined };
      });
    },
    // Both ends in one update; two separate updates would let the second overwrite the first.
    setRange: (start: string, end: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return;
      const e = end > todayISO() ? todayISO() : end;
      const s = start > e ? e : start;
      setRange({ start: s, end: e, days: e === todayISO() ? diffDays(s, e) : undefined });
    },
  }), [range.start, range.end, setRange, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return <MarketingFiltersContext.Provider value={filters}>{children}</MarketingFiltersContext.Provider>;
}

export function useMarketingDateRange(startKey: string, endKey: string, defaultStart: string, defaultEnd: string) {
  const shared = useContext(MarketingFiltersContext);
  const [localStart, setLocalStart] = useUserPreferenceState(startKey, defaultStart, !shared);
  const [localEnd, setLocalEnd] = useUserPreferenceState(endKey, defaultEnd, !shared);
  return { start: shared?.start ?? localStart, end: shared?.end ?? localEnd,
    setStart: shared?.setStart ?? setLocalStart, setEnd: shared?.setEnd ?? setLocalEnd,
    setRange: shared?.setRange ?? ((from: string, to: string) => { setLocalStart(from); setLocalEnd(to); }), grouped: Boolean(shared) };
}

export function marketingToolbarDates(start: string, end: string, setRange: Filters["setRange"]) {
  const filters = calendarDateFilters(start, end, (from, to) => setRange(from || daysAgoISO(29), to || todayISO()));
  return { ...filters, dateRange: { ...filters.dateRange, presetsInCalendar: true } };
}

/** Date-aware reports only; indexing and inspection reports represent current state. */
export function marketingReportPath(path: string | null, range: Range | null) {
  if (!path || !range) return path;
  const [endpoint, query = ""] = path.split("?");
  if (!["/seo-console/performance", "/seo-console/performance/rows", "/seo-console/performance/export", "/seo-console/overview", "/seo-console/insights"].includes(endpoint)) return path;
  const params = new URLSearchParams(query);
  params.set("start", range.start);
  params.set("end", range.end);
  return endpoint + "?" + params;
}
