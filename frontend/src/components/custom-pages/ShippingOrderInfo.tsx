import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { RowModalInfoCardItem, RowModalInfoLayoutController } from "../data-workspace/ConfigurableRowModal";
import type { CustomPageShippingRecord } from "../../lib/api";
import { parseDateSafe } from "../../lib/dates";
import { AlertTriangle, Boxes, ExternalLink, LayoutGrid, Package, SlidersHorizontal, Truck } from "lucide-react";

import { ShippingCarrier } from "./ShippingCarrier";
import { summarizeShippingAttention } from "./shippingAttentionSummary";
import "./ShippingOrderInfo.css";

const ConfigurableInfoCards = lazy(() => import("../data-workspace/ConfigurableRowModal").then(module => ({ default: module.ConfigurableInfoCards })));

export const shippingDelivered = (status: string) => ["DE", "DELIVERED"].includes((status || "").toUpperCase());
export const shippingMoving = (status: string) => ["AC", "ACCEPTED", "IT", "IN_TRANSIT", "IN TRANSIT", "OUT_FOR_DELIVERY", "OUT FOR DELIVERY"].includes((status || "").toUpperCase());
export const shippingStatusSummary = (record: CustomPageShippingRecord) => (record.shipping_status_summary || record.shipment_status?.replaceAll("_", " ") || "Unconfirmed").replace(/^mixed(?: packages)?\s*:\s*/i, "");

export function ShippingShipmentStatuses({ record }: { record: CustomPageShippingRecord }) {
  return <div className="mt-1 space-y-1 text-[10px] text-dark-text3">{record.shipments?.map(shipment => <p key={shipment.shipment_id} className="break-words"><span className="font-semibold">{shipment.shipment_id}</span>: {shipment.display_status || shipment.status?.replaceAll("_", " ") || "Unconfirmed"}</p>)}</div>;
}
export const shippingDueLabel = (value?: string) => ({ due_today: "Due today", overdue: "Overdue", upcoming: "Upcoming", date_unavailable: "Ship-by date unavailable", timezone_unavailable: "Due-day timezone unavailable", timing_unconfigured: "" }[value || ""] ?? "Ship-by date unavailable");

const date = (value?: string, withTime = true) => {
  const parsed = parseDateSafe(value);
  return parsed ? parsed.toLocaleString("en-US", withTime && value?.length !== 10
    ? { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }
    : { year: "numeric", month: "short", day: "numeric" }) : "Unavailable";
};
const cardClass = "shipping-info-card h-full overflow-auto rounded-xl border border-dark-border bg-dark-bg2 p-5 text-xs leading-relaxed text-dark-text2";

export type Patch = Partial<Pick<CustomPageShippingRecord, "assignee_id" | "work_status" | "next_action" | "note">>;

function ShippingWork({ record, canEdit, onSave }: {record: CustomPageShippingRecord; canEdit: boolean; onSave: (record: CustomPageShippingRecord, patch: Patch) => Promise<void>}) {
  const [note, setNote] = useState(record.note || "");
  const [next, setNext] = useState(record.next_action || "");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const base = useRef(record);
  useEffect(() => {
    if (!dirty) { base.current = record; setNote(record.note || ""); setNext(record.next_action || ""); }
  }, [record, dirty]);
  return <form className="shipping-work-form mt-4 space-y-3 border-t border-dark-border pt-4" onSubmit={async event => {
    event.preventDefault(); setSaving(true); setError("");
    try { await onSave(base.current, { note, next_action: next }); setDirty(false); }
    catch (e: any) { setError(e.message || "Could not save team work"); }
    finally { setSaving(false); }
  }}>
    <strong className="shipping-work-heading">Team notes and next action</strong>
    <label className="block">Note<textarea disabled={!canEdit || saving} value={note} onChange={e => { setDirty(true); setNote(e.target.value); }} maxLength={20000} className="input-field mt-1 min-h-20 w-full p-2" /></label>
    <label className="block">Next action<input disabled={!canEdit || saving} value={next} onChange={e => { setDirty(true); setNext(e.target.value); }} maxLength={2000} className="input-field mt-1 h-9 w-full" placeholder="Next action needed" /></label>
    {dirty && base.current.work_version !== record.work_version && <p className="text-amber-700 dark:text-amber-300">A teammate changed this record. Review their update before saving.</p>}
    {error && <p role="alert" className="text-red-600 dark:text-red-300">{error}</p>}
    {canEdit && <button disabled={!dirty || saving} className="btn-primary" type="submit">{saving ? "Saving…" : "Save team work"}</button>}
  </form>;
}

