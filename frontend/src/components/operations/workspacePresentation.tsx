import { useId, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight, Link2 } from "lucide-react";
import { formatDateShort } from "../../lib/dates";

export const control = "min-h-9 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 cursor-pointer rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50";
export const input = "input-field min-h-9 [@media(pointer:coarse)]:min-h-11 w-full !rounded-md focus-visible:ring-2 focus-visible:ring-dark-accent disabled:opacity-50";
export const sectionTitle = "text-[11px] font-bold uppercase tracking-wider text-dark-text";
export const headerBadge = "rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-indigo-300";

export function OpsTabs<T extends string>({ tabs, active, onChange, label, id, panelId }: {
  tabs: readonly { key: T; label: string }[]; active: T; onChange: (key: T) => void; label: string;
  id?: string; panelId?: string;
}) {
  const generatedId = useId();
  const tabId = id || generatedId;
  const focusIndex = Math.max(0, tabs.findIndex(tab => tab.key === active));
  function onKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); onChange(tabs[next].key);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  }
  return <div role="tablist" aria-label={label} className="flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border border-dark-border bg-dark-bg p-1">{tabs.map((tab, index) => <button id={`${tabId}-${tab.key}`} key={tab.key} type="button" role="tab" aria-controls={panelId} aria-selected={active === tab.key} tabIndex={index === focusIndex ? 0 : -1} onClick={() => onChange(tab.key)} onKeyDown={event => onKey(event, index)} className={`${control} px-3 py-1.5 text-xs font-bold ${active === tab.key ? "bg-indigo-600 text-white" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}`}>{tab.label}</button>)}</div>;
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="min-w-0 rounded-md border border-dark-border bg-dark-bg2 p-4"><h4 className={`${sectionTitle} mb-3`}>{title}</h4>{children}</section>;
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" | "bad" }) {
  const styles = { neutral: "border-dark-border bg-dark-bg3 text-dark-text2", good: "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300", warn: "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300", bad: "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-300" };
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${styles[tone]}`}>{children}</span>;
}

/** Workspace amounts are currency units, unlike the minor units in some legacy APIs. */
export function money(amount?: number | null, currency?: string | null): string {
  if (amount == null || !Number.isFinite(amount) || !currency) return "Not verified";
  try {
    const precision = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
    if (precision == null) return "Not verified";
    return `${currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: precision, maximumFractionDigits: precision })}`;
  } catch { return "Not verified"; }
}
export function moneyGroups(amounts?: Record<string, number> | null): string {
  return Object.entries(amounts || {}).map(([currency, amount]) => money(amount, currency)).join(" · ") || "Not verified";
}
export function calendarRangeError(start: string, end: string, requireBoth = false): string {
  const valid = (value: string) => !value || (/^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T12:00:00Z`))
    && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value);
  if ((requireBoth && (!start || !end)) || !valid(start) || !valid(end)) return "Choose valid start and end dates.";
  return start && end && start > end ? "Choose an end date on or after the start date." : "";
}
export function date(value?: string | null): string {
  if (!value) return "—";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (dateOnly && calendarRangeError(value, value)) return "—";
  // Products and W List use short month/day/two-digit year. Calendar dates must
  // retain their day; event timestamps retain the workspace's business timezone.
  return formatDateShort(value, dateOnly
    ? { month: "short", day: "numeric", year: "2-digit" }
    : { month: "short", day: "numeric", year: "2-digit", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles", timeZoneName: "short" });
}
export function utcDeadline(value: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || localDeadline(parsed.toISOString()) !== value) throw new Error("Enter a valid local date and time.");
  return parsed.toISOString();
}
export function localDeadline(value?: string | null): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return "";
  const local = new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
export function ExternalLink({ url, children }: { url?: string | null; children: ReactNode }) {
  let href: string | undefined;
  try { const parsed = new URL(url || ""); if (["https:", "http:"].includes(parsed.protocol)) href = parsed.href; } catch { /* Incomplete source links are not interactive. */ }
  return href ? <a href={href} target="_blank" rel="noopener noreferrer" className={`${control} inline-flex max-w-full items-center gap-1 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:underline`}>{children}<ArrowUpRight size={13} aria-hidden="true" /></a> : null;
}

export interface SourceDiagnostic {
  source: string; title: string; status: string; message?: string | null;
  last_attempt_at?: string | null; last_success_at?: string | null; record_count?: number | null; used_in?: string[]; relationship?: string;
}
export function ConnectionDiagnostics({ sources }: { sources: SourceDiagnostic[] }) {
  return <section className="min-w-0 space-y-3" aria-label="Connection diagnostics">
    <div className="flex items-center gap-2 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-4 py-3 text-sm font-bold text-indigo-800 dark:text-indigo-300"><Link2 size={17} aria-hidden="true" />Connection Diagnostics</div>
    <div className="grid gap-3 md:grid-cols-2">{sources.map(source => <article key={source.source} className="min-w-0 rounded-md border border-dark-border bg-dark-bg2 p-4">
      <div className="flex flex-wrap items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"><Link2 size={17} aria-hidden="true" /></span><h4 className="flex-1 text-sm font-bold text-dark-text">{source.title}</h4><Badge tone={source.status === "healthy" || source.status === "connected" ? "good" : ["failed", "error"].includes(source.status) ? "bad" : "warn"}><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />{source.status.replaceAll("_", " ")}</Badge></div>
      {!!source.used_in?.length && <div className="mt-3 flex flex-wrap items-center gap-1.5"><span className={sectionTitle}>Used in</span>{source.used_in.map(place => <Badge key={place}>{place}</Badge>)}</div>}
      {source.relationship && <p className="mt-3 text-xs text-dark-text2">{source.relationship}</p>}
      <dl className="mt-3 space-y-2 text-xs text-dark-text2">{source.last_success_at && <div className="flex flex-wrap justify-between gap-2"><dt>Last successful sync</dt><dd className="font-semibold text-dark-text">{date(source.last_success_at)}</dd></div>}{source.last_attempt_at && <div className="flex flex-wrap justify-between gap-2"><dt>Last attempt</dt><dd>{date(source.last_attempt_at)}</dd></div>}{source.record_count != null && <div className="flex justify-between gap-2"><dt>Source records</dt><dd className="font-semibold text-dark-text">{source.record_count.toLocaleString()}</dd></div>}</dl>
      {source.message && <p className="mt-3 break-words text-xs text-dark-text2">{source.message}</p>}
    </article>)}</div>
  </section>;
}
