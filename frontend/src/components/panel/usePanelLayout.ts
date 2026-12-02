import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_LAYOUT, PANEL_PREF_KEY, type PanelLayout, type WidgetInstance } from "./types";
import { REGISTRY, REGISTRY_BY_ID } from "./registry";

/* Layout persistence, deliberately kept out of the redux store.

   Three people are adding tabs to the Task Tracker right now, so registering a
   slice would mean editing store/index.ts and fighting them over the same three
   lines. A plain fetch needs no registration and nothing outside this folder.

   localStorage is written first and synchronously, so the panel survives a
   reload even when the API is unreachable; the server copy is what makes the
   layout follow the user to another machine. */

const SAVE_DEBOUNCE_MS = 600;

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("tdo_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** A stored layout can be older than the code reading it, so treat anything
    that isn't the shape we expect as absent rather than trusting it. */
function coerce(value: unknown): PanelLayout | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<PanelLayout>;
  if (v.v !== 1 || !Array.isArray(v.items)) return null;
  return {
    v: 1,
    open: typeof v.open === "boolean" ? v.open : DEFAULT_LAYOUT.open,
    width: typeof v.width === "number" ? v.width : DEFAULT_LAYOUT.width,
    items: dedupe(v.items.filter((it) => it && typeof it.uid === "string" && typeof it.id === "string")),
    t: typeof v.t === "number" ? v.t : 0,
  };
}

/** One card per tool, keeping the first placement.
 *
 *  The panel enforces this when a widget is added, but a layout can hold
 *  duplicates that never went through that path: the shipped default and the
 *  Manager preset both used to carry Overall Progress and Status Breakdown,
 *  which are now one widget under one id. Without this, every panel saved
 *  before the merge would show it twice.
 *
 *  Aliases are resolved first, so a stored `status` counts as the `progress`
 *  it now maps to rather than surviving as a second copy of it. Runs on every
 *  load and is idempotent — a layout with no duplicates comes back unchanged. */
function dedupe(items: WidgetInstance[]): WidgetInstance[] {
  const seen = new Set<string>();
  return items.filter((it) => {
    const canonical = REGISTRY_BY_ID[it.id]?.id ?? it.id;
    if (seen.has(canonical)) return false;
    seen.add(canonical);
    return true;
  });
}

/** Every tool in `REGISTRY` is meant to be permanently on the panel — the
    client no longer wants "drag it in from the library" as the only way to
    get a tool onto the board. A stored layout (the shipped default, an old
    save, a preset) only ever names a handful of them, so whatever it's
    missing is appended here, in registry order, with that widget's own
    defaults. Deterministic `uid`s (`w-<id>`, the same scheme the shipped
    default already uses) rather than random ones, so re-running this against
    an already-complete layout never adds a second copy of anything — the
    dedupe above only catches literal duplicates, not "did we already patch
    this in before". */
function mergeRegistryDefaults(items: WidgetInstance[]): { items: WidgetInstance[]; added: boolean } {
  const present = new Set(items.map((it) => REGISTRY_BY_ID[it.id]?.id ?? it.id));
  const missing = REGISTRY.filter((w) => !present.has(w.id));
  if (!missing.length) return { items, added: false };
  return {
    items: [...items, ...missing.map((w) => ({ uid: `w-${w.id}`, id: w.id, settings: { ...w.defaults } }))],
    added: true,
  };
}

function readLocal(localKey: string): PanelLayout | null {
  try {
    return coerce(JSON.parse(localStorage.getItem(localKey) || "null"));
  } catch {
    return null;
  }
}

/** `prefKey` scopes the panel to one board.
 *
 *  It used to be a single constant, so every page holding a panel shared one
 *  layout. That was harmless while the widgets only displayed things; now that
 *  a ticked value narrows the board, a filter set on one dashboard would follow
 *  the user to another and quietly hide rows there — using names and statuses
 *  that board has never heard of. One key per board, so a filter belongs to the
 *  board it was set on. */
