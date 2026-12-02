import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Context, type ReactNode } from "react";
import { ApiError, request } from "../lib/api";
import { DASHBOARD_MENU_CHANGED, installedDashboards, type DashboardMenuItem, type DashboardMenuSnapshot } from "../lib/dashboardMenu";
import { installedPageNames } from "../lib/dashboardPages";

interface DashboardMenuState extends DashboardMenuSnapshot {
  loading: boolean;
  verified: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setEnabled: (item: DashboardMenuItem, enabled: boolean) => Promise<void>;
  /** Turns one registered tab of a dashboard on or off for everyone. */
  setTabEnabled: (item: DashboardMenuItem, tabKey: string, enabled: boolean) => Promise<void>;
}

const emptySnapshot: DashboardMenuSnapshot = { dashboards: [], capabilities: [], revision: 0 };
const MENU_CACHE_PREFIX = "tdo.dashboard-menu.v1.";

function readCachedMenu(sessionKey: string): DashboardMenuSnapshot | null {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(MENU_CACHE_PREFIX + sessionKey) || "null") as DashboardMenuSnapshot | null;
    return parsed && Array.isArray(parsed.dashboards) && Array.isArray(parsed.capabilities) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedMenu(sessionKey: string, snapshot: DashboardMenuSnapshot) {
  try { sessionStorage.setItem(MENU_CACHE_PREFIX + sessionKey, JSON.stringify(snapshot)); } catch { /* quota */ }
}
// Keep one context object across Vite Fast Refresh updates. Without this, the
// provider can briefly retain the previous module's Context while a refreshed
// consumer reads a newly-created Context and incorrectly reports that its
// provider is missing. Production builds do not hot-reload, but local page
// development should not get stranded in the route error boundary either.
type DashboardMenuHotData = { dashboardMenuContext?: Context<DashboardMenuState | null> };
const dashboardMenuHotData = import.meta.hot?.data as DashboardMenuHotData | undefined;
const DashboardMenuContext = dashboardMenuHotData?.dashboardMenuContext
  ?? createContext<DashboardMenuState | null>(null);
if (import.meta.hot) import.meta.hot.data.dashboardMenuContext = DashboardMenuContext;

interface MenuChange { itemId: string; enabled: boolean; tabKey?: string }

function applyPendingChanges(snapshot: DashboardMenuSnapshot, changes: MenuChange[]): DashboardMenuSnapshot {
  return changes.reduce((current, change) => ({
    ...current,
    dashboards: current.dashboards.map(item => item.id !== change.itemId ? item : change.tabKey === undefined
      ? { ...item, enabled: change.enabled }
      : { ...item, tabs: item.tabs?.map(tab => tab.key === change.tabKey ? { ...tab, enabled: change.enabled } : tab) }),
  }), snapshot);
}

