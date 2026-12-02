import { useCallback, useEffect, useRef, useState } from "react";

/* ── Team-shared title overrides ───────────────────────────────
 * The same contract as the Designer's `useCustomHeaders` — `{ get, set }` over
 * an id -> text record, localStorage first so a reload has the names before any
 * request resolves, then the server, debounced.
 *
 * ONE DELIBERATE DIFFERENCE, and it is the whole point of this file: it talks
 * to `/api/shared-labels`, not `/api/preferences`. Preferences are PER USER. A
 * title is not: if one person renames "Country" to "Region" and nobody else
 * sees it, the team is looking at two different screens and describing them to
 * each other on a call. A rename here is a rename for everyone.
 *
 * The local copy is still kept, but only as a paint-before-the-network cache —
 * the server value wins the moment it lands, because someone else may have
 * renamed something since this browser last looked.
 */

const SAVE_DEBOUNCE_MS = 600;

export type LabelOverrides = Record<string, string>;

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("tdo_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function coerce(value: unknown): LabelOverrides | null {
  if (!value || typeof value !== "object") return null;
  const out: LabelOverrides = {};
  for (const [id, text] of Object.entries(value as Record<string, unknown>)) {
    if (typeof text === "string" && text.trim()) out[id] = text;
  }
  return out;
}

export function useSharedLabels(labelKey: string) {
  const localKey = `tdo.sharedLabels.${labelKey}`;
  const [overrides, setOverrides] = useState<LabelOverrides>(() => {
    try {
      return coerce(JSON.parse(localStorage.getItem(localKey) || "null")) ?? {};
    } catch {
      return {};
    }
  });
  const timer = useRef<number | null>(null);
  /* Set as soon as this browser makes an edit. A late server response must not
     overwrite a rename the user has just typed — which is the race that makes
     a shared store feel broken ("it changed back"). */
  const dirty = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/shared-labels/${labelKey}`, { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(body => {
        if (cancelled || dirty.current) return;
        const remote = coerce(body?.value);
        /* An absent/blank server record is meaningful: it means nothing has
           been renamed. Adopt it, so a rename someone else CLEARED does not
           live on forever in this browser's local copy. */
        setOverrides(remote ?? {});
      })
      .catch(() => {
        /* Offline, or the backend is not running — the local copy already
           painted, and the defaults are correct English either way. */
      });
    return () => { cancelled = true; };
  }, [labelKey]);

  useEffect(() => {
    try {
      localStorage.setItem(localKey, JSON.stringify(overrides));
    } catch {
      /* Quota or private mode; the server copy is still attempted. */
    }
    if (!dirty.current) return; // never PUT the value we just GET-ed back
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      fetch(`/api/shared-labels/${labelKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ value: overrides }),
      }).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [overrides, localKey, labelKey]);

  /** The text to show: the saved override, or the caller's own default. */
  const get = useCallback(
    (id: string, fallback: string) => {
      const v = overrides[id];
      return v && v.trim() ? v : fallback;
    },
    [overrides],
  );

  /** Save a rename. Empty or whitespace-only CLEARS the override rather than
   *  storing a blank, so the box falls back to its real name instead of
   *  rendering an untitled field nobody can identify. */
  const set = useCallback((id: string, value: string) => {
    dirty.current = true;
    const trimmed = value.trim();
    setOverrides(prev => {
      if (!trimmed) {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      }
      if (prev[id] === trimmed) return prev;
      return { ...prev, [id]: trimmed };
    });
  }, []);

  /** True when this id carries a rename — lets the UI offer "reset to default"
   *  only where there is something to reset. */
  const isRenamed = useCallback((id: string) => Boolean(overrides[id]?.trim()), [overrides]);

  return { overrides, get, set, isRenamed };
}

export type UseSharedLabelsReturn = ReturnType<typeof useSharedLabels>;
