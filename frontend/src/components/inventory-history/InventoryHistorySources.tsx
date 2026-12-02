import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, FileText, RefreshCw, Shield, ShoppingBag } from "lucide-react";
import { inventoryHistoryApi, type InventorySource } from "../../lib/inventoryHistoryApi";
import { button, Loading, Message, SourceLink, timestamp } from "./presentation";

const labels = { connected: "Connected", stale: "Showing saved history", not_connected: "Not connected" };

function refreshMessage(source: InventorySource, running = false): string {
  if (running) return source.last_success_at ? "Refresh started. Saved history remains available." : "Refresh started.";
  if (source.status === "connected") return "History refreshed.";
  return source.last_success_at ? "Refresh finished. Your saved history is still available." : "Refresh finished. The source is not connected yet.";
}

export default function InventoryHistorySources({ onRefreshed }: { onRefreshed?: () => void }) {
  const [source, setSource] = useState<InventorySource | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [starting, setStarting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const active = useRef(true), wasRefreshing = useRef(false), callback = useRef(onRefreshed);
  callback.current = onRefreshed;
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    let ignore = false;
    setError(false);
    inventoryHistoryApi.source(controller.signal).then(value => {
      if (ignore) return;
      setSource(value); wasRefreshing.current = value.refresh_in_progress;
    }).catch(() => { if (!ignore) setError(true); });
    return () => { ignore = true; controller.abort(); };
  }, [revision]);
  useEffect(() => {
    if (!source?.refresh_in_progress) return;
    let ignore = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      inventoryHistoryApi.source(controller.signal).then(value => {
        if (ignore) return;
        setSource(value); setError(false);
        if (wasRefreshing.current && !value.refresh_in_progress) {
          setFeedback(refreshMessage(value));
          callback.current?.();
        }
        wasRefreshing.current = value.refresh_in_progress;
      }).catch(() => { if (!ignore) { setError(true); setFeedback("The refresh status is unavailable. Check again in a moment."); } });
    }, 4000);
    return () => { ignore = true; controller.abort(); window.clearTimeout(timer); };
  }, [source]);

  async function refresh() {
    if (starting || source?.refresh_in_progress) return;
    setStarting(true); setFeedback("");
    try {
      const value = await inventoryHistoryApi.refresh();
      if (!active.current) return;
      wasRefreshing.current = value.refresh_in_progress || Boolean(value.queued);
      setSource({ ...value, refresh_in_progress: wasRefreshing.current });
      setFeedback(refreshMessage(value, wasRefreshing.current));
      if (!wasRefreshing.current) callback.current?.();
    } catch {
      if (active.current) setFeedback(source?.last_success_at ? "The refresh could not start. Your saved history is still available." : "The refresh could not start. Please try again.");
    } finally { if (active.current) setStarting(false); }
  }

  if (!source) return error ? <Message retry={() => setRevision(value => value + 1)}>Source status is temporarily unavailable.</Message> : <Loading label="Checking inventory history sources…" kind="sources" />;
  const busy = starting || source.refresh_in_progress;
  const sheetState = busy ? "running" : source.status === "connected" ? "ok" : source.status === "stale" ? "warn" : "off";
  const shopifyState = source.shopify?.status === "connected" ? "ok" : source.shopify?.status === "stale" ? "warn" : "off";
  // Same layout as the W List / Products Connections tab: diagnostics banner, then source cards.
  return (
    <div className="min-w-0 space-y-4 text-dark-text">
      {error && <Message retry={() => setRevision(value => value + 1)}>Source status could not be updated. The last known status is shown below.</Message>}
      <div className="flex items-start gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
        <Shield size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-indigo-500" />
        <div>
          <h2 className="text-xs font-semibold tracking-wide text-indigo-600 dark:text-indigo-400">Connection Diagnostics</h2>
          <p className="mt-0.5 text-[11px] text-dark-text3">This page reads the Viktor inventory log from Google Sheets and product details from Shopify. Nothing is written back to either.</p>
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        {sourceCard({ label: "Google Sheets connection", icon: <FileText size={15} />, tone: "emerald", title: "Google Sheets API", subtitle: "Viktor Inventory Update Tracker", state: sheetState,
          status: busy ? "Refreshing…" : labels[source.status],
          description: "Pulls recorded inventory changes, before/after quantities, requester, reason and the original Slack instruction.",
          uses: ["Inventory history", "Variant history"],
          rows: [["Source range", "Sheet1 · columns A–N"], ["Access", "Read only"], ["Last successful refresh", timestamp(source.last_success_at)], ["Last attempt", timestamp(source.last_attempt_at)],
            ...(source.counts.populated_rows !== undefined ? [["Imported log entries", source.counts.populated_rows.toLocaleString()] as [string, string]] : []),
            ...(source.counts.blank_rows !== undefined ? [["Blank source rows", source.counts.blank_rows.toLocaleString()] as [string, string]] : [])],
          children: <>
            {source.status !== "connected" && <p className="text-[11px] text-dark-text2">{source.last_success_at ? "The sheet could not be refreshed. Your last imported history is available." : "History will appear when the sheet is connected and its first import finishes."}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SourceLink href={source.sheet_url}>Open Sheet</SourceLink>
              <button type="button" className={button} onClick={refresh} disabled={!source.can_refresh || busy} aria-busy={busy}>
                <RefreshCw size={13} aria-hidden="true" className={busy ? "motion-safe:animate-spin" : ""} />{busy ? "Refreshing…" : "Refresh history"}
              </button>
            </div>
            {feedback && <p role="status" className="text-[11px] text-dark-text2">{feedback}</p>}
          </> })}

        {sourceCard({ label: "Shopify connection", icon: <ShoppingBag size={15} />, tone: "indigo", title: "Shopify Admin API", subtitle: "Product details", state: shopifyState,
          status: source.shopify?.status === "stale" ? "Showing saved product details" : source.shopify ? labels[source.shopify.status] : "Not connected",
          description: "Confirmed product matches, images, options and current quantities. Recorded history stays available without a product match.",
          uses: ["Product details", "Variant options", "Current quantities"],
          rows: [["Access", "Read only"], ["Inventory quantities", "No changes sent to Shopify"], ["Last successful refresh", timestamp(source.shopify?.last_success_at)], ["Last attempt", timestamp(source.shopify?.last_attempt_at)]] })}
      </div>
    </div>
  );
}