export function createShippingInfoCards(
  record: CustomPageShippingRecord,
  canEdit: boolean,
  onSaveWork: (record: CustomPageShippingRecord, patch: Patch) => Promise<void>
): RowModalInfoCardItem[] {
  const summary = <section className={`${cardClass} shipping-summary-card`}>
    <div className="shipping-summary-head flex items-start justify-between gap-3 border-b border-dark-border pb-4"><div><h2 className="text-xs font-bold text-dark-text">Order {record.order_number}</h2><p className="mt-1 text-dark-text3">{record.store_name || record.store_id}</p></div><span className="rounded-lg bg-indigo-500/10 p-2 text-indigo-600 dark:text-indigo-300"><Package size={20} /></span></div>
    <dl className="shipping-summary-fields mt-4 grid gap-4">
      <div><dt className="text-[10px] text-dark-text3">Order date</dt><dd className="mt-1 font-semibold">{date(record.created_at, false)}</dd><dd className="text-[10px] text-dark-text3">{record.order_date_source}</dd></div>
      <div><dt className="text-[10px] text-dark-text3">{record.ship_by_date ? "Ship by" : "Ship date"}</dt><dd className="mt-1 font-semibold">{date(record.ship_by_date || record.ship_date, false)}</dd><dd className="text-[10px] text-dark-text3">{record.ship_by_date ? shippingDueLabel(record.due_state) : record.ship_date ? "ShipStation ship date" : "Shipping date unavailable"}</dd></div>
      <div><dt className="text-[10px] text-dark-text3">Shipping status</dt><dd className="mt-1 font-semibold">{shippingStatusSummary(record)}</dd></div>
      <div><dt className="text-[10px] text-dark-text3">Carrier / service</dt><dd className="shipping-summary-carrier mt-1"><ShippingCarrier carrier={record.carrier} service={record.service} selectionOnly={record.carrier_selection_only} /></dd></div>
      <div><dt className="text-[10px] text-dark-text3">Payment</dt><dd className="mt-1 font-semibold">{record.payment_status || "Unavailable"}</dd></div>
      {record.shopify_fulfillment_status && record.shopify_fulfillment_status !== "Unavailable" && <div><dt className="text-[10px] text-dark-text3">Shopify fulfillment status</dt><dd className="mt-1 font-semibold">{record.shopify_fulfillment_status}</dd></div>}
    </dl>
    <div className="mt-4 flex flex-wrap gap-2">{[["ShipStation", record.shipstation_url], ["Shopify", record.shopify_url]].map(([label, url]) => url && <a key={label} className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/20 bg-indigo-500/5 px-3 py-2 font-semibold text-indigo-600 hover:bg-indigo-500/10 dark:text-indigo-300" target="_blank" rel="noreferrer" href={url}>Open in {label}<ExternalLink size={12} /></a>)}</div>
    {record.shipments?.map(s => <p key={s.shipment_id} className="mt-2 text-[10px]">{s.shipment_id} · <strong>{s.display_status || s.status?.replaceAll("_", " ") || "Unconfirmed"}</strong> · ShipStation: {s.status || "Unconfirmed"} · shipment created {date(s.created_at)}</p>)}
  </section>;
  const blockers = <section className={cardClass}>
    <h3 className="shipping-info-heading"><span className="shipping-info-icon shipping-info-icon-amber"><AlertTriangle size={16} /></span><span>Attention and team work</span></h3>
    {!!record.attention_reasons.length && <div className="shipping-info-reasons">{summarizeShippingAttention(record.attention_reasons).map(reason => <span key={reason}>{reason}</span>)}<details><summary>View full reasons</summary>{record.attention_reasons.map((reason, i) => <p key={i}>{reason}</p>)}</details></div>}
    {record.blockers.length ? record.blockers.map((b, i) => <div key={`${b.record_key}:${i}`} className="mt-2 rounded border border-dark-border p-2"><p className="text-[10px] font-bold text-sky-700 dark:text-sky-300">{b.source_tab} · {b.work_status}</p><p className="mt-1 whitespace-pre-wrap break-words">{b.label}</p>{b.notes && <p className="mt-1 text-[10px] text-dark-text3">{b.notes}</p>}{b.url && <a href={b.url} rel="noreferrer" target="_blank" className="mt-1 inline-block text-sky-700 dark:text-sky-300 underline">Open source</a>}</div>) : <div className="mt-2"><p>{shippingStatusSummary(record)}</p><ShippingShipmentStatuses record={record} /><p className="mt-1 text-[10px] text-dark-text3">No blocker recorded.</p></div>}
    {record.source_notes?.map((note, i) => <p key={i} className="mt-2 whitespace-pre-wrap text-[10px] text-dark-text3">{note}</p>)}
    {!!record.source_references?.length && <div className="mt-3 space-y-2 border-t border-dark-border pt-3"><h4 className="font-semibold">Recorded source references</h4>{record.source_references.map((ref, i) => <p key={i} className="break-words"><strong>{ref.label}:</strong> {ref.value}<span className="block text-[10px] text-dark-text3">{ref.source}</span></p>)}</div>}
    <ShippingWork key={record.shipment_id} record={record} canEdit={canEdit} onSave={onSaveWork} />
  </section>;
  const items = <section className={cardClass}>
    <h3 className="shipping-info-heading"><span className="shipping-info-icon shipping-info-icon-violet"><Boxes size={16} /></span><span>Items and quantities</span><span className="shipping-info-count">{record.items.length}</span></h3>
    {record.items.length ? record.items.map((item, i) => <div key={item.item_id || `${item.sku}:${i}`} className="shipping-info-item mt-3 flex justify-between gap-3 border-b border-dark-border pb-3"><div><p>{item.name || item.sku || "Item name unavailable"}</p><p className="text-[10px] text-dark-text3">{item.sku || "SKU unavailable"}{item.vendor ? ` · Vendor: ${item.vendor}` : ""}</p>{item.unfulfilled_quantity != null && <p className="mt-1 text-[10px]">Shopify unfulfilled quantity: {item.unfulfilled_quantity}</p>}</div><strong>× {item.quantity}</strong></div>) : <p className="mt-2">Item details unavailable.</p>}
    {!!record.fulfillment_work?.length && <div className="mt-4 space-y-3"><h4 className="font-semibold text-dark-text">Shopify fulfillment details</h4>{record.fulfillment_work.map(f => <div key={f.id} className="rounded border border-dark-border p-2"><p>Assigned fulfillment location: {f.assigned_location || "Unavailable"}</p><p className="mt-1 text-[10px] text-dark-text3">Fulfillment status: {f.status || "Unavailable"} · Service request status: {f.request_status || "Unavailable"}</p>{f.items.map((item, i) => <p key={item.item_id || i} className="mt-1 text-[10px]">{item.sku || record.items.find(l => l.item_id === item.item_id)?.name || "Item identity unavailable"}: {item.remaining_quantity ?? "Unavailable"} remaining / {item.quantity ?? "Unavailable"} assigned</p>)}</div>)}<p className="text-[10px] text-amber-700 dark:text-amber-300">Location assignment and fulfillment status do not confirm warehouse receipt.</p></div>}
  </section>;
  const packages = <section className={cardClass}>
    <h3 className="shipping-info-heading"><span className="shipping-info-icon shipping-info-icon-sky"><Truck size={16} /></span><span>Packages and tracking</span><span className="shipping-info-count">{record.package_count}</span></h3>
    <p className="mt-1">{record.package_count} recorded packages · {record.label_count} active labels{record.coverage_incomplete ? " · coverage incomplete" : ""}</p>
    {record.packages.map((p, i) => <article key={p.package_id} className="shipping-info-package mt-3 rounded-lg border border-dark-border p-4">
      <div className="flex justify-between gap-3"><strong>Package {i + 1}</strong><span>{shippingDelivered(p.tracking_status) ? "Confirmed delivered" : shippingMoving(p.tracking_status) || p.accepted_at ? "Carrier possession confirmed" : p.label_id ? "Label created · awaiting confirmed acceptance" : "Movement unknown / unavailable"}</span></div>
      <p className="mt-1 text-[10px] text-dark-text3">{p.source} · {[p.carrier_code, p.service_code].filter(Boolean).join(" / ") || "Carrier/service unavailable"}</p>
      <p className="mt-2">{p.tracking_number || "Tracking number unavailable"} {p.tracking_url && <a href={p.tracking_url} target="_blank" rel="noreferrer" className="text-sky-700 dark:text-sky-300 underline">Track package</a>}</p>
      <dl className="shipping-package-dates mt-4 grid gap-3 text-[10px]">{[["Label created", p.label_created_at], ["Carrier acceptance", p.accepted_at], ["Latest tracking event", p.last_scan_at], ["Delivery estimate", p.estimated_delivery_at], ["Actual delivery", p.delivered_at], ["Tracking last checked successfully", p.tracking_checked_at]].map(([label, value]) => <div key={label}><dt className="text-dark-text3">{label}</dt><dd>{date(value)}</dd></div>)}</dl>
      {p.tracking_error && <p className="mt-2 text-amber-700 dark:text-amber-300">{p.tracking_error}; showing the last successful tracking data.</p>}
      <p className="mt-2">{p.tracking_description || p.tracking_status || "Tracking status unavailable"}</p>
      {!p.accepted_at && !shippingMoving(p.tracking_status) && !shippingDelivered(p.tracking_status) && p.label_id && <p className="mt-1 text-amber-700 dark:text-amber-300">A label is not proof that the package left. No confirmed carrier handoff is available.</p>}
      <details className="mt-2"><summary className="cursor-pointer text-sky-700 dark:text-sky-300">Tracking events ({p.events.length})</summary>{p.events.map((e, j) => <p key={`${e.time}:${j}`} className="mt-1 text-[10px]">{date(e.time)} · {e.description || e.status}</p>)}</details>
    </article>)}
    {!record.packages.length && <p className="mt-3">Package/tracking data unavailable. Shipment or delivery cannot be concluded from an empty response.</p>}
    {!!record.package_history?.length && <details className="mt-3"><summary className="cursor-pointer text-dark-text3">Voided, return or cancelled shipment label history ({record.package_history.length})</summary>{record.package_history.map(p => <p className="mt-1 text-[10px]" key={p.package_id}>{p.label_id} · {p.label_status} · {p.tracking_number || "Tracking unavailable"}</p>)}</details>}
  </section>;

  return [
    { id: "Order summary", label: "Order summary", content: summary, defaultSize: { width: 540, height: 300 } },
    { id: "Attention and blockers", label: "Attention and blockers", content: blockers, defaultSize: { width: 540, height: 440 } },
    { id: "Items", label: "Items", content: items, defaultSize: { width: 420, height: 300 } },
    { id: "Packages and tracking", label: "Packages and tracking", content: packages, defaultSize: { width: 720, height: 500 } },
  ];
}

export function ShippingOrderInfo({ record, layout, canEdit, onSaveWork }: { record: CustomPageShippingRecord; layout: RowModalInfoLayoutController; canEdit: boolean; onSaveWork: (record: CustomPageShippingRecord, patch: Patch) => Promise<void> }) {
  const items = createShippingInfoCards(record, canEdit, onSaveWork);
  return <ShippingInfoOverview items={items} layout={layout} />;
}

/** Shipping owns its responsive Info presentation; shared row modals keep their layouts. */
export function ShippingInfoOverview({ items, layout }: { items: RowModalInfoCardItem[]; layout: RowModalInfoLayoutController }) {
  const [arranging, setArranging] = useState(false);
  const visibleItems = layout.headers.map(id => items.find(item => item.id === id)).filter((item): item is RowModalInfoCardItem => Boolean(item));
  return <div className="shipping-order-info">
    {layout.canConfigure && <div className="shipping-info-toolbar"><span>{arranging ? "Custom arrangement" : "Order details"}</span><button type="button" onClick={() => setArranging(current => !current)} aria-pressed={arranging}>{arranging ? <LayoutGrid size={13} /> : <SlidersHorizontal size={13} />}{arranging ? "Fit to window" : "Arrange cards"}</button></div>}
    {arranging ? <Suspense fallback={<div role="status" className="p-4 text-xs text-dark-text3">Preparing card layout?</div>}><ConfigurableInfoCards items={items} layout={layout} freeform canvasMinHeight={460} className="p-3" /></Suspense> : <div className="shipping-info-grid">{visibleItems.map(item => <div key={item.id} className={`shipping-info-section ${item.id === "Order summary" || item.id === "Packages and tracking" ? "shipping-info-section-wide" : ""}`}>{typeof item.content === "function" ? item.content(null, null) : item.content}</div>)}</div>}
  </div>;
}
