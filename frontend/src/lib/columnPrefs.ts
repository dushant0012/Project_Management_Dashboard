// Per-user column-visibility preferences.
// -------------------------------------------------------------------------
// Table "show / hide columns" choices in Listing Maintenance are stored in
// localStorage so they survive a page refresh or a logout / login. These
// helpers namespace every key by the logged-in user, so each user keeps their
// own column layout — two users on the same browser no longer overwrite each
// other's choices.

/** A short, stable tag for the current user (id → email → name → "anon"). */
function currentUserTag(): string {
  try {
    const u = JSON.parse(localStorage.getItem("tdo_user") || "null");
    const id = u && (u.id ?? u.email ?? u.name);
    if (id !== undefined && id !== null && id !== "") return String(id);
  } catch {
    /* ignore malformed storage */
  }
  return "anon";
}

/** A localStorage key namespaced to the logged-in user. */
export function userColumnKey(base: string): string {
  return `${base}::u:${currentUserTag()}`;
}

/** Load a per-user JSON preference, returning `fallback` when absent/invalid. */
export function loadUserColumns<T>(base: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(userColumnKey(base));
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Persist a per-user JSON preference. */
export function saveUserColumns(base: string, value: unknown): void {
  try {
    localStorage.setItem(userColumnKey(base), JSON.stringify(value));
  } catch {
    /* ignore quota / serialization errors */
  }
}

/** Toggle a current table field without hiding its last visible column. */
export function toggleColumnVisibility(
  previous: Record<string, boolean>,
  keys: readonly string[],
  key: string,
  defaults: Record<string, boolean> = {},
): Record<string, boolean> {
  if (!keys.includes(key)) return previous;
  const visible = (field: string) => previous[field] ?? defaults[field] ?? true;
  if (visible(key) && keys.filter(visible).length <= 1) return previous;
  return { ...previous, [key]: !visible(key) };
}

// Generic aliases used by non-column dashboard filters.
export const loadUserPreference = loadUserColumns;
export const saveUserPreference = saveUserColumns;

/** Keep known columns, append newly created columns, and pin protected columns first. */
export function normalizeColumnOrder(keys: readonly string[], saved: readonly string[], pinned: readonly string[] = []): string[] {
  const known = new Set(keys);
  return [...new Set([...pinned, ...saved, ...keys])].filter(key => known.has(key));
}

/** Move one column to another's position while preserving pinned columns. */
export function moveColumnOrder(order: readonly string[], source: string, target: string, pinned: readonly string[] = []): string[] {
  if (source === target || pinned.includes(source) || pinned.includes(target)) return [...order];
  const sourceIndex = order.indexOf(source), targetIndex = order.indexOf(target);
  if (sourceIndex < 0 || targetIndex < 0) return [...order];
  const next = [...order];
  next.splice(sourceIndex, 1);
  next.splice(targetIndex, 0, source);
  return next;
}