const ICON_TILE = { emerald: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400", indigo: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400", } as const;
const STATE_BADGE = {
  ok: "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  running: "border-indigo-500/20 bg-indigo-500/10 text-indigo-700 dark:text-indigo-400",
  warn: "border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  off: "border-dark-border bg-dark-bg3 text-dark-text2",
} as const;

/** One source card, matching the W List Connections card. Called as a function (not <SourceCard>) so its markup stays in this tree. */
function sourceCard({ label, icon, tone, title, subtitle, state, status, description, uses, rows, children }: {
  label: string; icon: ReactNode; tone: keyof typeof ICON_TILE; title: string; subtitle: string; state: keyof typeof STATE_BADGE; status: string;
  description: string; uses: string[]; rows: [string, string][]; children?: ReactNode;
}) {
  return (
    <section aria-label={label} className="card min-w-0 border-dark-border transition-all duration-300 hover:border-indigo-500/30">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <div aria-hidden="true" className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${ICON_TILE[tone]}`}>{icon}</div>
          <div className="min-w-0"><h3 className="text-xs font-bold text-dark-text">{title}</h3><p className="truncate text-[10px] text-dark-text3">{subtitle}</p></div>
        </div>
        <div className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATE_BADGE[state]}`}>
          {state === "running" ? <RefreshCw size={10} aria-hidden="true" className="motion-safe:animate-spin" /> : state === "off" ? <CircleAlert size={10} aria-hidden="true" /> : <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${state === "ok" ? "bg-emerald-500 motion-safe:animate-pulse" : "bg-amber-500"}`} />}
          {status}
        </div>
      </div>
      <p className="mb-4 text-[11px] leading-relaxed text-dark-text3">{description}</p>
      <div className="mb-4">
        <div className="mb-2 text-[10px] uppercase tracking-wider text-dark-text3">Used in</div>
        <div className="flex flex-wrap gap-1.5">{uses.map(item => <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>)}</div>
      </div>
      {(rows.length > 0 || children) && <div className="space-y-2 border-t border-dark-border/40 pt-3 text-[11px]">
        {rows.map(([key, value]) => <div key={key} className="flex items-center justify-between gap-3"><span className="text-dark-text3">{key}</span><span className="text-right font-semibold text-dark-text2">{value}</span></div>)}
        {children}
      </div>}
    </section>
  );
}
