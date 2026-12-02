import { createContext, useCallback, useContext, useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { currentTeamWeek, shiftTeamDay } from "../lib/teamReportingDates";
export { currentTeamWeek, shiftTeamDay } from "../lib/teamReportingDates";

export function teamMatchesSearch(search: string, ...values: unknown[]) {
  const query = search.trim().toLowerCase();
  return !query || values.some(value => String(value ?? "").toLowerCase().includes(query));
}
type TeamFilters = { weekControls: boolean; setWeekControls: Dispatch<SetStateAction<boolean>>; search: string; setSearch: Dispatch<SetStateAction<string>>; weekStart: string; setWeekStart: Dispatch<SetStateAction<string>> };
const TeamFiltersContext = createContext<TeamFilters | null>(null);
export function TeamAutomationFiltersProvider({ children }: { children: ReactNode }) {
  const [weekControls, setWeekControls] = useState(false);
  const [search, setSearch] = useState("");
  const [weekStart, setWeekStart] = useUserPreferenceState("teamAutomation.weekStart", currentTeamWeek);
  const filters = useMemo(() => ({ search, setSearch, weekStart, setWeekStart, weekControls, setWeekControls }), [search, weekStart, setWeekStart, weekControls]);
  return <TeamFiltersContext.Provider value={filters}>{children}</TeamFiltersContext.Provider>;
}
export function useTeamSearch(enabled = true) {
  const context = useContext(TeamFiltersContext);
  const [local, setLocal] = useState("");
  return { search: enabled && context ? context.search : local, setSearch: enabled && context ? context.setSearch : setLocal, grouped: Boolean(enabled && context) };
}
export function useTeamWeek(): [string, Dispatch<SetStateAction<string>>] {
  const context = useContext(TeamFiltersContext);
  const [local, setLocal] = useState(currentTeamWeek);
  return [context?.weekStart ?? local, context?.setWeekStart ?? setLocal];
}
export function useTeamWeekRange() {
  const [weekStart, setWeekStart] = useTeamWeek();
  const range = useMemo(() => ({ start: weekStart, end: shiftTeamDay(weekStart, 6) }), [weekStart]);
  const setRange = useCallback<Dispatch<SetStateAction<{ start: string; end: string }>>>((next) => setWeekStart(start => {
    const value = typeof next === "function" ? next({ start, end: shiftTeamDay(start, 6) }) : next;
    return value.start;
  }), [setWeekStart]);
  return [range, setRange] as const;
}

export function useTeamWeekControls(enabled: boolean) {
  const context = useContext(TeamFiltersContext);
  const setControls = context?.setWeekControls;
  useEffect(() => { setControls?.(enabled); return () => setControls?.(false); }, [enabled, setControls]);
}
export function useTeamWeekControlsEnabled() { return useContext(TeamFiltersContext)?.weekControls ?? false; }
