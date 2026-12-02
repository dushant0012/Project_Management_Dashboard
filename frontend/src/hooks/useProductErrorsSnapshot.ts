import { useCallback, useEffect, useRef, useState } from "react";
import type { ProductErrorsSnapshot } from "../lib/api";

/** Listing Maintenance alone uses non-blocking server snapshots. */
export function useProductErrorsSnapshot<T>(enabled: boolean, load: (fresh: boolean) => Promise<ProductErrorsSnapshot<T>>) {
  const [result, setResult] = useState<{
    load: typeof load;
    data: T | null;
    snapshot: ProductErrorsSnapshot<T>["snapshot"] | null;
    error: string;
  } | null>(null);
  const [busy, setBusy] = useState(enabled);
  const generation = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);

  const refresh = useCallback((fresh = false): Promise<void> => {
    if (!enabled) return Promise.resolve();
    const requestGeneration = generation.current;
    if (inFlight.current) {
      return fresh ? inFlight.current.then(() => {
        if (requestGeneration === generation.current) return refresh(true);
      }) : inFlight.current;
    }
    setBusy(true);
    const job = load(fresh).then(response => {
      if (requestGeneration !== generation.current) return;
      setResult(previous => ({
        load,
        data: response.data ?? (previous?.load === load ? previous.data : null),
        snapshot: response.snapshot,
        error: response.snapshot.error || "",
      }));
    }).catch(cause => {
      if (requestGeneration !== generation.current) return;
      const message = cause instanceof Error ? cause.message : "Could not update this data.";
      setResult(previous => {
        const retained = previous?.load === load ? previous : null;
        return { load, data: retained?.data ?? null, snapshot: retained?.snapshot ?? null, error: message };
      });
    }).finally(() => {
      if (inFlight.current === job) inFlight.current = null;
      if (requestGeneration === generation.current) setBusy(false);
    });
    inFlight.current = job;
    return job;
  }, [enabled, load]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    return () => {
      generation.current++;
      inFlight.current = null;
    };
  }, [enabled, refresh]);

  const current = enabled && result?.load === load ? result : null;
  const snapshot = current?.snapshot ?? null;
  const awaitingSnapshot = !current?.error && Boolean(snapshot?.refreshing || (snapshot?.stale && snapshot.updated_at === null));

  useEffect(() => {
    if (!enabled || !awaitingSnapshot) return;
    const poll = () => { if (!document.hidden) void refresh(); };
    const timer = window.setTimeout(poll, 1_500);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [enabled, snapshot, awaitingSnapshot, refresh]);
  return {
    data: current?.data ?? null,
    snapshot,
    error: current?.error ?? "",
    refresh,
    loading: enabled && (!current || (!current.data && awaitingSnapshot)),
    refreshing: enabled && (busy || awaitingSnapshot),
  };
}