export function DashboardMenuProvider({ sessionKey, children }: { sessionKey: string | null; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<DashboardMenuSnapshot>(emptySnapshot);
  const [loadedSession, setLoadedSession] = useState<string | null>(null);
  const [verifiedSession, setVerifiedSession] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useRef(sessionKey);
  session.current = sessionKey;
  const sessionGeneration = useRef(0);
  const sequence = useRef(0);
  const pendingRead = useRef<Promise<void> | null>(null);
  const mutating = useRef(false);
  const refreshQueued = useRef(false);
  // The last copy the server sent: revisions for the next write come from here.
  const latest = useRef<DashboardMenuSnapshot>(emptySnapshot);
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const queuedWrites = useRef(0);
  const pendingChanges = useRef<MenuChange[]>([]);

  const refresh = useCallback(async (): Promise<void> => {
    if (!sessionKey || mutating.current) return;
    if (pendingRead.current) return pendingRead.current;
    const requestId = ++sequence.current;
    refreshQueued.current = false;
    const read = async () => {
      try {
        const result = await request<DashboardMenuSnapshot>("/admin/dashboard-menu", { timeoutMs: 20000 });
        if (session.current !== sessionKey || requestId !== sequence.current) return;
        latest.current = result;
        writeCachedMenu(sessionKey, result);
        const visible = applyPendingChanges(result, pendingChanges.current);
        setSnapshot(previous => {
          if (
            previous !== emptySnapshot &&
            previous.revision === visible.revision &&
            JSON.stringify(previous.dashboards) === JSON.stringify(visible.dashboards) &&
            JSON.stringify(previous.capabilities) === JSON.stringify(visible.capabilities)
          ) {
            return previous;
          }
          return visible;
        });
        setLoadedSession(sessionKey);
        setVerifiedSession(sessionKey);
        setError(null);
      } catch (cause) {
        if (session.current === sessionKey && requestId === sequence.current) {
          setError(cause instanceof Error ? cause.message : "Could not load the dashboard menu.");
        }
      } finally {
        if (requestId === sequence.current) {
          pendingRead.current = null;
          if (refreshQueued.current) void refresh();
        }
      }
    };
    pendingRead.current = read();
    return pendingRead.current;
  }, [sessionKey]);

  useEffect(() => {
    sessionGeneration.current += 1;
    sequence.current += 1;
    pendingRead.current = null;
    mutating.current = false;
    refreshQueued.current = false;
    latest.current = emptySnapshot;
    writeQueue.current = Promise.resolve();
    queuedWrites.current = 0;
    pendingChanges.current = [];
    setSnapshot(emptySnapshot);
    setLoadedSession(null);
    setVerifiedSession(null);
    setError(null);
    if (!sessionKey) return;
    const cached = readCachedMenu(sessionKey);
    if (cached) {
      latest.current = cached;
      setSnapshot(cached);
      setLoadedSession(sessionKey);
    }
    void refresh();
    let lastFocusRefresh = Date.now();
    // Focus fires on every click back into the window: re-read the menu at most once a minute.
    const onVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastFocusRefresh < 60_000) return;
      lastFocusRefresh = Date.now();
      void refresh();
    };
    const onStorage = (event: StorageEvent) => { if (event.key === DASHBOARD_MENU_CHANGED) onVisible(); };
    const onInvalidated = () => { refreshQueued.current = true; void refresh(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("storage", onStorage);
    window.addEventListener("tdo:menu-invalidated", onInvalidated);
    return () => {
      sessionGeneration.current += 1;
      sequence.current += 1;
      pendingRead.current = null;
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("tdo:menu-invalidated", onInvalidated);
    };
  }, [sessionKey, refresh]);

  // With a tab key, the same guarded write switches one registered tab instead.
  // The switch moves at once; writes run one after another in the background, each
  // using the latest accepted revision to prevent queued clicks conflicting.

  const writeMenu = useCallback(async (generation: number, change: MenuChange) => {
    const { itemId, enabled, tabKey } = change;
    if (!sessionKey || session.current !== sessionKey || sessionGeneration.current !== generation) throw new Error("Sign in before changing the menu.");
    const item = latest.current.dashboards.find(entry => entry.id === itemId);
    if (!item) throw new Error("This dashboard is no longer available.");
    const tab = tabKey === undefined ? undefined : item.tabs?.find(entry => entry.key === tabKey);
    if (tabKey === undefined && item.locked) throw new Error("Settings must remain available.");
    if (tabKey !== undefined && !tab) throw new Error("This tab is not registered.");
    if (tab?.locked) throw new Error(`${tab.label} is the main tab and stays on.`);
    mutating.current = true;
    const requestId = ++sequence.current;
    pendingRead.current = null;
    try {
      const base = `/admin/dashboard-menu/${encodeURIComponent(item.id)}`;
      const path = tab ? `${base}/tabs/${encodeURIComponent(tab.key)}` : base;
      const result = await request<DashboardMenuSnapshot>(path, {
        method: "PATCH", body: JSON.stringify({ enabled, expected_revision: tab ? tab.revision : item.revision }),
      });
      if (session.current !== sessionKey || sessionGeneration.current !== generation) return;
      latest.current = result;
      pendingChanges.current = pendingChanges.current.filter(pending => pending !== change);
      // Keep later clicks visible while accepting saved revisions and other server changes.
      setSnapshot(applyPendingChanges(result, pendingChanges.current));
      setLoadedSession(sessionKey);
      setError(null);
      try { localStorage.setItem(DASHBOARD_MENU_CHANGED, `${Date.now()}:${result.revision}`); } catch { /* polling also refreshes other sessions */ }
      window.dispatchEvent(new CustomEvent("tdo:dashboard-menu-updated"));
    } finally {
      // An old session may finish after the same account signs in again.
      // Only this request may release its mutation guard.
      if (session.current === sessionKey && sessionGeneration.current === generation && requestId === sequence.current) mutating.current = false;
    }
  }, [sessionKey]);

  const mutate = useCallback((item: DashboardMenuItem, enabled: boolean, tabKey?: string) => {
    if (!sessionKey || session.current !== sessionKey) return Promise.reject(new Error("Sign in before changing the menu."));
    const generation = sessionGeneration.current;
    const change: MenuChange = { itemId: item.id, enabled, tabKey };
    pendingChanges.current.push(change);
    setSnapshot(applyPendingChanges(latest.current, pendingChanges.current));
    queuedWrites.current += 1;
    const run = writeQueue.current.catch(() => undefined).then(() => writeMenu(generation, change));
    const settled = run
      .catch(async cause => {
        // Roll back only this click even if recovery fails; later clicks stay visible.
        if (session.current === sessionKey && sessionGeneration.current === generation) {
          pendingChanges.current = pendingChanges.current.filter(pending => pending !== change);
          setSnapshot(applyPendingChanges(latest.current, pendingChanges.current));
          mutating.current = false;
          await refresh();
        }
        throw cause;
      })
      .finally(() => {
        if (session.current !== sessionKey || sessionGeneration.current !== generation) return;
        queuedWrites.current -= 1;
        if (!queuedWrites.current && refreshQueued.current) void refresh();
      });
    // Recovery must finish before the next click reads the server revision.
    writeQueue.current = settled;
    return settled;
  }, [sessionKey, writeMenu, refresh]);

  const value = useMemo<DashboardMenuState>(() => {
    const current = loadedSession === sessionKey ? snapshot : emptySnapshot;
    const dashboards = installedDashboards(current.dashboards, installedPageNames);
    const owners = new Set(dashboards.flatMap(item => [...item.access_sections, ...(item.section ? [item.section] : [])]));
    return {
      ...current,
      dashboards,
      capabilities: current.capabilities.filter(item => !item.owner_sections || item.owner_sections.some(section => owners.has(section))),
      loading: Boolean(sessionKey && loadedSession !== sessionKey && !error),
      verified: Boolean(sessionKey && verifiedSession === sessionKey),
      error,
      refresh,
      setEnabled: (item, enabled) => mutate(item, enabled),
      setTabEnabled: (item, tabKey, enabled) => mutate(item, enabled, tabKey),
    };
  }, [snapshot, sessionKey, loadedSession, verifiedSession, error, refresh, mutate]);

  return <DashboardMenuContext.Provider value={value}>{children}</DashboardMenuContext.Provider>;
}

export function useDashboardMenu(): DashboardMenuState {
  const value = useContext(DashboardMenuContext);
  if (!value) throw new Error("DashboardMenuProvider is required.");
  return value;
}
