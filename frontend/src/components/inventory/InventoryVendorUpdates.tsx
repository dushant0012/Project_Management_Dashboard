import { InventoryRowDetails } from "./InventoryRowDetails";
import { InventoryTable, InventoryTableContext } from "./InventoryTable";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowUpRight, Check, ChevronDown, FileCheck2, Info, RefreshCw } from "lucide-react";
import { inventoryApi, type InventoryVendor } from "../../lib/inventoryWorkspaceApi";
import { formatDateShort, parseDateSafe } from "../../lib/dates";
import { buttonClass, dateLabel, Empty, Pager, tableClass } from "./presentation";

const vendorTimeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

export function VendorUpdateDate({ value, children }: { value: string | null; children?: ReactNode }) {
  if (!value) return <span className="inventory-vendor-empty-date" data-inventory-tooltip="Not recorded"><span aria-hidden="true">&mdash;</span><span className="sr-only">{children || "Not recorded"}</span></span>;
  const date = parseDateSafe(value);
  if (!date) return <span className="inventory-attention-muted">{value}</span>;
  return <time className="inventory-vendor-date" dateTime={value} data-inventory-tooltip={dateLabel(value)}><span>{formatDateShort(value)}</span><small>{vendorTimeFormat.format(date)}</small></time>;
}

export function VendorHealth({ value, overdue }: { value: string; overdue: boolean }) {
  const tone = /fail|error/i.test(value) ? "problem" : value === "Current" ? "current" : overdue ? "overdue" : "unverified";
  return <span className="inventory-vendor-health" data-tone={tone}><span aria-hidden="true" />{value}</span>;
}

