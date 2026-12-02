// Only server-backed snapshots may be evicted. Never remove drafts or preferences.
const CACHE_PREFIXES = [
  "productErrors.dashboard.",
  "tdo.settings.cache.",
  "seo-console:v1:",
  "seo-console:v2:",
];
const CACHE_KEYS = new Set([
  "vendor_tracker.local_cache",
  "sop.snapshot.v1",
  "sop.snapshot.wholesaleCs.v1",
]);

function writeAuthValue(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
    return;
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name !== "QuotaExceededError" && name !== "NS_ERROR_DOM_QUOTA_REACHED") throw error;
  }

  const caches: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const candidate = storage.key(index);
    if (candidate && (CACHE_KEYS.has(candidate) || CACHE_PREFIXES.some(prefix => candidate.startsWith(prefix)))) {
      caches.push(candidate);
    }
  }
  caches.forEach(candidate => storage.removeItem(candidate));
  storage.setItem(key, value);
}

/** User details are a convenience; the server verifies identity on every startup. */
export function cacheAuthUser(user: unknown, storage: Storage = localStorage): void {
  try {
    writeAuthValue(storage, "tdo_user", JSON.stringify(user));
  } catch {
    // Avoid retaining another user's cached identity when storage is full.
    try { storage.removeItem("tdo_user"); } catch { /* storage unavailable */ }
  }
}

export function storeAuthSession(token: string, user: unknown, storage: Storage = localStorage): void {
  try {
    writeAuthValue(storage, "tdo_token", token);
  } catch {
    throw new Error("Your browser could not save the login session. Free some storage for this site or try another browser profile, then sign in again.");
  }
  cacheAuthUser(user, storage);
}
