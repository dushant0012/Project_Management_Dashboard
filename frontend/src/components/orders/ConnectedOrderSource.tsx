import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { api } from "../../lib/api";
import { loadUserPreference, saveUserPreference } from "../../lib/columnPrefs";
import { loadShippingData } from "../../features/shippingCostControl/shippingCostControl";
import { orderSourceMatch, orderSourceStoreVerified } from "./orderSourceIdentity";
import { ORDER_SOURCE_TABS, type OrderSourceKind } from "./useOrderSourceTabs";
import type { OrderGroup, PreorderColumnKey, PreorderLine } from "../../pages/PreorderDashboardPage";

const ActionQueue = lazy(() => import("../shipstation-exceptions/ExceptionModal"));
const RiskyOrders = lazy(() => import("../../pages/RiskyOrdersPage").then(module => ({ default: module.RiskyOrderModal })));
const Preorders = lazy(() => import("../../pages/PreorderDashboardPage").then(module => ({ default: module.OrderModal })));
const ShippingCost = lazy(() => import("../../pages/ShippingCostControlPage").then(module => ({ default: module.ExceptionModal })));
type Match = { key: string; label: string; row: any; store?: string };

export default function ConnectedOrderSource({ kind, identity, canEdit, allowOrderSelection = false }: { kind: OrderSourceKind; identity: { order: string; store: string }; canEdit: boolean; allowOrderSelection?: boolean }) {
  const source = ORDER_SOURCE_TABS.find(item => item.id === kind)!;
  const browsing = allowOrderSelection && !identity.order;
  const selectionKey = `master-template.order-source.${kind}.selected`;
  const [payload, setPayload] = useState<any>(null);
  const [groups, setGroups] = useState<OrderGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(() => browsing ? loadUserPreference<string>(selectionKey, "") : "");
  const [search, setSearch] = useState("");
  const accepts = (order: unknown, store?: unknown) => browsing ? Boolean(String(order ?? "").trim()) : orderSourceMatch(identity, order, store);
  const live = useRef({ mounted: false, canEdit }); live.current.canEdit = canEdit;
  const version = useRef(0);
  const busy = useRef(false);
  const refresh = async (clearError = true) => {
    const request = ++version.current;
    setLoading(true); if (clearError) setError("");
    try {
      const result = kind === "action-queue" ? await api.getShipStationExceptions()
        : kind === "risky-orders" ? await api.riskyOrders.getData()
        : kind === "pre-orders" ? await api.preorderDashboard.getData() : await loadShippingData();
      let nextGroups: OrderGroup[] = [];
      if (kind === "pre-orders") {
        const { buildPreorderGroups } = await import("../../pages/PreorderDashboardPage");
        nextGroups = buildPreorderGroups((result.items ?? []) as PreorderLine[]);
      }
      if (live.current.mounted && request === version.current) { setPayload(result); setGroups(nextGroups); }
    } catch (failure: any) { if (live.current.mounted && request === version.current) setError(failure?.message || "Could not load this source."); }
    finally { if (live.current.mounted && request === version.current) setLoading(false); }
  };
  useEffect(() => { live.current.mounted = true; void refresh(); return () => { live.current.mounted = false; version.current++; }; }, [kind, identity.order, identity.store]);
  let matches: Match[] = [];
  if (payload) {
    if (kind === "action-queue") matches = (payload.orders ?? []).filter((row: any) => accepts(row.order_number, row.store)).map((row: any) => ({ key: String(row.id), row, store: row.store, label: `#${row.order_number} · ${row.store} · ${row.issue_type || "Exception"}` }));
    if (kind === "risky-orders") {
      const storeIndex = (payload.headers ?? []).findIndex((header: string) => /^(store|channel|shop)$/i.test(header.trim()));
      matches = (payload.rows ?? []).filter((row: any) => accepts(row.order_number, row.values?.[storeIndex])).map((row: any) => ({ key: String(row.sheet_row), row, store: row.values?.[storeIndex], label: `#${row.order_number} · ${row.customer || "Customer not listed"} · Row ${row.sheet_row}` }));
    }
    if (kind === "pre-orders") matches = groups.filter(group => accepts(group.orderNumber)).map(group => ({ key: group.key, row: group, label: `#${group.orderNumber} · ${group.customer || "Customer not listed"} · ${group.lines.length} line items` }));
    if (kind === "shipping-cost") matches = (payload.periods ?? []).flatMap((period: any) => (period.records ?? []).filter((row: any) => accepts(row.order_number, row.channel)).map((row: any) => ({ key: `${period.key}:${row.id}`, row, store: row.channel, label: `#${row.order_number} · ${row.channel} · ${row.tracking_number} · ${period.invoice_number || period.tab}` })));
  }
  const current = matches.find(match => match.key === selected) ?? (browsing || matches.length === 1 ? matches[0] : undefined);
  useEffect(() => {
    if (!browsing || !current) return;
    setSelected(current.key);
    saveUserPreference(selectionKey, current.key);
  }, [browsing, current?.key, selectionKey]);
  const options = matches.filter(match => match.key === current?.key || match.label.toLowerCase().includes(search.trim().toLowerCase()));
  const mayEdit = canEdit && Boolean(current && orderSourceStoreVerified(identity, current.store))
    && (kind !== "action-queue" || Boolean(current?.store?.trim() && current?.row.order_number?.trim()));
  const riskSave = async (header: string, value: string, canContinue = () => true) => {
    if (!current || !mayEdit || !live.current.canEdit || !live.current.mounted || !canContinue() || busy.current) return;
    const column = payload.headers.indexOf(header);
    if (column < 0) throw new Error("This column is no longer available in the source.");
    busy.current = true; setSaving(true); setError("");
    try { await api.riskyOrders.updateCell({ sheet_row: current.row.sheet_row, col_index: column, value }); if (live.current.mounted && canContinue()) await refresh(); }
    catch (failure: any) { if (live.current.mounted) setError(failure?.message || "Could not save review."); throw failure; }
    finally { busy.current = false; if (live.current.mounted) setSaving(false); }
  };
  const preorderWrite = async (sheetRow: number, field: PreorderColumnKey, value: string) => {
    if (!current || !mayEdit || !live.current.canEdit || !live.current.mounted || !(current.row as OrderGroup).lines.some(line => line.sheet_row === sheetRow)) return false;
    try {
      await api.preorderDashboard.updateCell({ sheet_url: payload.sheet_url, sheet_row: sheetRow, col_name: field, col_index: 0, value });
      return true;
    } catch (failure: any) { if (live.current.mounted) setError(failure?.message || "Could not update pre-order."); return false; }
  };
  const updatePreorder = async (rows: number[], field: PreorderColumnKey, value: string) => {
    if (busy.current) return false;
    busy.current = true; setSaving(true); setError("");
    let success = true;
    try {
      for (const row of rows) { if (!(await preorderWrite(row, field, value))) { success = false; break; } }
      if (live.current.mounted) await refresh(false);
      return success;
    } finally { busy.current = false; if (live.current.mounted) setSaving(false); }
  };
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-dark-text3">{source.label}{identity.order ? ` · Order #${identity.order}` : " · Order preview"}{identity.store ? ` · ${identity.store.toUpperCase()}` : ""}</p><div className="flex gap-2"><button type="button" className="btn-secondary" disabled={loading || saving} onClick={() => void refresh()}><RefreshCw size={13} />Refresh</button><a className="btn-secondary" href={source.path} target="_blank" rel="noreferrer"><ExternalLink size={13} />Open source</a></div></div>
    {error && <p role="alert" className="rounded-xl border border-red-300 bg-red-500/5 p-4 text-sm text-red-600">{error}</p>}
    {loading && !payload ? <p role="status" className="p-6 text-sm text-dark-text3">Loading {source.label}…</p> : payload && !matches.length ? <div className="rounded-xl border border-dashed border-dark-border p-8 text-center text-sm text-dark-text3">No matching record in {source.label} for this order{identity.store ? " and store" : ""}.</div> : null}
    {browsing && <div className="space-y-2"><p className="text-xs text-dark-text3">{current ? "An available order is selected for preview. You can switch orders below; this does not link an order to the product." : "Orders from this source will appear here when available."}</p><input aria-label={`Search ${source.label} orders`} placeholder="Search order, customer or tracking…" className="input-field w-full" value={search} onChange={event => setSearch(event.target.value)} /></div>}
    {(matches.length > 1 || browsing) && <label className="block text-xs font-semibold text-dark-text2">Source record<select aria-label={`${source.label} source record`} disabled={saving || loading} value={current?.key ?? ""} onChange={event => setSelected(event.target.value)} className="input-field mt-2 w-full"><option value="" disabled={browsing && Boolean(current)}>Choose an order</option>{options.map(match => <option key={match.key} value={match.key}>{match.label}</option>)}</select></label>}
    {current && <>
      {!orderSourceStoreVerified(identity, current.store) && <p className="rounded-lg border border-amber-200 bg-amber-500/5 p-3 text-xs text-dark-text2">This source does not identify the store. Order-number match shown for review; source editing is unavailable until the store can be verified.</p>}
      <Suspense fallback={<p className="p-6 text-sm text-dark-text3">Loading details…</p>}>
        {kind === "action-queue" && <ActionQueue key={current.key} embedded row={current.row} people={[...new Set(["Unassigned", ...(payload.assignees ?? [])])] as string[]} stages={payload.stages ?? ["New", "In Progress", "Waiting", "Resolved"]} canEdit={mayEdit} onClose={() => undefined} onSaved={patch => setPayload((previous: any) => ({ ...previous, orders: previous.orders.map((row: any) => String(row.id) === current.key ? { ...row, ...patch } : row) }))} />}
        {kind === "risky-orders" && <RiskyOrders key={current.key} embedded order={current.row} data={payload} canEdit={mayEdit} saving={saving} onClose={() => undefined} onSave={riskSave} canUseFeature={() => false} />}
        {kind === "pre-orders" && <Preorders key={current.key} embedded group={current.row} sheetUrl={payload.sheet_url} optionsByKey={new Map(Object.entries(payload.column_options ?? {}) as [PreorderColumnKey, string[]][])} canEdit={mayEdit && !saving} onClose={() => undefined} onUpdateLine={(row, field, value) => updatePreorder([row], field, value)} onUpdateOrder={(group, field, value) => updatePreorder(group.lines.map(line => line.sheet_row), field, value)} />}
        {kind === "shipping-cost" && <ShippingCost key={current.key} embedded row={current.row} onClose={() => undefined} />}
      </Suspense>
    </>}
  </div>;
}
