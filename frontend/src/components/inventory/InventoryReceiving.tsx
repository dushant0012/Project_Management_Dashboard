import { InventoryRowDetails } from "./InventoryRowDetails";
import { InventorySelect } from "./InventorySelect";
import { InventoryWorkspaceSkeleton } from "../loading/SopWorkspaceSkeletons";
import { InventoryTable, InventoryTableContext } from "./InventoryTable";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { inventoryApi, type InventoryReceivingData, type InventoryReceivingRow } from "../../lib/inventoryWorkspaceApi";
import { buttonClass, dateLabel, Empty, inputClass, Pager, quantity, StateBadge, tableClass } from "./presentation";
import { AlertTriangle, ArrowUpRight, ClipboardCheck, Info, Link2, Package, RefreshCw, RotateCcw, Truck } from "lucide-react";

const counts = ["expected", "received", "inspected", "ready", "damaged"] as const;

export function ReceivingReference({ value }: { value: string }) {
  const [reference, ...ids] = value.split(/\s+\/\s+/);
  return ids.length ? <details className="inventory-receiving-reference">
    <summary data-inventory-tooltip={value}>{reference}</summary>
    <div>{ids.map((id, index) => <code key={index}>{id}</code>)}</div>
  </details> : <span className="inventory-receiving-reference-label" data-inventory-tooltip={value}>{value || "No reference"}</span>;
}

export function ReceivingQuantity({ count, field, children }: { count: number | null; field: string; children: ReactNode }) {
  return <span className="inventory-receiving-quantity" data-field={field} data-positive={count != null && count > 0 || undefined}
    data-unconfirmed={count == null || undefined} data-inventory-tooltip={count == null ? `Unconfirmed: no ${field} quantity has been recorded.` : undefined}>
    {count == null ? <><span className="sr-only">Unconfirmed</span><span aria-hidden="true">—</span></> : children}
  </span>;
}

