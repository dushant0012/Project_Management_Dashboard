import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { api, type ShipStationReconciliationPreview } from "../../lib/api";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";

export default function ReconciliationPreview({ isAdmin, refreshKey, onConfirmed }: { isAdmin: boolean; refreshKey: string; onConfirmed: () => void }) {
  const [preview, setPreview] = useState<ShipStationReconciliationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    void api.getShipStationReconciliationPreview().then(result => { if (active) setPreview(result); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Could not load reconciliation preview."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version, refreshKey]);
  const enable = async () => {
    if (!isAdmin || !preview?.confirmable || busy || loading) return;
    setBusy(true); setError("");
    try { await api.confirmShipStationReconciliation(); setConfirm(false); setVersion(value => value + 1); onConfirmed(); }
    catch (reason) { setConfirm(false); setError(reason instanceof Error ? reason.message : "Could not enable reconciliation."); }
    finally { setBusy(false); }
  };
  // Shown only when cases would actually close; "0 cases" is noise on the queue.
  if (loading || !preview || preview.auto_reconcile_enabled || preview.would_close === 0) return null;
  const button = "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-dark-border2 bg-dark-bg2 px-3 text-xs font-semibold text-dark-text transition-colors duration-150 hover:bg-dark-bg3 disabled:cursor-not-allowed disabled:opacity-50";
  return <section aria-label="Reconciliation preview" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-dark-text dark:border-amber-500/30 dark:bg-amber-500/10">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold">{`${preview.would_close} cases would close`}</h2><p className="mt-1 text-xs text-dark-text2">Admin confirmation needed before they close.</p></div>
      <div className="flex flex-wrap gap-2">{isAdmin && preview && !preview.auto_reconcile_enabled && <button type="button" disabled={loading || busy || !!error || !preview.confirmable} onClick={() => setConfirm(true)} className={button}><CheckCircle2 size={13} />Review and enable</button>}</div>
    </div>
    {preview && preview.cases.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-xs font-semibold">Review {preview.cases.length} closure candidates</summary><ul className="mt-2 max-h-48 space-y-1 overflow-auto text-xs">{preview.cases.map((item, index) => <li key={`${item.store}:${item.order_number}:${index}`} className="rounded-md border border-dark-border bg-dark-bg2 px-3 py-2"><strong className="font-mono">{item.store} #{item.order_number}</strong><span className="ml-2 text-dark-text2">{item.reason}</span></li>)}</ul></details>}
    {error && <p role="alert" className="mt-2 text-xs text-rose-700 dark:text-rose-300">{error}</p>}
    <ConfirmDialog open={confirm} title="Enable automatic reconciliation?" size="md" confirmLabel="Enable" cancelLabel="Keep disabled" busy={busy} busyLabel="Enabling…" canConfirm={isAdmin && !loading && !!preview?.confirmable}
      detail={`${preview?.would_close ?? 0} cases currently qualify for closure. Future confirmed delivery or cancellation checks can close active cases; their history stays available.`}
      onConfirm={() => { void enable(); }} onCancel={() => { if (!busy) setConfirm(false); }} />
  </section>;
}
