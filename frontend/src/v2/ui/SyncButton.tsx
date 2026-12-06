import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useLazyGetSyncStatusQuery, useSyncPageMutation } from "../api/v2Api";

/** Pages that read a live source (the server only accepts these). */
export const LIVE_PAGES = ["sales", "products", "wholesale", "orders", "customer-service", "seo", "email-marketing"];

interface Props {
  page: string;
  start?: string;
  end?: string;
  /** Re-read the page (called while the sync runs and once more when it's done). */
  onProgress: () => void;
}

/** "Sync now": pulls fresh data from the page's live sources, then shows it. Slow sources (Klaviyo, stock) keep running in the background. */
export function SyncButton({ page, start, end, onProgress }: Props) {
  const [sync, { isLoading }] = useSyncPageMutation();
  const [status] = useLazyGetSyncStatusQuery();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const poll = (round: number) => {
    timer.current = window.setTimeout(async () => {
      try {
        const r = await status(page, false).unwrap();
        onProgress();
        if (r.syncing && round < 200) return poll(round + 1);
      } catch {
        setError(true);
      }
      setBusy(false);
    }, round === 0 ? 2500 : 4000);
  };

  const click = async () => {
    setError(false);
    setBusy(true);
    try {
      await sync({ page, start, end }).unwrap();
      poll(0);
    } catch {
      setError(true);
      setBusy(false);
    }
  };

  const spinning = busy || isLoading;
  return (
    <button
      type="button"
      onClick={click}
      disabled={spinning}
      className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2 disabled:opacity-70"
      title={error ? "Sync didn't work. Try again." : "Pull fresh data from the live sources now"}
    >
      <RefreshCw size={15} className={`${error ? "text-red-500" : "text-dark-text3"} ${spinning ? "animate-spin" : ""}`} />
      {spinning ? "Syncing…" : error ? "Sync failed" : "Sync now"}
    </button>
  );
}
