import { createContext, Suspense, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { type PageSkeletonProps } from "./PageSkeleton";
import { DashboardSkeleton } from "./dashboardSkeletonRegistry";

export type PageLoadingPhase = "waiting" | "loading" | "leaving" | "ready";
interface LoadingOptions extends PageSkeletonProps {
  error?: boolean;
  scope?: "local" | "page";
}
interface LoadingSource extends PageSkeletonProps {
  loading: boolean;
  error: boolean;
  inline: boolean;
}
interface LoadingOwner {
  phase: PageLoadingPhase;
  pendingIds: string[];
  pendingPageIds: string[];
  register: (key: string, source: LoadingSource | null) => void;
}
const LoadingContext = createContext<LoadingOwner | null>(null);

/** Block the route's first paint until a shared view dependency is available. */
export function usePagePrerequisite(loading: boolean) {
  const register = useContext(LoadingContext)?.register;
  const id = useId();
  useLayoutEffect(() => {
    if (!register || !loading) return;
    register(id, { loading: true, error: false, inline: false });
    return () => register(id, null);
  }, [id, loading, register]);
}

function useLoadingPhase(loading: boolean, error: boolean): PageLoadingPhase {
  const pending = loading && !error;
  const [phase, setPhase] = useState<PageLoadingPhase>(pending ? "waiting" : "ready");
  const phaseRef = useRef(phase);
  const startedAt = useRef<number | null>(pending ? performance.now() : null);
  const visibleAt = useRef<number | null>(null);

  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (next: PageLoadingPhase) => { phaseRef.current = next; setPhase(next); };
    const finish = () => { visibleAt.current = null; update("ready"); };
    const leave = () => { update("leaving"); timer = setTimeout(finish, 220); };
    if (pending) {
      if (phaseRef.current === "leaving") update("loading");
      if (phaseRef.current === "ready") { startedAt.current = performance.now(); update("waiting"); }
      if (phaseRef.current === "waiting") {
        startedAt.current ??= performance.now();
        timer = setTimeout(() => { visibleAt.current = performance.now(); update("loading"); }, Math.max(0, 150 - (performance.now() - startedAt.current)));
      }
    } else {
      startedAt.current = null;
      if (phaseRef.current === "waiting" || phaseRef.current === "ready") finish();
      else if (phaseRef.current === "loading") timer = setTimeout(leave, Math.max(0, 350 - (performance.now() - (visibleAt.current ?? performance.now()))));
      else timer = setTimeout(finish, 220);
    }
    return () => { if (timer !== undefined) clearTimeout(timer); };
  }, [pending]);
  return phase;
}

/** Page scope shares the route's clock; the caller owns its visible skeleton. */
export function usePageLoadingState(loading: boolean, { name = "workspace", variant, skeletonKey, tab, contentOnly, columns, rowHeight = 44, error = false, scope = "local" }: LoadingOptions = {}) {
  const owner = useContext(LoadingContext);
  const id = useId();
  const register = scope === "page" ? owner?.register : undefined;
  const pending = loading && !error;
  const participated = useRef(pending || Boolean(register && owner?.phase === "loading"));
  const otherPending = Boolean(register && owner?.pendingPageIds.some(key => key !== id));
  useLayoutEffect(() => {
    if (pending) participated.current = true;
    else if (otherPending || owner?.phase === "ready") participated.current = false;
  }, [pending, otherPending, owner?.phase]);
  const localPhase = useLoadingPhase(register ? false : loading, error);
  useLayoutEffect(() => {
    if (!register) return;
    register(id, { loading, error, name, variant, skeletonKey, tab, contentOnly, columns, rowHeight, inline: true });
  }, [register, id, loading, error, name, variant, skeletonKey, tab, contentOnly, columns, rowHeight]);
  useLayoutEffect(() => () => register?.(id, null), [register, id]);
  const phase = register && owner ? (pending || (participated.current && !otherPending) ? owner.phase : "ready") : localPhase;
  return { phase, showSkeleton: phase === "loading" || phase === "leaving", showContent: (!loading || error) && (phase === "ready" || phase === "leaving" || phase === "waiting") };
}

