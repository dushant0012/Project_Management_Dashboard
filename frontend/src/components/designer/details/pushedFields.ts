import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { ToolDeleteDialog } from "../../panel/ToolDeleteDialog";
import { api } from "../../../lib/api";

/* Which pushable components (Kind Name, Model, Drive, …) a user has sent to
   which Overview surface, and in what order. Same persistence shape as
   `useDetailsForm`/`useAttachedWidgets`: localStorage first — synchronous, so
   a reload has it before anything async resolves — then the preferences API
   so the layout follows the user to another machine.

   Deliberately its own record, not folded into `DetailsForm` — a push is a
   *placement* (which surface, what order), not data. The field's own value
   still lives in `DetailsForm`; this only remembers where its widget card
   sits. */

const SAVE_DEBOUNCE_MS = 600;

export type Surface = "overview1" | "overview2";

/** One placement. `uid` is per-push, so the same field could in principle be
    pushed twice with two cards — reordered and removed independently.
    `x`/`y` are a free position on the surface's own canvas, top-left
    origin, in pixels — undefined until the card is actually dragged once,
    so a freshly-pushed card still gets a sensible auto-flow spot rather
    than piling up at (0,0). */
/** `manual` is true only once the user has actually dragged *this card's own*
    resize handle — it is the one thing that tells the renderer "this height
    was a deliberate choice, it's allowed to clip/scroll." A preset click or
    the default auto-placement also writes `w`/`h` (so the card has a real,
    non-jumping size to draw at), but leaves `manual` unset/false — so those
    sizes are only ever a *minimum*, never a forced, scrollable box. */
export type PushedItem = { uid: string; fieldId: string; x?: number; y?: number; w?: number; h?: number; manual?: boolean };

/** Where a component sat when it was taken off with "Cached deletion":
    fieldId -> its last placement. Re-adding the component to the same surface
    puts it back there; "Permanent deletion" clears the entry. */
type CachedLayouts = Record<Surface, Record<string, Omit<PushedItem, "uid" | "fieldId">>>;

type Store = { overview1: PushedItem[]; overview2: PushedItem[]; cached: CachedLayouts; defaultOverview2Applied?: boolean };

const EMPTY: Store = { overview1: [], overview2: [], cached: { overview1: {}, overview2: {} } };

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("tdo_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

const asItems = (value: unknown): PushedItem[] =>
  Array.isArray(value)
    ? value
        .filter(
          (v): v is PushedItem => !!v && typeof v === "object" && typeof v.uid === "string" && typeof v.fieldId === "string",
        )
        .map((v) => ({
          uid: v.uid,
          fieldId: v.fieldId,
          x: typeof v.x === "number" ? v.x : undefined,
          y: typeof v.y === "number" ? v.y : undefined,
          w: typeof v.w === "number" ? v.w : undefined,
          h: typeof v.h === "number" ? v.h : undefined,
          manual: v.manual === true ? true : undefined,
        }))
    : [];

const asCache = (value: unknown): Record<string, Omit<PushedItem, "uid" | "fieldId">> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, Omit<PushedItem, "uid" | "fieldId">>)
    : {};

function coerce(value: unknown): Store | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<Store>;
  return {
    overview1: asItems(v.overview1),
    overview2: asItems(v.overview2),
    cached: { overview1: asCache(v.cached?.overview1), overview2: asCache(v.cached?.overview2) },
    ...(v.defaultOverview2Applied === true ? { defaultOverview2Applied: true } : {}),
  };
}

/** A fresh card for `fieldId`, restored to its cached placement if it has one. */
function placeCard(prev: Store, surface: Surface, fieldId: string): Store {
  const { [fieldId]: layout, ...restCache } = prev.cached[surface];
  return {
    ...prev,
    [surface]: [...prev[surface], { ...(layout || {}), uid: newUid(), fieldId }],
    cached: { ...prev.cached, [surface]: restCache },
  };
}

/** Take `uid` off `surface`. "temporary" remembers its placement so re-adding
    restores it; "permanent" forgets it. */
function takeCard(prev: Store, surface: Surface, uid: string, mode: RemovalMode): Store {
  const item = prev[surface].find((it) => it.uid === uid);
  if (!item) return prev;
  const { uid: _uid, fieldId, ...layout } = item;
  const { [fieldId]: _old, ...restCache } = prev.cached[surface];
  return {
    ...prev,
    [surface]: prev[surface].filter((it) => it.uid !== uid),
    cached: { ...prev.cached, [surface]: mode === "temporary" ? { ...restCache, [fieldId]: layout } : restCache },
  };
}

