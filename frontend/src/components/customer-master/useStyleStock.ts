import { useCallback, useEffect, useRef, useState } from "react";
import { api, type StyleStockEntry } from "../../lib/api";

/* ── Stock, on its own clock ───────────────────────────────────────────────
 * The Styles Bought sheet used to read its stock figures out of the
 * `/order-details` response, and that response is held in a module-level Map
 * for the life of the tab with no expiry. Order history barely changes, so
 * caching it hard is right. Stock changes constantly, so caching it the same
 * way is not: reopening a customer an hour later re-used the inventory numbers
 * fetched on the first open, indefinitely, and nothing short of a page reload
 * refreshed them.
 *
 * This hook reads the numbers separately, on a short TTL of its own, and leaves
 * the order-history cache exactly as it was.
 *
 * THREE THINGS IT HAS TO GET RIGHT
 *   1. ONE request per sheet, not one per row. The styles are batched into a
 *      single call, and a second render with the same styles reuses the result
 *      rather than asking again.
 *   2. A LATE RESPONSE FOR THE PREVIOUS CUSTOMER IS DROPPED. Switching customer
 *      while a request is in flight must never paint one person's stock under
 *      another's styles, so every response is checked against the request that
 *      is current when it lands.
 *   3. A FAILURE IS A FAILURE. On error the hook reports `error` and holds no
 *      data: the sheet then falls back to what the order-details response
 *      carried, which is labelled with its own age, rather than silently
 *      showing figures that a failed refresh was supposed to replace.
 */

export type StyleStockMap = Record<string, StyleStockEntry>;

/** Long enough that scrolling a sheet costs nothing, short enough that a
 *  reopened popup is not quoting an hour-old number. */
const TTL_MS = 2 * 60 * 1000;

/** The endpoint's own cap. Asking for more would be silently truncated there,
 *  so it is truncated here where the sheet can be honest about it. */
const MAX_STYLES = 200;

type CacheRow = { at: number; data: StyleStockMap };
const CACHE = new Map<string, CacheRow>();

const cacheKey = (styles: string[], store: string | null | undefined) =>
  `${store || "*"}::${styles.join(",")}`;

export type UseStyleStock = {
  stock: StyleStockMap;
  loading: boolean;
  error: boolean;
  /** Re-read now, ignoring the TTL — for a "Refresh" control. */
  refresh: () => void;
};

export function useStyleStock(
  styles: string[],
  store?: string | null,
  enabled = true,
): UseStyleStock {
  const [stock, setStock] = useState<StyleStockMap>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);

  /* The styles arrive as a new array on every render. Joining them gives a
     value that changes only when the SET changes, which is what the effect
     should actually depend on — depending on the array itself would refetch on
     every keystroke anywhere on the page. */
  const wanted = styles
    .map(style => String(style || "").trim().toUpperCase())
    .filter(Boolean);
  const unique = Array.from(new Set(wanted)).sort().slice(0, MAX_STYLES);
  const key = cacheKey(unique, store);

  /* Which request is current. Incremented on every run, so a response that
     lands after the customer changed can tell that it is no longer wanted. */
  const runRef = useRef(0);

  useEffect(() => {
    if (!enabled || unique.length === 0) {
      setStock({});
      setError(false);
      return;
    }

    const cached = CACHE.get(key);
    if (cached && Date.now() - cached.at < TTL_MS && nonce === 0) {
      setStock(cached.data);
      setError(false);
      return;
    }

    const run = ++runRef.current;
    let live = true;
    setLoading(true);
    api.customerMaster
      .styleStock(unique, store)
      .then(res => {
        /* Rule 2: both guards are needed. `live` covers the unmount, `run`
           covers a second request started before this one came back. */
        if (!live || run !== runRef.current) return;
        CACHE.set(key, { at: Date.now(), data: res.stock_by_style || {} });
        setStock(res.stock_by_style || {});
        setError(false);
      })
      .catch(() => {
        if (!live || run !== runRef.current) return;
        /* Rule 3: no data, and say so. Never fall back silently to a figure the
           refresh was meant to replace. */
        setStock({});
        setError(true);
      })
      .finally(() => {
        if (live && run === runRef.current) setLoading(false);
      });

    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, nonce]);

  const refresh = useCallback(() => {
    CACHE.delete(key);
    setNonce(n => n + 1);
  }, [key]);

  return { stock, loading, error, refresh };
}