export function usePanelLayout(prefKey: string = PANEL_PREF_KEY, writeEnabled = true, readEnabled = true) {
  const canWrite = useRef(writeEnabled && readEnabled);
  const canRead = useRef(readEnabled);
  canWrite.current = writeEnabled && readEnabled;
  canRead.current = readEnabled;
  const localKey = `tdo.${prefKey}`;
  /* Set inside the lazy initializer below (which runs exactly once, on the
     very first render) — read afterward by the persist effect further down,
     since by the time any effect runs `layout.items` is already the merged
     array and recomputing against it would always find nothing missing. */
  const initMergeAdded = useRef(false);
  const [layout, setLayoutState] = useState<PanelLayout>(() => {
    const base = readLocal(localKey) ?? DEFAULT_LAYOUT;
    const merged = mergeRegistryDefaults(base.items);
    initMergeAdded.current = merged.added;
    return { ...base, items: merged.items };
  });
  const [saving, setSaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Last value written locally but not yet confirmed to the server. */
  const pending = useRef<PanelLayout | null>(null);
  /* Set once the user has touched the panel. A slow GET landing after that
     point must not overwrite what they just did. */
  const dirty = useRef(false);

  useEffect(() => {
    if (writeEnabled && readEnabled) return;
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    setSaving(false);
  }, [writeEnabled, readEnabled]);

  useEffect(() => {
    if (!readEnabled) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/preferences/${prefKey}`, { headers: authHeaders() });
        if (!res.ok) return;
        const body = await res.json();
        const remote = coerce(body?.value);
        if (!remote || cancelled || !canRead.current || dirty.current) return;

        /* A save is debounced, so a reload moments after a change can land
           before the PUT ever left. The server copy is then the older one, and
           taking it would silently undo what the user just did — the widget
           they added disappears on refresh. Newest write wins instead. */
        const local = readLocal(localKey);
        if (local && (local.t ?? 0) > (remote.t ?? 0)) return;

        const remoteMerged = mergeRegistryDefaults(remote.items);
        if (remoteMerged.added) {
          /* The remote copy itself is missing registry tools (an older save,
             from before some of them existed) — persist the completed set
             right back, the normal debounced way, rather than only ever
             showing it locally. */
          setLayout(() => ({ ...remote, items: remoteMerged.items }));
        } else {
          setLayoutState(remote);
        }
      } catch {
        /* Offline or unauthenticated — the local copy already loaded. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefKey, localKey, readEnabled]);

  const setLayout = useCallback((next: PanelLayout | ((prev: PanelLayout) => PanelLayout)) => {
    dirty.current = true;
    setLayoutState((prev) => {
      const draft = typeof next === "function" ? (next as (p: PanelLayout) => PanelLayout)(prev) : next;
      const safeItems = Array.isArray(draft?.items)
        ? draft.items
        : Array.isArray(prev?.items)
        ? prev.items
        : DEFAULT_LAYOUT.items;
      const value: PanelLayout = {
        v: 1,
        open: typeof draft?.open === "boolean" ? draft.open : (prev?.open ?? DEFAULT_LAYOUT.open),
        width: typeof draft?.width === "number" ? draft.width : (prev?.width ?? DEFAULT_LAYOUT.width),
        items: canWrite.current ? safeItems : prev.items,
        t: Date.now(),
      };

      try {
        localStorage.setItem(localKey, JSON.stringify(value));
      } catch {
        /* Quota or private mode — the server copy is still attempted below. */
      }

      // Read-only viewers may resize/open the panel locally. Do not send
      // automatic registry merges or a pending edit after live revocation.
      if (!canWrite.current) return value;

      /* Held so an unload can post whatever the debounce has not sent yet. */
      pending.current = value;

      if (timer.current) clearTimeout(timer.current);
      setSaving(true);
      timer.current = setTimeout(async () => {
        if (!canWrite.current) return;
        try {
          await fetch(`/api/preferences/${prefKey}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...authHeaders() },
            body: JSON.stringify({ value }),
          });
          pending.current = null;
        } catch {
          /* Kept locally; the next successful save carries it up. */
        } finally {
          setSaving(false);
        }
      }, SAVE_DEBOUNCE_MS);

      return value;
    });
  }, [prefKey, localKey]);

  /* The debounce is the whole problem on a hard refresh: a change made inside
     that window has been written locally but never posted, and the page is
     gone before the timer fires. `keepalive` is what lets a request outlive the
     document — a normal fetch here is cancelled on unload. `pagehide` rather
     than `beforeunload` because it also covers the bfcache and mobile. */
  useEffect(() => {
    const flush = () => {
      const value = pending.current;
      if (!value || !canWrite.current) return;
      if (timer.current) clearTimeout(timer.current);
      pending.current = null;
      try {
        fetch(`/api/preferences/${prefKey}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({ value }),
          keepalive: true,
        }).catch(() => {});
      } catch {
        /* Nothing else to try — localStorage already holds this exact value. */
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [prefKey]);

  /* The lazy `useState` initializer above already merged in whatever
     registry tools a stored local layout was missing, so the very first
     render already shows the complete set — but that merge only exists in
     memory until it is actually saved. `initMergeAdded` is what that
     initializer found; runs once, on mount, so a stored layout on disk
     becomes complete too (and a reorder of a newly-appended tool has
     something real to persist against), without re-running on every
     `setLayout` call this effect's own save triggers. The remote-fetch
     effect above handles the equivalent case for a layout that arrives from
     the server later, on its own. */
  useEffect(() => {
    if (initMergeAdded.current) setLayout((l) => l);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return { layout, setLayout, saving };
}