export type RemovalMode = "temporary" | "permanent";

export type UsePushedFieldsOptions = {
  /** Restore the default once; later removals and custom layouts remain saved. */
  defaultOverview2?: string;
  /** A component's display name, for the removal dialog and the Recycle Bin. */
  labelOf?: (fieldId: string) => string | undefined;
  /** Human names for the two surfaces, e.g. { overview1: "the Whiteboard" }. */
  surfaceLabels?: Partial<Record<Surface, string>>;
};

const newUid = () => `pf-${Math.random().toString(36).slice(2, 10)}`;

function applyDefault(store: Store, fieldId?: string): Store {
  if (!fieldId || store.defaultOverview2Applied) return store;
  const next = store.overview2.length ? store : placeCard(store, "overview2", fieldId);
  return { ...next, defaultOverview2Applied: true };
}

export function usePushedFields(prefKey: string, options: UsePushedFieldsOptions = {}, writeEnabled = true, readEnabled = true) {
  const canWrite = useRef(writeEnabled && readEnabled);
  canWrite.current = writeEnabled && readEnabled;
  const localKey = `tdo.pushedFields.${prefKey}`;
  const [store, setStore] = useState<Store>(() => {
    try {
      return applyDefault(coerce(JSON.parse(localStorage.getItem(localKey) || "null")) ?? EMPTY, options.defaultOverview2);
    } catch {
      return applyDefault(EMPTY, options.defaultOverview2);
    }
  });
  const timer = useRef<number | null>(null);
  const loaded = useRef(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (!readEnabled) return;
    let cancelled = false;
    fetch(`/api/preferences/${prefKey}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled || loaded.current) return;
        const remote = coerce(body?.value);
        if (remote) setStore(applyDefault(remote, options.defaultOverview2));
      })
      .catch(() => {
        /* Offline — the local copy already loaded. */
      })
      .finally(() => { if (!cancelled) setHydrated(true); });
    return () => {
      cancelled = true;
    };
  }, [prefKey, readEnabled, options.defaultOverview2]);

  useEffect(() => {
    if (!writeEnabled || !readEnabled) return;
    // Wait for the saved layout before persisting an initial default over it.
    if (options.defaultOverview2 && !hydrated) return;
    try {
      localStorage.setItem(localKey, JSON.stringify(store));
    } catch {
      /* Quota or private mode; the server copy is still attempted. */
    }
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!canWrite.current) return;
      fetch(`/api/preferences/${prefKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ value: store }),
      }).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [store, localKey, prefKey, writeEnabled, readEnabled, hydrated, options.defaultOverview2]);

  /* Pushing the same field to a surface it is already on is a re-click, not
     a request for a second card — same one-per-slot rule the Tools panel
     uses. */
  const push = useCallback((surface: Surface, fieldId: string) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => {
      if (prev[surface].some((it) => it.fieldId === fieldId)) return prev;
      return placeCard(prev, surface, fieldId);
    });
  }, []);

  /** Remove without asking. Surfaces should call `requestRemove` instead;
      this is for programmatic clean-ups (migrations) only. Defaults to
      "temporary" so an un-routed caller fails safe. */
  const remove = useCallback((surface: Surface, uid: string, mode: RemovalMode = "temporary") => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => takeCard(prev, surface, uid, mode));
  }, []);

  /* Free placement — drop a card at any (x, y) on the surface's own canvas,
     not a swap within a list. This is the real "drag it anywhere" move. */
  const move = useCallback((surface: Surface, uid: string, x: number, y: number) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({
      ...prev,
      [surface]: prev[surface].map((it) => (it.uid === uid ? { ...it, x, y } : it)),
    }));
  }, []);

  /* Resize — a card's own width/height on the canvas, independent of its
     position. Same undefined-until-touched story as x/y: a card that was
     never resized falls back to the field's natural size. `manual` defaults
     true (an actual resize-handle drag, the only caller that omits it); a
     preset/auto-placement writing a starting size passes `manual: false` so
     the renderer still treats that size as a floor, not a hard, scrollable
     box. */
  const resize = useCallback((surface: Surface, uid: string, w: number, h: number, manual: boolean = true) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({
      ...prev,
      [surface]: prev[surface].map((it) => (it.uid === uid ? { ...it, w, h, manual: manual || undefined } : it)),
    }));
  }, []);

  const isPushed = useCallback(
    (fieldId: string) =>
      store.overview1.some((it) => it.fieldId === fieldId) || store.overview2.some((it) => it.fieldId === fieldId),
    [store],
  );

  /** Whether this exact field currently has a card on this exact surface —
      the per-surface check the toggle UI needs, as opposed to `isPushed`'s
      either-surface check. */
  const isPushedOn = useCallback(
    (surface: Surface, fieldId: string) => store[surface].some((it) => it.fieldId === fieldId),
    [store],
  );

  /* Toggle: on if absent, off if present. Mirrors `push`'s one-per-slot rule
     for the "on" half; the "off" half removes every card this field has on
     that surface (normally just the one `push` would ever have created). */
  const toggle = useCallback((surface: Surface, fieldId: string) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => {
      const present = prev[surface].find((it) => it.fieldId === fieldId);
      return present ? takeCard(prev, surface, present.uid, "temporary") : placeCard(prev, surface, fieldId);
    });
  }, []);

  /* ── The ask ──────────────────────────────────────────────
     The same two-way choice tools get (see `useAttachedWidgets`), built into
     the hook so every surface that removes a component asks by construction.
     "Cached deletion" keeps the card's place and size for when it is re-added;
     "Permanent deletion" forgets them and records the removal in the Recycle
     Bin with everything needed to put it back. */
  const [pending, setPending] = useState<{ surface: Surface; uid: string } | null>(null);
  useEffect(() => { if (!writeEnabled || !readEnabled) setPending(null); }, [writeEnabled, readEnabled]);
  const storeRef = useRef(store);
  storeRef.current = store;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const requestRemove = useCallback((surface: Surface, uid: string) => {
    if (!canWrite.current) return;
    if (storeRef.current[surface].some((it) => it.uid === uid)) setPending({ surface, uid });
  }, []);

  /** Add if absent; if present, ask before removing. What the O1/O2 chips call. */
  const requestToggle = useCallback((surface: Surface, fieldId: string) => {
    if (!canWrite.current) return;
    const present = storeRef.current[surface].find((it) => it.fieldId === fieldId);
    if (present) setPending({ surface, uid: present.uid });
    else push(surface, fieldId);
  }, [push]);

  const finishRemoval = useCallback((mode: RemovalMode) => {
    if (!canWrite.current) return;
    const current = pending;
    setPending(null);
    if (!current) return;
    const item = storeRef.current[current.surface].find((it) => it.uid === current.uid);
    if (!item) return;
    if (mode === "permanent") {
      const { labelOf, surfaceLabels } = optionsRef.current;
      const where = surfaceLabels?.[current.surface];
      /* Fire-and-forget, like tools: a failure to record must never block the
         delete the user asked for. */
      void api.recycleBin.record({
        entity_type: "component",
        entity_id: `${prefKey}:${current.surface}:${item.uid}`,
        label: `${labelOf?.(item.fieldId) || item.fieldId}${where ? ` on ${where}` : ""}`,
        surface: prefKey,
        payload: { prefKey, surface: current.surface, item },
      }).catch(() => {});
    }
    remove(current.surface, current.uid, mode);
  }, [pending, prefKey, remove]);

  const pendingItem = pending ? store[pending.surface].find((it) => it.uid === pending.uid) : undefined;
  const removalDialog = createElement(ToolDeleteDialog, {
    open: writeEnabled && readEnabled && pendingItem !== undefined,
    toolLabel: pendingItem ? options.labelOf?.(pendingItem.fieldId) || "this component" : "",
    /* A placed component always has a place worth keeping. */
    hasData: true,
    onKeep: () => finishRemoval("temporary"),
    onPurge: () => finishRemoval("permanent"),
    onCancel: () => setPending(null),
  });

  return {
    overview1: store.overview1,
    overview2: store.overview2,
    /** True once the server copy has answered (or failed); before that only the local copy is known. */
    hydrated,
    push,
    remove,
    /** Ask first. This is the removal path every surface should call. */
    requestRemove,
    requestToggle,
    /** Render once per hook instance, anywhere — it portals to the body. */
    removalDialog,
    move,
    resize,
    isPushed,
    isPushedOn,
    toggle,
  };
}

export type UsePushedFieldsReturn = ReturnType<typeof usePushedFields>;
