/* ── Recovery from a stale dynamic import ──────────────────────────────
 *
 * The app is code-split across ~45 lazy routes, so a tab that has been open
 * across a deployment is holding an index.html that names chunk files by their
 * old content hash. If those files are gone, the next navigation throws
 * "Failed to fetch dynamically imported module" and the route never mounts.
 *
 * The deployment now keeps old chunks on disk, which is the actual fix. This is
 * the seatbelt for the cases that remain: a chunk pruned after the retention
 * window, a request that lands mid-swap, a proxy serving a stale index.html.
 *
 * Rules this follows, because a reload loop is far worse than the error it
 * replaces:
 *   - reload at most ONCE per session, guarded in sessionStorage
 *   - the guard is cleared only after a load that stayed healthy, so a site
 *     that is genuinely broken shows a message instead of cycling
 *   - the route is preserved (location.reload keeps the URL)
 */

const GUARD_KEY = "tdo:chunk-reload";
/** A guard older than this is treated as a new incident, not the same one. */
const GUARD_TTL_MS = 60_000;

type Guard = { at: number; path: string };

function readGuard(): Guard | null {
  try {
    const raw = sessionStorage.getItem(GUARD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Guard;
    if (!parsed?.at || Date.now() - parsed.at > GUARD_TTL_MS) return null;
    return parsed;
  } catch {
    // Private mode, blocked storage: behave as if we have never reloaded. One
    // extra reload is acceptable; refusing to recover at all is not.
    return null;
  }
}

function writeGuard() {
  try {
    sessionStorage.setItem(
      GUARD_KEY,
      JSON.stringify({ at: Date.now(), path: window.location.pathname } satisfies Guard),
    );
  } catch {
    /* storage unavailable — see readGuard */
  }
}

export function clearChunkReloadGuard() {
  try {
    sessionStorage.removeItem(GUARD_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Has a recovery reload already been spent on this incident? */
export function chunkReloadAlreadyTried(): boolean {
  return readGuard() !== null;
}

/* Matches what browsers actually throw, which differs per engine:
 *   Chrome  "Failed to fetch dynamically imported module: https://…/x.js"
 *   Firefox "error loading dynamically imported module"
 *   Safari  "Importing a module script failed."
 * webpack's ChunkLoadError name is included for completeness. */
const CHUNK_ERROR_PATTERN =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|failed to load module script|chunkloaderror|loading chunk \d+ failed|failed to import|is not a valid javascript mime type|expected a javascript-or-wasm module script|disallowed mime type/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") return CHUNK_ERROR_PATTERN.test(error);
  const candidate = error as { name?: string; message?: string };
  return CHUNK_ERROR_PATTERN.test(`${candidate.name ?? ""} ${candidate.message ?? ""}`);
}

/**
 * Reload once to pick up the current index.html, keeping the user on the same
 * route. Returns false when the reload has already been spent, which is the
 * caller's signal to show the "Updating application…" screen instead.
 */
export function recoverFromChunkError(): boolean {
  if (chunkReloadAlreadyTried()) return false;
  writeGuard();
  // `reload()` re-requests the document at the SAME url, so the route the user
  // asked for is preserved and the fresh index.html brings current hashes.
  window.location.reload();
  return true;
}

/**
 * Install listeners for the chunk failures React never sees.
 *
 * React's ErrorBoundary catches a failed lazy import during render, but a
 * module preload that fails in the background, or a rejected import() outside
 * the render path, surfaces only on window. Call once at startup.
 */
export function installChunkRecovery() {
  // Vite fires this when a modulepreload it injected cannot be fetched. It is
  // the earliest and most reliable signal that this tab's build is stale.
  window.addEventListener("vite:preloadError", (event) => {
    event.preventDefault(); // otherwise Vite rethrows and the tab just breaks
    recoverFromChunkError();
  });

  window.addEventListener("unhandledrejection", (event) => {
    if (isChunkLoadError(event.reason)) {
      event.preventDefault();
      recoverFromChunkError();
    }
  });

  window.addEventListener("error", (event) => {
    if (isChunkLoadError(event.error) || isChunkLoadError(event.message)) {
      recoverFromChunkError();
    }
  });

  /* If the app is still alive a few seconds after startup, whatever incident
     caused the last reload is over. Clearing the guard here means the NEXT
     deployment gets a fresh reload allowance, while a tab that is crash-looping
     never reaches this point and so is never granted another one. */
  window.setTimeout(clearChunkReloadGuard, 10_000);
}