function LoadingFrame({ phase, loading, children, skeleton, className = "" }: { phase: PageLoadingPhase; loading: boolean; children: ReactNode; skeleton: ReactNode; className?: string }) {
  const blocked = loading || phase === "loading";
  const visiblePhase = phase === "waiting" && !loading ? "ready" : phase;
  return <div className={`tdo-loading-boundary ${className}`} data-loading-phase={visiblePhase} aria-busy={blocked}>
    <div className="tdo-loading-content" inert={blocked} aria-hidden={blocked || undefined}>{children}</div>
    {/* Waiting mounts the skeleton too. CSS keeps it invisible for a short
        beat so a fast load does not flash, then reveals it even if the phase
        timer never advances — that timer used to leave a blank page. */}
    {(visiblePhase === "waiting" || visiblePhase === "loading" || visiblePhase === "leaving") && <div className="tdo-loading-overlay">{skeleton}</div>}
  </div>;
}

export function PageLoadingBoundary({ loading, error = false, scope = "local", name, variant, skeletonKey, tab, contentOnly, columns, rowHeight, className = "", children, skeleton, compact = false }: LoadingOptions & { loading: boolean; children: ReactNode; skeleton?: ReactNode; compact?: boolean }) {
  const { phase } = usePageLoadingState(loading, { error, scope, name, variant, skeletonKey, tab, contentOnly, columns, rowHeight });
  return <LoadingFrame phase={phase} loading={loading && !error} className={`${compact ? "tdo-loading-boundary--compact" : ""} ${className}`} skeleton={skeleton ?? <DashboardSkeleton name={name} skeletonKey={skeletonKey} tab={tab} contentOnly={contentOnly} columns={columns} rowHeight={rowHeight} />}>{children}</LoadingFrame>;
}

function SuspenseLoadingSignal({ register }: Pick<LoadingOwner, "register">) {
  const id = useId();
  useLayoutEffect(() => {
    register(id, { loading: true, error: false, inline: false });
    return () => register(id, null);
  }, [register, id]);
  return null;
}

export function PageSuspenseBoundary({ children, ...skeleton }: PageSkeletonProps & { children: ReactNode }) {
  const [sources, setSources] = useState<Record<string, LoadingSource>>({});
  const register = useCallback((key: string, source: LoadingSource | null) => {
    setSources(current => {
      if (!source && !(key in current)) return current;
      const previous = current[key];
      if (source && previous && source.loading === previous.loading && source.error === previous.error && source.inline === previous.inline && source.name === previous.name && source.variant === previous.variant && source.skeletonKey === previous.skeletonKey && source.tab === previous.tab && source.contentOnly === previous.contentOnly && source.rowHeight === previous.rowHeight && (source.columns === previous.columns || (source.columns?.length === previous.columns?.length && source.columns?.every((column, index) => {
        const old = previous.columns?.[index];
        return old?.key === column.key && old.label === column.label && old.kind === column.kind && old.width === column.width;
      })))) return current;
      const next = { ...current };
      if (source) next[key] = source;
      else delete next[key];
      return next;
    });
  }, []);
  const entries = Object.values(sources);
  const pendingIds = Object.keys(sources).filter(key => sources[key].loading && !sources[key].error);
  const pendingPageIds = pendingIds.filter(key => sources[key].inline);
  const loading = pendingIds.length > 0;
  const error = entries.some(source => source.error);
  const inline = entries.some(source => source.inline) && !entries.some(source => source.loading && !source.inline);
  const phase = useLoadingPhase(loading, false);
  const owner = useMemo(() => ({ phase, pendingIds, pendingPageIds, register }), [phase, sources, register]);
  // One owner spans lazy-code and initial-data loading; page frames take over
  // presentation without restarting the timer or remounting their children.
  return <LoadingContext.Provider value={owner}>
    <LoadingFrame phase={inline ? "ready" : phase} loading={!inline && loading && !error} skeleton={<DashboardSkeleton {...skeleton} />}>
      <Suspense fallback={<SuspenseLoadingSignal register={register} />}>{children}</Suspense>
    </LoadingFrame>
  </LoadingContext.Provider>;
}
