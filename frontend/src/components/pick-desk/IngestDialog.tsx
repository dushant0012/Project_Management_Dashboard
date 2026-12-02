import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Check, Link2, Radio, RefreshCw } from "lucide-react";
import { pickDeskApi, type IngestStore, type IngestStoreCode } from "../../lib/pickDeskApi";
import { Modal } from "../panel/Modal";
import { BUTTON, BUTTON_PRIMARY, FIELD, PILL } from "./ui";

type Props = { canChange: boolean; onClose: () => void };
type Confirmation = "enable" | "pause";
type StoreAction = Confirmation | "check";
type Result = { tone: "success" | "warning" | "error"; text: string; details?: string[] };
type RegistrationResult = Result & { store: IngestStoreCode; name: string };

const readiness = [
  ["credentials", "Store credentials"],
  ["token", "Access token"],
  ["webhook_secret", "Webhook secret"],
] as const;
const success = "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
const warning = "border-amber-400/40 bg-amber-500/10 text-amber-800 dark:text-amber-200";
const danger = "border-red-400/40 bg-red-500/10 text-red-800 dark:text-red-200";
const notice = "rounded-md border px-3 py-2 text-xs leading-relaxed";
const label = "text-[11px] font-medium text-dark-text2";
const LIVE_DASHBOARD_URL = "https://tdowebapp.dtlamarketing.com";

const when = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
};
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

function lineChanges({ lines_changed, lines_created, lines_linked }: {
  lines_changed: number; lines_created?: number | null; lines_linked?: number | null;
}) {
  if (lines_created == null || lines_linked == null) return `${count(lines_changed, "line")} changed`;
  return `${lines_created} new · ${lines_linked} linked · ${lines_changed - lines_created - lines_linked} other changes`;
}

function IngestGuide({ canChange }: { canChange: boolean }) {
  return <div className="rounded-lg border border-dark-border bg-dark-bg3/35 px-4 py-3">
    {canChange && <>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-dark-text"><Radio size={15} aria-hidden className="text-dark-accent" /> Set up Shopify ingest</h3>
      <ol className="mt-2 grid gap-2 text-xs leading-relaxed sm:grid-cols-3 sm:gap-4">
        <li><strong className="text-dark-text">Verify the settings</strong><p className="text-dark-text2">Select a store and check its credentials, token and webhook secret.</p></li>
        <li><strong className="text-dark-text">Register webhooks</strong><p className="text-dark-text2">Use one public dashboard URL to register all stores at once.</p></li>
        <li><strong className="text-dark-text">Enable ingest</strong><p className="text-dark-text2">Turn on the stores that registered successfully. Use <strong>Check now</strong> to run a store’s order check immediately.</p></li>
      </ol>
    </>}
    <details className={canChange ? "mt-3 border-t border-dark-border pt-2" : undefined}>
      <summary className="cursor-pointer rounded text-xs font-semibold text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">What gets synced?</summary>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-dark-text2">
        <li>Shippable, unfulfilled items with a SKU from paid, partially paid or partially refunded orders become pick lines. Shopify updates can change quantities, archive cancelled items or mark shipped lines finished.</li>
        <li>Enabled stores check recently updated orders every 15 minutes. Older orders can appear if they receive a recent update. To bring in a historical batch, use <strong>Add / Import</strong>.</li>
        <li>Pausing ingest stops new updates from syncing and keeps the pick lines already on the board.</li>
      </ul>
    </details>
  </div>;
}

