import { ExternalLink, AlertTriangle, Link2, CheckCircle2 } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import type { ReturnAggregate, ReturnCase, ReturnConnection } from "../../lib/returnsWorkspaceApi";

export const sectionTitle = "flex min-w-0 items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-dark-text"; // ProductDrawer section heading
export const headerBadge = "rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300"; // ProductDrawer status badge
export const RETURN_TIMEZONE = "America/Los_Angeles";
export const returnControl = "min-h-11 cursor-pointer rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent focus-visible:ring-offset-2 focus-visible:ring-offset-dark-bg2 disabled:cursor-not-allowed disabled:opacity-50";
export const returnInput = "input-field min-h-11 w-full !rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent/50 disabled:opacity-50";

/** These normalized values are cents. Missing currency or amount is never zero. */
export function returnMoney(minor: number | null | undefined, currency: string | null | undefined): string {
  if (minor == null || !Number.isFinite(minor) || !currency) return "Unknown";
  return `${currency} ${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function returnDate(value?: string | null, timezone = RETURN_TIMEZONE): string {
  if (!value) return "Unknown";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
      ? date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Unknown";
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: timezone }) : "Unknown";
}

/** Convert a Los Angeles wall-clock entry without using the browser's timezone. */
export function returnDeadlineUtc(value: string): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error("Enter a valid deadline date and time.");
  const wall = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== value) throw new Error("Enter a valid deadline date and time.");
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: RETURN_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const localMilliseconds = (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
    return Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
  };
  const candidates = [...new Set([-86400000, 0, 86400000].map(delta => wall - (localMilliseconds(wall + delta) - (wall + delta))))].filter(instant => localMilliseconds(instant) === wall);
  if (candidates.length !== 1) throw new Error("This deadline falls in a daylight-saving clock change. Choose a time outside the skipped or repeated hour.");
  return new Date(candidates[0]).toISOString();
}

export function dueLabel(record: Pick<ReturnCase, "due_at" | "overdue" | "overdue_days" | "due_today" | "stage">): string {
  if (record.stage === "completed" || record.stage === "canceled") return "Closed";
  if (!record.due_at) return "Unknown deadline";
  if (record.overdue) return record.overdue_days > 0 ? `${record.overdue_days} ${record.overdue_days === 1 ? "day" : "days"} overdue` : "Overdue today";
  return record.due_today ? "Due today" : "Within target";
}

export function resolutionLabel(values: string[]): string {
  const labels: Record<string, string> = { refund: "Refund", return: "Refund", store_credit: "Store credit", exchange: "Exchange", no_action: "No action", instant_exchange: "Instant exchange" };
  return values.length ? values.map(value => labels[value] || value.replaceAll("_", " ")).join(" + ") : "Resolution unknown";
}

export function sourceLabel(source: string): string {
  return ({ redo: "Redo", manual: "Manual", manual_sheet: "Manual sheet", shopify: "Shopify", shipstation: "ShipStation", freshdesk: "Freshdesk", dashboard: "Dashboard" } as Record<string, string>)[source] || "Connected source";
}

export function returnReference(record: Pick<ReturnCase, "source">): string {
  return record.source === "manual" ? "Manual return" : "Redo return";
}

export function evidenceStatus(status?: string | null): string {
  const labels: Record<string, string> = {
    open: "Open", pending: "Pending", authorized: "Authorized", in_transit: "In transit", delivered: "Delivered",
    received: "Received", complete: "Source marked complete", completed: "Completed", success: "Successful", succeeded: "Successful",
    failed: "Failed", failure: "Failed", approved: "Approved", issued: "Issued", shipped: "Shipped", rejected: "Rejected",
    canceled: "Canceled", cancelled: "Canceled", deleted: "Deleted in source", needs_review: "Needs review", in_review: "Under review",
    flagged: "Flagged for review", pre_shipment: "Before shipment", no_movement: "No carrier movement", otw: "On the way",
    refunded: "Source marked refunded", done: "Source marked done", kept: "Customer kept item", required: "Still required",
    resolved: "Resolved", waived: "Waived", not_required: "Not required", unknown: "Unknown", verified: "Verified",
    healthy: "Connected", not_connected: "Not connected", not_synced: "Not refreshed yet", stale: "Refresh overdue",
    needs_link: "Record links needed", running: "Refreshing", partial: "Partly verified", waiting: "Waiting",
  };
  return labels[(status || "").trim().toLowerCase().replaceAll(" ", "_")] || "Needs verification";
}

export function aggregateMoney(total: ReturnAggregate, equation = false): string {
  const amounts = Object.entries(total.by_currency).map(([currency, value]) => {
    const net = returnMoney(value.net_minor, currency);
    if (!equation) return net;
    const gross = returnMoney(value.gross_unknown_count ? null : value.gross_minor, currency);
    const deductions = returnMoney(value.deductions_unknown_count ? null : value.deductions_minor, currency);
    return `${gross} items − ${deductions} deductions = ${net} after fees`;
  });
  return amounts.join(" · ") || (total.count ? "No known value" : "No open value");
}

export function safeReturnUrl(value?: string | null): string | undefined {
  if (!value) return undefined;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}

export function ReturnExternalLink({ url, children }: { url?: string | null; children: ReactNode }) {
  const href = safeReturnUrl(url);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer" className={`${returnControl} inline-flex items-center gap-1.5 border border-dark-border px-3 py-2 text-xs font-semibold text-dark-accent hover:bg-dark-bg3`}>{children}<ExternalLink size={13} aria-hidden="true" /></a> : null;
}

export function ReturnNotice({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return <div role={alert ? "alert" : "status"} className="flex items-start gap-2 rounded-md border border-dark-border2 bg-dark-bg3 px-3 py-2.5 text-xs leading-relaxed text-dark-text"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" /><div className="min-w-0 break-words">{children}</div></div>;
}

export function ReturnTabs<T extends string>({ tabs, active, onChange, id, label }: { tabs: readonly { key: T; label: string }[]; active: T; onChange: (key: T) => void; id: string; label: string }) {
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); onChange(tabs[next].key);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  // Same tab pill as the Products detail drawer (ProductDrawer) so both modals read as one system.
  // Same tab tray as the Products / SOP modal tab bar.
  return <div role="tablist" aria-label={label} className={"flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-1.5 py-1"}>{tabs.map((tab, index) => <button key={tab.key} id={`${id}-${tab.key}`} type="button" role="tab" aria-selected={active === tab.key} aria-controls={`${id}-panel`} tabIndex={active === tab.key ? 0 : -1} onKeyDown={event => onKey(event, index)} onClick={() => onChange(tab.key)} className={`min-h-11 cursor-pointer rounded-md px-3 py-2 text-xs font-bold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent sm:min-h-0 [@media(pointer:coarse)]:min-h-11 ${active === tab.key ? "bg-indigo-600 text-white shadow-sm" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}>{tab.label}</button>)}</div>;
}

export function ReturnConnectionsView({ connections }: { connections: ReturnConnection[] }) {
  return <section aria-label="Returns source connections" className="space-y-3">
    <div className="grid gap-3 md:grid-cols-2">{connections.map(connection => <article key={connection.source} className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="flex items-center gap-2 text-sm font-semibold text-dark-text"><Link2 size={16} aria-hidden="true" />{connection.name}</h4><span className="inline-flex items-center gap-1 rounded-full border border-dark-border bg-dark-bg3 px-2 py-1 text-xs font-medium text-dark-text">{connection.status === "healthy" ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}{evidenceStatus(connection.status)}</span></div>
      <p className="mt-3 text-xs text-dark-text2">Last successful refresh: {returnDate(connection.last_successful_fetch)}</p>
      {connection.message && <p className="mt-2 break-words text-xs leading-relaxed text-dark-text2">{connection.message}</p>}
    </article>)}</div>
    {!connections.length && <p className="py-6 text-center text-sm text-dark-text2">Connection status is unavailable.</p>}
  </section>;
}
