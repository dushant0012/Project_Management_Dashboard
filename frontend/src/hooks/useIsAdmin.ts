import { useState } from "react";

/* ── "Is the signed-in user an admin?" ─────────────────────────
 * Deliberately NOT `useAuth()`.
 *
 * `useAuth` is not backed by a context: every call mounts its own `useState`
 * and its own `useEffect` that fetches `/api/sections`. App.tsx calls it once
 * and passes the result down as a prop, which is fine — but the delete gates
 * added for the tools work live in shared components (`SectionToolGap` renders
 * once per drop gap, and a customer popup has many). Calling `useAuth` there
 * meant a burst of duplicate section requests every time a popup opened, each
 * one re-rendering that subtree as it resolved. That churn lands in the middle
 * of typing, which is how pasting into a Sheet tool started dropping input.
 *
 * The role is already in the session `useAuth` itself seeds from — the stored
 * user — so this reads that directly: no request, no effect, no second copy of
 * auth state, and synchronous on first render so a bin never flickers into
 * view before the role is known.
 *
 * A role change still requires signing in again, exactly as it did before —
 * `useAuth` seeds `user` from this same key on mount.
 */
function readIsAdmin(): boolean {
  try {
    const raw = localStorage.getItem("tdo_user");
    if (!raw) return false;
    return (JSON.parse(raw) as { role?: string } | null)?.role === "admin";
  } catch {
    /* Corrupt or unreadable storage: fail CLOSED. Wrongly hiding a bin from an
       admin is a moment's confusion; wrongly showing one is a delete nobody
       was entitled to make. */
    return false;
  }
}

export function useIsAdmin(): boolean {
  /* Read once per mount via the lazy initialiser — this cannot change without
     a new session, so re-reading on every render would be pure work. */
  const [isAdmin] = useState(readIsAdmin);
  return isAdmin;
}