function Frequency({ pageId, row, onSaved, onError, onBusyChange }: { pageId: string; row: InventoryVendor; onSaved: () => void; onError: (message: string) => void; onBusyChange?: (busy: boolean) => void }) {
  const [days, setDays] = useState(String(row.frequency_days ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setDays(String(row.frequency_days ?? "")), [row.frequency_days]);
  return <div className="inventory-vendor-frequency"><form onSubmit={async event => {
    event.preventDefault(); if (busy) return; setBusy(true); setError(""); onBusyChange?.(true);
    try { await inventoryApi.vendorFrequency(pageId, row.vendor, days ? Number(days) : null, row.settings_version); onSaved(); }
    catch (err) { const message = err instanceof Error ? err.message : "Could not save frequency"; setError(message); onError(message); }
    finally { setBusy(false); onBusyChange?.(false); }
  }}>
    <label className="inventory-vendor-days"><input type="number" min={1} max={365} disabled={busy} aria-label={`${row.vendor} update frequency in days`} placeholder="Default" value={days} onChange={event => setDays(event.target.value)} /><span>days</span></label>
    <button type="submit" disabled={busy} aria-label={`Save ${row.vendor} update frequency`} data-inventory-tooltip="Save update frequency" data-dirty={days !== String(row.frequency_days ?? "") || undefined}>
      {busy ? <RefreshCw size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
    </button>
  </form><small>{row.frequency_source === "default" ? "Default window" : row.frequency_days == null ? "Not set" : "Vendor-specific"}</small>{error && <p role="alert" className="text-xs text-red-600">{error}</p>}</div>;
}

export function InventoryVendorUpdates({ pageId, rows, canEdit, onSaved, onError, emptyMessage = "No vendors match this view.", warnings = [], overdueOnly = false, onOverdueChange, loading = false }: {
  pageId: string; rows: InventoryVendor[]; canEdit: boolean; onSaved: () => void; onError: (message: string) => void; emptyMessage?: string;
  warnings?: string[]; overdueOnly?: boolean; onOverdueChange?: (value: boolean) => void; loading?: boolean;
}) {
  const [syncing, setSyncing] = useState(false);
  const context = useContext(InventoryTableContext);
  const [selectedVendor, setSelectedVendor] = useState<InventoryVendor>();
  const [detailBusy, setDetailBusy] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const notices = [...new Set(warnings.map(message => message.trim()).filter(Boolean))];
  const detail = rows.find(row => row.vendor === selectedVendor?.vendor) || selectedVendor;
  useEffect(() => setPage(1), [rows]);
  return <div className="inventory-vendor-updates">
    <div className="inventory-vendor-toolbar">
      <div className="inventory-vendor-actions">{canEdit && <button type="button" className={buttonClass} disabled={syncing} onClick={async () => {
        setSyncing(true);
        try { const run = await inventoryApi.syncVendors(pageId); onError(`Vendor import #${run.id} is ${run.status}. Progress and file review are available in Vendor Coverage.`); onSaved(); }
        catch (err) { onError(err instanceof Error ? err.message : "Could not start vendor import"); }
        finally { setSyncing(false); }
      }}><RefreshCw size={13} aria-hidden="true" className={syncing ? "motion-safe:animate-spin" : ""} />{syncing ? "Starting import..." : "Import vendor sources"}</button>}
      <a className={buttonClass} href="/product-errors?tab=vendor_coverage" aria-label="Review files, approvals and import progress"><FileCheck2 size={13} aria-hidden="true" />Review files &amp; imports<ArrowUpRight size={12} aria-hidden="true" /></a></div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
        {onOverdueChange && <label className="inventory-vendor-overdue"><input type="checkbox" checked={overdueOnly} onChange={event => onOverdueChange(event.target.checked)} />Overdue vendors only</label>}
        <span className="inventory-result-count rounded-lg border border-dark-border">{rows.length.toLocaleString()} vendors</span>
        {loading && <span className="inventory-refresh-state" role="status"><RefreshCw size={11} className="motion-safe:animate-spin" />Updating</span>}
      </div>
    </div>
    {notices.length > 0 && <aside className="inventory-vendor-notices" role="status"><details><summary><AlertTriangle size={15} aria-hidden="true" /><strong>Vendor source notices</strong><span className="inventory-vendor-notice-preview">{notices[0]}</span>{notices.length > 1 && <span className="inventory-vendor-notice-count">+{notices.length - 1} more</span>}<span className="inventory-vendor-notice-toggle">Details<ChevronDown size={13} aria-hidden="true" /></span></summary><ul>{notices.map(message => <li key={message}>{message}</li>)}</ul></details><a href="/product-errors?tab=vendor_coverage">Review setup<ArrowUpRight size={12} aria-hidden="true" /></a></aside>}
    <div className="inventory-vendor-guidance"><span><Info size={12} aria-hidden="true" />Only verified updates refresh vendor health.</span><details><summary>How update windows work</summary><p>Vendors without a verified update in their update window are flagged for review. A received file awaiting verification does not count as a successful update. Vendor-specific frequencies override the default.</p></details></div>
    <div className="inventory-vendor-table-shell"><InventoryTable view="vendors" className={`${tableClass} inventory-vendor-table`}>
      <thead><tr>{["Vendor", "Last received", "Last verified update", "Failed files", "Awaiting review", "Open batches", "Health", "Frequency (days)"].map(header => <th key={header}>{header}</th>)}</tr></thead>
      <tbody>{visibleRows.map(row => <tr key={row.vendor} data-record-id={row.vendor}>
        <td><button type="button" className="inventory-vendor-name inventory-vendor-open" onClick={() => { if (context?.config.openDetails !== false) setSelectedVendor(row); }}>{row.vendor}<ArrowUpRight size={12} aria-hidden="true" /></button></td>
        <td><VendorUpdateDate value={row.last_received}>Not recorded</VendorUpdateDate></td>
        <td><VendorUpdateDate value={row.last_success}>Not recorded</VendorUpdateDate></td>
        <td><span className="inventory-vendor-count" data-kind="failed" data-active={row.failed_files > 0 || undefined}>{row.failed_files}</span></td>
        <td><span className="inventory-vendor-count" data-kind="pending" data-active={row.pending_files > 0 || undefined}>{row.pending_files}</span></td>
        <td><span className="inventory-vendor-count" data-kind="batches" data-active={row.open_batches > 0 || undefined}>{row.open_batches}</span></td>
        <td><VendorHealth value={row.status} overdue={row.overdue} /></td>
        <td>{canEdit ? <Frequency pageId={pageId} row={row} onSaved={onSaved} onError={onError} /> : <span className="inventory-vendor-readonly-frequency">{row.frequency_days ?? "Not set"}{row.frequency_days != null && " days"}{row.frequency_source === "default" && <small>Default window</small>}</span>}</td>
      </tr>)}</tbody>
    </InventoryTable>{!rows.length && <Empty>{emptyMessage}</Empty>}</div>
    {rows.length > 0 && <Pager page={page} total={rows.length} size={pageSize} onChange={setPage} />}
    {detail && <InventoryRowDetails title={detail.vendor} subtitle="Vendor updates" recordKey={detail.vendor} busy={detailBusy} onClose={() => setSelectedVendor(undefined)} sections={[
      { title: "Vendor health", fields: [
        { label: "Health", value: <VendorHealth value={detail.status} overdue={detail.overdue} /> },
        { label: "Overdue", value: detail.overdue ? "Yes" : "No" },
        { label: "Last received", value: dateLabel(detail.last_received) },
        { label: "Last verified update", value: dateLabel(detail.last_success) },
      ] },
      { title: "Files and update window", fields: [
        { label: "Failed files", value: detail.failed_files }, { label: "Awaiting review", value: detail.pending_files },
        { label: "Open batches", value: detail.open_batches },
        { label: "Update frequency", value: detail.frequency_days == null ? "Not set" : `${detail.frequency_days} days` },
        { label: "Frequency source", value: detail.frequency_source === "default" ? "Default window" : detail.frequency_source === "vendor" ? "Vendor-specific" : "Not recorded" },
      ] },
    ]} tabs={canEdit ? [{ id: "settings", label: "Update window", content: <section className="inventory-info-section"><h3>Vendor update frequency</h3><p className="inventory-dialog-help">Vendor-specific frequencies override the default. Leave the field empty to use the default window.</p><Frequency pageId={pageId} row={detail} onBusyChange={setDetailBusy} onSaved={onSaved} onError={onError} /></section> }] : []}
      actions={<a className="inventory-inspection-button" href="/product-errors?tab=vendor_coverage">Review files and imports<ArrowUpRight size={13} aria-hidden="true" /></a>} />}
  </div>;
}