function MappingEditor({ row, pageId, onClose, onSaved, onBusyChange }: { row: InventoryReceivingRow; pageId: string; onClose: () => void; onSaved: () => void; onBusyChange?: (busy: boolean) => void }) {
  const [query, setQuery] = useState(row.sku || "");
  const [items, setItems] = useState<Awaited<ReturnType<typeof inventoryApi.identitySearch>>["items"]>([]);
  const [item, setItem] = useState(""); const [evidence, setEvidence] = useState("");
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController(); setItems([]); setItem("");
    if (query.trim().length < 2 || !row.store) return;
    const timer = window.setTimeout(() => inventoryApi.identitySearch(pageId, row.store, query.trim(), abort.signal).then(v => {
      if (!abort.signal.aborted) { setItems(v.items); setError(""); }
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); }), 250);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [query, row.store, pageId]);
  return <form className="mb-4 space-y-3 rounded-xl border border-indigo-300 bg-dark-bg2 p-4" onSubmit={async e => {
    e.preventDefault(); if (busy) return; setBusy(true); onBusyChange?.(true); setError("");
    try {
      await inventoryApi.receivingMapping(pageId, {source_key: row.source_key!, source_revision: row.source_revision!, item_id: item, evidence});
      onSaved(); onClose();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not link this item"); }
    finally { setBusy(false); onBusyChange?.(false); }
  }}>
    <h3 className="text-sm font-semibold">Review mapping: {row.sku}</h3>
    <p className="text-xs text-dark-text3">Match the return or transfer to its exact {row.store} product variant. Check style, size and color against the original order before saving.</p>
    <label className="block text-xs">Search style, SKU or variant ID<input aria-label="Mapping item search" className={`${inputClass} mt-1 w-full`} value={query} onChange={e => setQuery(e.target.value)} /></label>
    <label className="block text-xs">Inventory variant<InventorySelect required aria-label="Mapping inventory variant" className={`${inputClass} mt-1 w-full`} value={item} onChange={e => setItem(e.target.value)}><option value="">Select a verified match</option>{items.map(i => <option key={i.id} value={i.id}>{i.sku || i.style} · {i.color || "Color unconfirmed"} / {i.size || "Size unconfirmed"} · {i.variant_id}</option>)}</InventorySelect></label>
    <label className="block text-xs">Matching evidence<textarea required minLength={5} aria-label="Mapping evidence" className={`${inputClass} mt-1 w-full`} value={evidence} onChange={e => setEvidence(e.target.value)} placeholder="Original order line / label checked, matching size and color" /></label>
    {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    <div className="flex gap-2"><button className="btn-primary text-xs" disabled={busy || !item}>Save mapping</button><button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Cancel</button></div>
  </form>;
}

function InspectionEditor({ row, pageId, onClose, onSaved, onBusyChange }: { row: InventoryReceivingRow; pageId: string; onClose: () => void; onSaved: () => void; onBusyChange?: (busy: boolean) => void }) {
  const [values, setValues] = useState(Object.fromEntries(counts.map(k => [k, row[k] == null ? "" : String(row[k])])));
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  return <form className="mb-4 space-y-3 rounded-xl border border-indigo-300 bg-dark-bg2 p-4" onSubmit={async e => {
    e.preventDefault(); if (busy) return; setBusy(true); onBusyChange?.(true); setError("");
    try {
      await inventoryApi.receive(pageId, { id: row.id || undefined, item_id: row.item_id, kind: row.kind, reference: row.reference,
        version: row.version, source_key: row.source_key, source_revision: row.source_revision,
        expected: Number(values.expected), received: Number(values.received), inspected: Number(values.inspected), ready: Number(values.ready), damaged: Number(values.damaged) });
      onSaved(); onClose();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save inspection"); }
    finally { setBusy(false); onBusyChange?.(false); }
  }}>
    <h3 className="text-sm font-semibold">Record inspection: {row.sku || row.item?.style}</h3>
    <p className="break-all text-xs text-dark-text3">{row.reference}</p>
    <p className="text-xs text-dark-text3">Enter physically counted quantities, including 0 where confirmed. Carrier delivery does not confirm warehouse receipt or condition. Saving records the inspection here; it does not update Shopify stock.</p>
    {row.warning && <p className="text-xs text-amber-600">{row.warning}</p>}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">{counts.map(k => <label key={k} className="text-xs capitalize">{k}<input type="number" min={0} step={1} required disabled={busy || (k === "expected" && !!row.source_key && row.expected != null)} aria-label={`Inspection ${k}`} value={values[k]} onChange={e => setValues(v => ({ ...v, [k]: e.target.value }))} className={`${inputClass} mt-1 w-full`} /></label>)}</div>
    {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    <div className="flex gap-2"><button className="btn-primary text-xs" disabled={busy}>Save inspection</button><button type="button" disabled={busy} className={buttonClass} onClick={onClose}>Cancel</button></div>
  </form>;
}

export function InventoryReceiving({ pageId, q = "", revision = 0, itemId = "", store = "", start = "", end = "", onSaved, onItem, onReturn }: {
  pageId: string; q?: string; revision?: number; itemId?: string; store?: string; start?: string; end?: string; onSaved: () => void; onItem?: (id: string) => void; onReturn?: (id: string, canEdit: boolean) => void;
}) {
  const [data, setData] = useState<InventoryReceivingData>(); const [error, setError] = useState("");
  const [page, setPage] = useState(1); const [status, setStatus] = useState("pending"); const [kind, setKind] = useState("");
  const [mapping, setMapping] = useState("all");
  const [refresh, setRefresh] = useState(0); const [syncing, setSyncing] = useState(false); const [loading, setLoading] = useState(false);
  const context = useContext(InventoryTableContext);
  const [record, setRecord] = useState<{ row: InventoryReceivingRow; tab: "info" | "inspection" | "mapping" }>();
  const [editorBusy, setEditorBusy] = useState(false);
  const openRecord = (row: InventoryReceivingRow, tab: "info" | "inspection" | "mapping" = "info") => {
    if (!editorBusy && context?.config.openDetails !== false) setRecord({ row, tab });
  };
  const saved = useRef(onSaved); saved.current = onSaved;
  useEffect(() => { setPage(1); }, [q, status, kind, itemId, store, mapping, start, end]);
  useEffect(() => {
    const abort = new AbortController(); setLoading(true);
    inventoryApi.receiving(pageId, abort.signal, { q, status, kind, mapping, store, item_id: itemId, ...(start ? {start} : {}), ...(end ? {end} : {}), page: String(page) }).then(value => {
      if (!abort.signal.aborted) { setData(value); setError(""); }
    }).catch(err => { if (!abort.signal.aborted) setError(err.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [pageId, q, status, kind, page, refresh, revision, itemId, store, mapping, start, end]);
  useEffect(() => {
    let alive = true;
    const check = () => {
      setSyncing(true);
      inventoryApi.syncReceiving(pageId).then(result => { if (alive && result.status === "checked") saved.current(); }).catch(err => { if (alive) setError(err.message); }).finally(() => { if (alive) setSyncing(false); });
    };
    check();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") check(); }, 300000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [pageId]);
  return <section aria-label="Receiving and returns" className="inventory-receiving">
    <div className="inventory-native-filters inventory-receiving-filters">
      <InventorySelect aria-label="Receiving status" className={inputClass} value={status} onChange={e => setStatus(e.target.value)}><option value="pending">Pending receiving / inspection</option><option value="completed">Completed inspections</option><option value="all">All records</option></InventorySelect>
      <InventorySelect aria-label="Receiving type" className={inputClass} value={kind} onChange={e => setKind(e.target.value)}><option value="">All types</option><option value="return">Returns</option><option value="incoming">Incoming stock</option></InventorySelect>
      <InventorySelect aria-label="Receiving mapping" className={inputClass} value={mapping} onChange={e => setMapping(e.target.value)}><option value="all">All mappings</option><option value="matched">Matched inventory items</option><option value="unmatched">Needs mapping / review</option></InventorySelect>
      <button className={buttonClass} disabled={syncing} onClick={async () => { setSyncing(true); setError(""); try { await inventoryApi.syncReceiving(pageId); setRefresh(v => v+1); onSaved(); } catch (err) { setError(err instanceof Error ? err.message : "Source refresh failed"); } finally { setSyncing(false); } }}><RefreshCw size={13} aria-hidden="true" className={syncing ? "motion-safe:animate-spin" : ""} />{syncing ? "Refreshing..." : "Refresh sources"}</button>
      <span className="inventory-receiving-legend">— Unconfirmed quantity</span>
    </div>
    <div className="inventory-receiving-sourcebar">
      <span className="inventory-receiving-source-label">Sources</span>
      {data?.transfer_health.map(health => <span key={health.store} tabIndex={0} className="inventory-receiving-source" data-health={health.error ? "warning" : health.last_success ? "healthy" : "unknown"}
        data-inventory-tooltip={health.error || (health.last_success ? `Last transfer check: ${dateLabel(health.last_success)}` : "No transfer check recorded")}>
        <Truck size={12} aria-hidden="true" /><span>{health.store} transfers</span><span className="inventory-receiving-health-dot" aria-hidden="true" /><small>{health.error ? "Needs review" : health.last_success ? "Checked" : "Not checked"}</small>
      </span>)}
      {data?.return_health?.map(health => <span key={health.source} tabIndex={0} className="inventory-receiving-source" data-health={health.status === "healthy" ? "healthy" : "warning"}
        data-inventory-tooltip={`Last successful sync: ${dateLabel(health.last_successful_fetch)}`}>
        <RotateCcw size={12} aria-hidden="true" /><span className="inventory-receiving-source-name">{health.source.replace(/_/g, " ")} returns</span><span className="inventory-receiving-health-dot" aria-hidden="true" /><small>{health.status.replace(/_/g, " ")}</small>
      </span>)}
      <details className="inventory-receiving-info"><summary><Info size={12} aria-hidden="true" />How receiving works</summary>
        <div>Returns follow the existing Returns sync, including historical records without inspection evidence. Incoming stock uses Shopify transfers to configured warehouses; checks are limited to once every 5 minutes. Purchase orders are not connected. Inspection counts are saved separately.
          {data?.transfer_health.filter(health => health.error).map(health => <p key={health.store}>{health.store}: {health.error}{health.last_success ? ` Last successful check: ${dateLabel(health.last_success)}` : ""}</p>)}
        </div>
      </details>
    </div>
    {data && !data.transfer_health.length && !syncing && <p className="text-xs text-amber-600">No transfer check is available. Confirm warehouse locations in Inventory setup.</p>}
    {data?.warnings.map(w => <p key={w} className="text-xs text-amber-600">{w}</p>)}
    {error && <p role="alert" className="text-xs text-red-600">{error} Previously loaded records are retained.</p>}
    <div className="inventory-receiving-table-shell overflow-auto rounded-xl border border-dark-border" aria-busy={loading}>
      {!data && !error ? <InventoryWorkspaceSkeleton /> : <InventoryTable view="receiving" className={`${tableClass} inventory-receiving-table min-w-[1050px]`}><thead><tr>{["Image", "Style", "SKU", "Reference", "Type", "Source status", "Expected", "Received", "Inspected", "Ready", "Damaged", "Action"].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{data?.items.map(row => <tr key={row.row_key} data-record-id={row.row_key}>
        <td><button type="button" className="inventory-item-image" aria-label={`Open receiving record for ${row.item?.style || row.sku || row.description || "unmapped item"}`} onClick={() => openRecord(row)}>{row.item?.image_url ? <img src={row.item.image_url} alt="" loading="lazy" /> : <Package size={16} aria-hidden="true" />}</button></td>
        <td>{row.item?.style ? <button type="button" className="inventory-receiving-item" onClick={() => openRecord(row)}>{row.item.style}<ArrowUpRight size={12} aria-hidden="true" /></button> : <span className="inventory-receiving-view-only">—</span>}</td>
        <td><span className="font-mono text-xs">{row.sku || row.item?.sku || "—"}</span></td>
        <td><ReceivingReference value={row.reference} /><div className="inventory-receiving-reference-meta"><span>{row.source}</span>{row.return_case_id && onReturn && <button type="button" onClick={() => onReturn(row.return_case_id!, data.can_edit_returns)}>Open return<ArrowUpRight size={11} aria-hidden="true" /></button>}</div></td>
        <td className="capitalize">{row.kind}</td>
        <td><div className="inventory-receiving-status" data-unknown={!row.source_status || row.source_status === "unknown" || undefined}><StateBadge warning={/hold|delay|fail|cancel|error|review/i.test(row.source_status)}>{row.source_status?.replace(/_/g, " ") || "Unknown"}</StateBadge>
          {row.warning && <span className="inventory-receiving-warning"><AlertTriangle size={11} aria-hidden="true" />{row.warning}</span>}
        </div></td>
        {counts.map(field => <td key={field}><ReceivingQuantity count={row[field]} field={field}>{quantity(row[field])}</ReceivingQuantity></td>)}
        <td>{data.can_edit && row.can_receive ? <button type="button" className="inventory-inspection-button" onClick={() => openRecord(row, "inspection")}><ClipboardCheck size={13} aria-hidden="true" />Record inspection</button> : row.warning?.startsWith("Source variant is absent") ? <span className="inventory-receiving-view-only">Check Shopify variant</span> : data.can_edit && row.source_key && row.source_revision && row.store ? <button type="button" className="inventory-inspection-button" onClick={() => openRecord(row, "mapping")}><Link2 size={13} aria-hidden="true" />Review mapping</button> : <span className="inventory-receiving-view-only">{row.can_receive ? "View only" : "Needs source review"}</span>}</td>
      </tr>)}</tbody></InventoryTable>}
      {data && !data.items.length && <Empty>No {status === "completed" ? "completed" : "matching"} receiving or inspection records.</Empty>}
    </div>
    {data && <Pager page={data.page} total={data.total} size={data.page_size} onChange={setPage} />}
    {record && data && <InventoryRowDetails title={record.row.item?.style || record.row.sku || "Receiving record"} subtitle={record.row.kind === "return" ? "Return receiving" : "Incoming stock"} recordKey={record.row.row_key}
      initialTab={record.tab} busy={editorBusy} onClose={() => setRecord(undefined)} sections={[
        { title: "Item and source", fields: [
          { label: "SKU", value: record.row.sku, wide: true }, { label: "Store", value: record.row.store },
          { label: "Reference", value: record.row.reference, wide: true }, { label: "Source", value: record.row.source },
          { label: "Source status", value: record.row.source_status?.replace(/_/g, " ") },
          { label: "Item reference", value: record.row.item_id, wide: true },
        ] },
        { title: "Receiving and inspection", fields: [
          ...counts.map(field => ({ label: field[0].toUpperCase() + field.slice(1), value: record.row[field] == null ? "Unconfirmed" : record.row[field] })),
          { label: "Pending inspection", value: record.row.pending ? "Yes" : "No" },
          { label: "Last updated", value: dateLabel(record.row.updated_at) },
          { label: "Review notes", value: record.row.warning || "No source warning recorded", wide: true },
        ] },
      ]} tabs={[
        ...(data.can_edit && record.row.can_receive ? [{ id: "inspection", label: "Record inspection", content: <InspectionEditor key={`${record.row.row_key}:${record.row.version}:${record.row.source_revision}`} row={record.row} pageId={pageId}
          onBusyChange={setEditorBusy} onClose={() => setRecord(undefined)} onSaved={() => { setRefresh(value => value + 1); onSaved(); }} /> }] : []),
        ...(data.can_edit && !record.row.can_receive && !record.row.warning?.startsWith("Source variant is absent") && record.row.source_key && record.row.source_revision && record.row.store ? [{ id: "mapping", label: "Review mapping", content: <MappingEditor key={record.row.row_key} row={record.row} pageId={pageId}
          onBusyChange={setEditorBusy} onClose={() => setRecord(undefined)} onSaved={() => { setRefresh(value => value + 1); onSaved(); }} /> }] : []),
      ]} actions={<>
        {record.row.item && onItem && <button type="button" className="inventory-inspection-button" onClick={() => { onItem(record.row.item_id); setRecord(undefined); }}>Open inventory item<ArrowUpRight size={12} aria-hidden="true" /></button>}
        {record.row.return_case_id && onReturn && <button type="button" className="inventory-inspection-button" onClick={() => { onReturn(record.row.return_case_id!, data.can_edit_returns); setRecord(undefined); }}>Open return<ArrowUpRight size={12} aria-hidden="true" /></button>}
      </>} />}
  </section>;
}
