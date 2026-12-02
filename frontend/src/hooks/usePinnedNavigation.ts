import { useEffect, useMemo, useRef } from "react";
import { api } from "../lib/api";
import { useUserPreferenceState } from "./useUserPreferenceState";

/** Remember navigation pins per user, with a local fallback while preferences load. */
export function usePinnedNavigation(preferenceKey: string) {
  const [savedPins, setPinnedIds] = useUserPreferenceState<string[]>(preferenceKey, []);
  const pinnedIds = useMemo(() => Array.isArray(savedPins) ? [...new Set(savedPins.filter((id): id is string => typeof id === "string"))] : [], [savedPins]);
  const ranks = useMemo(() => new Map(pinnedIds.map((id, index) => [id, index])), [pinnedIds]);
  const edited = useRef(false);
  const writes = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    api.getPreference<string[]>(preferenceKey).then(({ value }) => {
      if (!cancelled && !edited.current && Array.isArray(value)) {
        setPinnedIds(value.filter((id): id is string => typeof id === "string"));
      }
    }).catch(() => { });
    return () => { cancelled = true; };
  }, [preferenceKey, setPinnedIds]);

  const togglePin = (id: string) => {
    edited.current = true;
    const next = pinnedIds.includes(id) ? pinnedIds.filter(item => item !== id) : [...pinnedIds, id];
    setPinnedIds(next);
    // Keep rapid pin/unpin updates in order on the server.
    writes.current = writes.current.catch(() => { }).then(() => api.setPreference(preferenceKey, next)).catch(() => { });
  };

  const orderPinnedFirst = <T,>(items: readonly T[], idOf: (item: T) => string): T[] => {
    return [...items].sort((a, b) => (ranks.get(idOf(a)) ?? pinnedIds.length) - (ranks.get(idOf(b)) ?? pinnedIds.length));
  };

  return { pinnedIds, togglePin, orderPinnedFirst };
}