export default function IngestDialog({ canChange, onClose }: Props) {
  const [stores, setStores] = useState<IngestStore[] | null>(null);
  const [selected, setSelected] = useState<IngestStoreCode | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [busy, setBusy] = useState<StoreAction | "register" | "enable-registered" | null>(null);
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [result, setResult] = useState<(Result & { store: IngestStoreCode }) | null>(null);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [registrations, setRegistrations] = useState<RegistrationResult[]>([]);
  const [confirmRegistered, setConfirmRegistered] = useState(false);
  const [enableResult, setEnableResult] = useState<Result | null>(null);
  const [baseUrl, setBaseUrl] = useState(LIVE_DASHBOARD_URL);
  const [urlError, setUrlError] = useState<string | null>(null);
  const statusRequest = useRef({ id: 0, pending: false });

  const load = useCallback(async (quiet = false) => {
    const request = statusRequest.current;
    if (quiet && request.pending) return;
    const id = ++request.id;
    request.pending = true;
    if (!quiet) setRefreshing(true);
    try {
      const response = await pickDeskApi.ingest();
      if (id === request.id) { setStores(response.stores); setStatusError(null); }
    } catch (error) {
      if (!quiet && id === request.id) setStatusError((error as Error).message);
    } finally {
      if (id === request.id) {
        request.pending = false;
        if (!quiet) setRefreshing(false);
      }
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 2000);
    return () => { window.clearInterval(timer); statusRequest.current.id++; statusRequest.current.pending = false; };
  }, [load]);

  const store = stores?.find(row => row.store === selected) ?? stores?.find(row => row.enabled) ?? stores?.[0];
  const enabledCount = stores?.filter(row => row.enabled).length ?? 0;
  const locked = refreshing || !!busy;
  const feedback = result && result.store === store?.store ? result : null;
  const checkProgress = store?.check_in_progress;
  const enableTargets = (stores ?? []).filter(row => !row.enabled && registrations.some(item => item.store === row.store && item.tone === "success"));
  const enableScope = enableTargets.length === 1 ? enableTargets[0].name
    : `${enableTargets.length === stores?.length ? "all " : ""}${count(enableTargets.length, "store")}`;

  async function run(storeCode: IngestStoreCode, action: StoreAction, job: () => Promise<Result>) {
    if (!canChange || locked) return;
    setSelected(storeCode);
    setBusy(action);
    setResult(null);
    try {
      const next = await job();
      setResult({ store: storeCode, ...next });
      if (next.tone === "success") setPending(null);
    } catch (error) {
      setResult({ store: storeCode, tone: "error", text: (error as Error).message });
    } finally {
      await load();
      setBusy(null);
    }
  }

  function switchIngest(row: IngestStore, enable: boolean) {
    return run(row.store, enable ? "enable" : "pause", async () => {
      await pickDeskApi.setIngest(row.store, enable);
      return { tone: "success", text: enable ? "Ingest is on. Eligible Shopify updates can now sync to Pick Desk." : "Ingest is paused. Existing pick lines are still on the board." };
    });
  }

  function check(row: IngestStore) {
    return run(row.store, "check", async () => {
      const response = await pickDeskApi.checkIngestNow(row.store);
      if (response.skipped) return { tone: "warning", text: response.skipped === "ingest is off"
        ? "The order check was skipped because ingest is off."
        : "An order check is already running for this store." };
      const { orders_seen, lines_changed } = response;
      const summary = orders_seen === undefined || lines_changed === undefined
        ? null
        : `Checked ${count(orders_seen, "recent order")}. ${lineChanges({ ...response, lines_changed })}.`;
      return response.error
        ? { tone: "error", text: "The order check ended with an error.", details: summary ? [summary, response.error] : [response.error] }
        : { tone: "success", text: summary ?? "The order check completed." };
    });
  }

  async function register(targets: IngestStore[]) {
    if (!canChange || locked || targets.length === 0) return;
    const address = baseUrl.trim();
    if (!/^https:\/\//i.test(address)) {
      setUrlError("Enter the dashboard’s public HTTPS address.");
      return;
    }
    setUrlError(null);
    setBusy("register");
    setRegistrations([]);
    setConfirmRegistered(false);
    setEnableResult(null);
    try {
      const outcomes = await Promise.all(targets.map(async (row): Promise<RegistrationResult> => {
        const identity = { store: row.store, name: row.name };
        try {
          const response = await pickDeskApi.registerWebhooks(row.store, address);
          const summary = `${count(response.created.length, "webhook")} created, ${response.existing.length} already registered.`;
          return response.errors.length
            ? { ...identity, tone: "error", text: summary, details: response.errors.map(error => `${error.topic} — ${error.message}`) }
            : { ...identity, tone: "success", text: summary, details: [response.callback] };
        } catch (error) {
          return { ...identity, tone: "error", text: (error as Error).message };
        }
      }));
      setRegistrations(outcomes);
    } finally {
      setBusy(null);
    }
  }

  async function enableRegistered() {
    if (!canChange || locked || !confirmRegistered || !enableTargets.length) return;
    setBusy("enable-registered");
    setEnableResult(null);
    try {
      const response = await pickDeskApi.enableIngestStores(enableTargets.map(row => row.store));
      const enabled = new Set(response.stores.filter(row => row.enabled).map(row => row.store));
      setStores(current => current?.map(row => enabled.has(row.store) ? { ...row, enabled: true } : row) ?? null);
      setConfirmRegistered(false);
      setEnableResult({ tone: "success", text: `Ingest enabled for ${enableTargets.map(row => row.name).join(", ")}.` });
      await load();
    } catch (error) {
      setEnableResult({ tone: "error", text: (error as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return <Modal workspace formDialog busy={!!busy} width={1760} height="100%" onClose={onClose}
    title="Shopify ingest" subtitle="Sync Shopify orders into Pick Desk and monitor each store">
    <div className="space-y-4 px-4 py-4 sm:px-5">
      <IngestGuide canChange={canChange} />
      <section aria-labelledby="pd-ingest-stores">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="pd-ingest-stores" className="text-sm font-semibold">Stores</h3>
            {stores && <span className={`${PILL} border-dark-border text-dark-text2`}>{enabledCount} of {stores.length} enabled</span>}
            {!canChange && <span className="text-[11px] text-dark-text2">View only · Owners manage ingest</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            {canChange && <button type="button" disabled={locked || !stores?.length} aria-expanded={registrationOpen} aria-controls="pd-ingest-register"
              onClick={() => { setRegistrationOpen(open => !open); setUrlError(null); setConfirmRegistered(false); }} className={BUTTON}>
              <Link2 size={14} aria-hidden /> Register webhooks
            </button>}
            <button type="button" disabled={locked} onClick={() => void load()} className={BUTTON}>
              <RefreshCw size={14} aria-hidden className={refreshing ? "motion-safe:animate-spin" : undefined} /> {refreshing ? "Refreshing…" : "Refresh status"}
            </button>
          </div>
        </div>

        {statusError && <p role="alert" className={`mb-2 ${notice} ${danger}`}>Couldn’t refresh store status. {statusError}</p>}
        {refreshing && !stores && <p role="status" className="text-xs text-dark-text2">Loading store status…</p>}
        {stores?.length === 0 && <p className="text-xs text-dark-text2">No Shopify stores are available.</p>}
        {stores && stores.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stores.map(row => {
            const active = row.store === store?.store;
            return <button key={row.store} type="button" aria-pressed={active} disabled={!!busy}
              onClick={() => { setSelected(row.store); setPending(null); }}
              className={`min-w-0 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed ${active ? "border-dark-accent bg-dark-accent/5" : "cursor-pointer border-dark-border bg-dark-bg hover:border-dark-border2 hover:bg-dark-bg3"}`}>
              <span className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold">{row.name}</span>
                <span className={`${PILL} ${row.enabled ? success : "border-dark-border2 text-dark-text2"}`}>{row.enabled ? "On" : "Off"}</span>
              </span>
              <span className="mt-1 block break-words text-[11px] text-dark-text2">{row.domain}</span>
              {row.check_in_progress && <span className="mt-1 block text-[11px] font-medium text-dark-accent">Order check running</span>}
              {(row.queue_failed > 0 || row.last_backstop?.error) && <span className="mt-1 block text-[11px] font-medium text-amber-800 dark:text-amber-200">Needs attention</span>}
            </button>;
          })}
        </div>}
        {canChange && registrationOpen && stores && stores.length > 0 && <form id="pd-ingest-register" aria-label="Webhook registration"
          onSubmit={event => { event.preventDefault(); void register(stores); }} className="mt-3 space-y-2 rounded-md border border-dark-border bg-dark-bg3/35 p-3">
          <label htmlFor="pd-ingest-url" className="block text-xs font-semibold">Public dashboard URL</label>
          <input id="pd-ingest-url" type="url" inputMode="url" autoComplete="url" value={baseUrl}
            onChange={event => { setBaseUrl(event.target.value); setUrlError(null); setRegistrations([]); setConfirmRegistered(false); setEnableResult(null); }} required disabled={locked}
            aria-invalid={!!urlError} aria-describedby="pd-ingest-url-help" className={`${FIELD} w-full font-mono`} placeholder={LIVE_DASHBOARD_URL} />
          <p id="pd-ingest-url-help" className="text-[11px] leading-relaxed text-dark-text2">Shopify sends order and fulfillment updates for each store to this dashboard. Existing subscriptions for this address are reused. After registration, you can enable the registered stores together.</p>
          {urlError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{urlError}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={locked} className={BUTTON_PRIMARY}>
              {busy === "register" ? "Registering…" : `Register all ${stores.length} stores`}<ArrowRight size={14} aria-hidden />
            </button>
            {store && stores.length > 1 && <button type="button" disabled={locked} onClick={() => void register([store])} className={BUTTON}>Register {store.name} only</button>}
          </div>
          <div aria-live="polite">
            {registrations.length > 0 && <ul aria-label="Webhook registration results" className="grid gap-2 pt-1 sm:grid-cols-2">
              {registrations.map(item => <li key={item.store} className={`${notice} min-w-0 ${item.tone === "error" ? danger : success}`}>
                <p className="font-semibold">{item.name} · {item.tone === "error" ? "Needs attention" : "Registered"}</p>
                <p className="[overflow-wrap:anywhere]">{item.text}</p>
                {item.details?.map(detail => <p key={detail} className="mt-0.5 text-[11px] [overflow-wrap:anywhere]">{detail}</p>)}
              </li>)}
            </ul>}
          </div>
          {enableTargets.length > 0 && <div className="mt-2 border-t border-dark-border pt-3">
            {confirmRegistered ? <div className="space-y-2">
              <p className="text-xs font-semibold">Enable ingest for {enableTargets.map(row => row.name).join(", ")}?</p>
              <p className="text-xs text-dark-text2">Pick Desk will sync eligible Shopify orders for these stores.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={locked} onClick={() => void enableRegistered()} className={BUTTON_PRIMARY}>
                  {busy === "enable-registered" ? "Enabling…" : "Confirm enable"}
                </button>
                <button type="button" disabled={locked} onClick={() => setConfirmRegistered(false)} className={BUTTON}>Cancel</button>
              </div>
            </div> : <button type="button" disabled={locked} onClick={() => { setPending(null); setConfirmRegistered(true); }} className={BUTTON_PRIMARY}>
              Enable ingest for {enableScope}
            </button>}
          </div>}
          {enableResult && <p role={enableResult.tone === "error" ? "alert" : "status"} className={`${notice} ${enableResult.tone === "error" ? danger : success}`}>{enableResult.text}</p>}
        </form>}
      </section>

      {store && <section aria-labelledby="pd-ingest-store" className="overflow-hidden rounded-lg border border-dark-border bg-dark-bg">
        <div className="space-y-3 px-4 py-3">
          <div>
            <h3 id="pd-ingest-store" className="break-words text-sm font-bold">{store.domain}</h3>
            {store.enabled && store.since && <p className="mt-0.5 text-[11px] text-dark-text3">Enabled {when(store.since)}</p>}
          </div>

          <div aria-label="Store configuration" className="flex flex-wrap gap-1.5">
            {readiness.map(([key, name]) => <span key={key} className={`${PILL} ${store.ready[key] ? "border-dark-border2 text-dark-text2" : warning}`}>
              {store.ready[key] ? <Check size={12} aria-hidden className="text-emerald-600 dark:text-emerald-300" /> : <AlertTriangle size={12} aria-hidden />}
              {name} {store.ready[key] ? "found" : "missing"}
            </span>)}
          </div>

          <dl className="grid grid-cols-2 gap-3 rounded-md border border-dark-border bg-dark-bg2 px-3 py-2.5 sm:grid-cols-3 lg:grid-cols-5">
            <div className="min-w-0"><dt className={label}>Last webhook received</dt><dd className="mt-0.5 text-xs font-medium">{store.last_webhook_at ? when(store.last_webhook_at) : "None received"}</dd></div>
            <div className="min-w-0"><dt className={label}>Last order check</dt><dd className="mt-0.5 text-xs font-medium">
              {store.last_backstop ? `${store.last_backstop.error ? "Failed" : "Completed"} ${when(store.last_backstop.finished_at || store.last_backstop.started_at)}` : "Not run yet"}
              {store.last_backstop && <span className="mt-0.5 block text-[11px] font-normal text-dark-text2">
                {count(store.last_backstop.orders_seen, "order")} reviewed · {lineChanges(store.last_backstop)}
              </span>}
            </dd></div>
            <div><dt className={label}>Lines changed by checks</dt><dd className="mt-0.5 text-xs font-medium">{store.backstop_changed_24h.toLocaleString()} <span className="font-normal text-dark-text2">in 24 hours</span></dd></div>
            <div><dt className={label}>Webhook queue</dt><dd className="mt-0.5 text-xs font-medium">{store.queue_pending} waiting <span className={store.queue_failed ? "text-red-700 dark:text-red-300" : "text-dark-text2"}>· {store.queue_failed} failed</span></dd></div>
            <div><dt className={label}>Shopify-linked lines</dt><dd className="mt-0.5 text-xs font-medium">{store.shopify_linked_lines?.toLocaleString() ?? "—"} on the board</dd></div>
          </dl>

          {checkProgress && <div role="status" aria-live="polite" className="space-y-1.5 rounded-md border border-dark-accent/30 bg-dark-accent/5 px-3 py-2.5 text-xs">
            <p className="font-semibold text-dark-text">Order check running</p>
            {checkProgress.orders_total == null ? <p className="text-dark-text2">Fetching orders from Shopify · {count(checkProgress.orders_fetched, "order")} received</p>
              : <>
                <p className="text-dark-text2">Reviewed {checkProgress.orders_seen.toLocaleString()} of {count(checkProgress.orders_total, "order")} · {lineChanges(checkProgress)}</p>
                {checkProgress.orders_total > 0 && <progress aria-label="Shopify orders reviewed" value={checkProgress.orders_seen} max={checkProgress.orders_total} className="block h-1.5 w-full accent-dark-accent" />}
              </>}
          </div>}

          {store.last_backstop?.error && <p className={`${notice} ${danger}`}>Last order check failed. {store.last_backstop.error}</p>}
          {store.alert && <p className={`${notice} ${warning}`}>The order check updated Pick Desk in the last 24 hours. If this happens regularly, verify webhook registration for this store.</p>}
        </div>

        {canChange && <div className="space-y-3 border-t border-dark-border bg-dark-bg2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={locked || !store.enabled || !!checkProgress} aria-describedby="pd-ingest-check-help" onClick={() => void check(store)} className={BUTTON}>
              <RefreshCw size={14} aria-hidden className={busy === "check" || checkProgress ? "motion-safe:animate-spin" : undefined} /> {busy === "check" || checkProgress ? "Checking…" : "Check now"}
            </button>
            <button type="button" disabled={locked} aria-expanded={!!pending} onClick={() => { setConfirmRegistered(false); setPending(store.enabled ? "pause" : "enable"); }}
              className={`${store.enabled ? BUTTON : BUTTON_PRIMARY} sm:ml-auto`}>{store.enabled ? "Pause ingest" : "Enable ingest"}</button>
          </div>
          <p id="pd-ingest-check-help" className="text-[11px] text-dark-text2">
            {store.enabled ? "Check now reviews recently updated Shopify orders and applies any needed changes to Pick Desk." : "Enable ingest to run an order check."}
          </p>

          {pending && <div className="space-y-2 rounded-md border border-dark-border bg-dark-bg3/35 p-3">
            <p className="text-xs font-semibold">{pending === "enable" ? "Enable" : "Pause"} ingest for {store.name}?</p>
            <p className="text-xs leading-relaxed text-dark-text2">{pending === "enable"
              ? "Pick Desk will process eligible Shopify updates and check recently updated orders every 15 minutes."
              : "Pick Desk will stop syncing new updates for this store. Existing pick lines will stay on the board."}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={locked} onClick={() => void switchIngest(store, pending === "enable")} className={BUTTON_PRIMARY}>
                {busy === "enable" ? "Enabling…" : busy === "pause" ? "Pausing…" : pending === "enable" ? "Confirm enable" : "Confirm pause"}
              </button>
              <button type="button" disabled={locked} onClick={() => setPending(null)} className={BUTTON}>Cancel</button>
            </div>
          </div>}

          {feedback && <div role={feedback.tone === "error" ? "alert" : "status"}
            className={`${notice} break-words ${feedback.tone === "success" ? success : feedback.tone === "warning" ? warning : danger}`}>
            <p>{feedback.text}</p>
            {feedback.details?.map(detail => <p key={detail} className="mt-0.5 text-[11px] [overflow-wrap:anywhere]">{detail}</p>)}
          </div>}
        </div>}
      </section>}
    </div>
  </Modal>;
}
