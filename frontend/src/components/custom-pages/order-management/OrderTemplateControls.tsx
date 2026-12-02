import { useCallback, useEffect, useState } from "react";
import { OrderDetailPanel } from "./OrderDetailPanel";
import { OrderSourceActionDialog } from "./OrderSourceActionDialog";
import { ORDER_REFRESH_INTERVAL_MS, orderManagementApi, type OrderDashboard } from "./orderManagementApi";

type Props = { pageId: string; queueName?: string; recordKey?: string; onCloseRecord: () => void; onSaved: () => void };

/** Alternate templates keep the same guarded order editing controls. */
export function OrderTemplateControls({ pageId, queueName, recordKey, onCloseRecord, onSaved }: Props) {
  const [dashboard, setDashboard] = useState<OrderDashboard | null>(null);
  const [error, setError] = useState("");
  const [action, setAction] = useState<"item" | "column" | "connection" | null>(null);
  const load = useCallback(async () => {
    try { setDashboard(await orderManagementApi.get(pageId)); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load order editing controls."); }
  }, [pageId]);
  useEffect(() => {
    let cancelled = false;
    let polling = false;
    const refresh = async () => {
      if (cancelled || polling || document.visibilityState !== "visible") return;
      polling = true;
      try {
        const value = await orderManagementApi.get(pageId, true);
        if (!cancelled) { setDashboard(value); setError(""); }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load order editing controls.");
      } finally { polling = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), ORDER_REFRESH_INTERVAL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [pageId, recordKey]);
  const queue = dashboard?.queues.find(value => value.name === queueName) || dashboard?.queues[0];
  const record = dashboard?.queues.flatMap(value => value.rows).find(value => value.key === recordKey);
  const saved = (value: OrderDashboard) => { setDashboard(value); onSaved(); };
  return <>
    <div className="flex flex-wrap items-center gap-2 py-3 text-xs">
      <span className="text-dark-text3">Counts are item lines, not whole orders.</span>
      {dashboard?.can_edit && queue && <>
        <button type="button" className="btn-secondary" onClick={() => setAction("connection")}>Data source</button>
        <button type="button" className="btn-secondary" onClick={() => setAction("column")}>Source column</button>
      </>}
      {error && <span role="alert">{error} <button type="button" onClick={() => void load()}>Retry</button></span>}
      {recordKey && !record && <span role="status">{dashboard ? "This item is no longer available. Refresh the list." : "Loading item..."} <button type="button" onClick={onCloseRecord}>Close</button></span>}
    </div>
    {record && dashboard && <OrderDetailPanel key={`${dashboard.page.sheet_url}:${record.key}`} record={record} latestRecord={record} dashboard={dashboard} pageId={pageId} onSaved={saved} onClose={onCloseRecord} />}
    {action && dashboard && queue && <OrderSourceActionDialog action={action} pageId={pageId} dashboard={dashboard} queue={queue} onSaved={saved} onClose={() => setAction(null)} />}
  </>;
}
