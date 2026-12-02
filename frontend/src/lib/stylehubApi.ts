type RequestOptions = RequestInit & { timeoutMs?: number; cacheMs?: number };

const cache = new Map<string, { expires: number; value: unknown }>();
const pending = new Map<string, Promise<unknown>>();
let sessionToken: string | null = null;
let generation = 0;

/** Absolute permanent link for an asset: never expires and opens without a login. */
export function styleHubPermanentLink(asset: { shareUrl?: string | null }): string | null {
  if (!asset.shareUrl) return null;
  try { return new URL(asset.shareUrl, window.location.origin).href; } catch { return null; }
}

export function invalidateStyleHubCache() {
  generation += 1;
  cache.clear();
  pending.clear();
}

export async function styleHubRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = localStorage.getItem("tdo_token");
  if (token !== sessionToken) {
    invalidateStyleHubCache();
    sessionToken = token;
  }
  const url = path.startsWith("/api/") ? path : `/api/v1/stylehub${path}`;
  const method = (options.method || "GET").toUpperCase();
  const cacheable = method === "GET" && !/upload-history|import-dropbox-folder|placement-requests|\/download/.test(url);
  const { timeoutMs = method === "GET" ? 30000 : 180000, cacheMs = cacheable ? 60000 : 0, ...init } = options;
  const key = `${generation}:${url}`;
  const cached = cache.get(key);
  if (cacheMs > 0 && cached && cached.expires > Date.now()) return cached.value as T;
  if (cacheMs > 0 && !init.signal && pending.has(key)) return pending.get(key) as Promise<T>;
  const version = generation;
  const run = async (): Promise<T> => {
    const controller = new AbortController();
    const abort = () => controller.abort(init.signal?.reason);
    if (init.signal?.aborted) abort();
    init.signal?.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), timeoutMs);
    try {
      const headers = new Headers(init.headers);
      if (!(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const response = await fetch(url, { ...init, headers, signal: controller.signal });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (${response.status})`);
      }
      const value = response.status === 204 ? undefined : await response.json();
      if (method !== "GET") invalidateStyleHubCache();
      else if (cacheMs > 0 && version === generation && token === localStorage.getItem("tdo_token")) {
        // Bound retained catalog pages; signed media URLs expire after 15 minutes.
        if (cache.size >= 30) cache.delete(cache.keys().next().value!);
        cache.set(key, { expires: Date.now() + Math.min(cacheMs, 60000), value });
      }
      return value as T;
    } catch (error) {
      if (controller.signal.aborted && !init.signal?.aborted) throw new Error("Request timed out. Please try again.");
      throw error;
    } finally {
      window.clearTimeout(timer);
      init.signal?.removeEventListener("abort", abort);
    }
  };
  const request = run();
  if (cacheMs > 0 && !init.signal) pending.set(key, request);
  try { return await request; }
  finally { if (pending.get(key) === request) pending.delete(key); }
}
