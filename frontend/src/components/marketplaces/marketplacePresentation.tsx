import { useEffect, useState } from "react";
import type { MarketplaceCheck, MarketplaceConnection, MarketplaceEvidence, MarketplaceWorkDetail } from "../../lib/marketplaceWorkspaceApi";
import { Badge, calendarRangeError, date } from "../operations/workspacePresentation";

export const cell = "border-b border-dark-border px-3 py-3 text-center text-xs text-dark-text2";
export const identityCell = `${cell} sticky left-0 z-10 border-r bg-dark-bg2 whitespace-nowrap`;
export const identityLink = "min-h-9 [@media(pointer:coarse)]:min-h-11 inline-flex items-center justify-center gap-1 cursor-pointer rounded-md font-bold text-indigo-700 dark:text-indigo-300 hover:underline focus-visible:ring-2 focus-visible:ring-dark-accent";
export function marketplaceMoney(minor: number | null | undefined, currency?: string | null): string {
  if (minor == null || !Number.isFinite(minor) || !currency) return "Not verified";
  try {
    const precision = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
    if (precision == null) return "Not verified";
    return `${currency} ${(minor / 10 ** precision).toLocaleString("en-US", { minimumFractionDigits: precision, maximumFractionDigits: precision })}`;
  } catch { return "Not verified"; }
}
export function marketplaceDate(value?: string | null): string {
  const formatted = date(value);
  return formatted === "—" ? "" : formatted;
}
export function marketplaceIsoDay(daysAgo = 0, now = new Date()): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}
export function marketplaceDateRangeError(start: string, end: string): string {
  return calendarRangeError(start, end);
}
export function canVerifyMarketplaceEvidence(evidence: MarketplaceEvidence, latestId: string | undefined, now = Date.now()): boolean {
  const observed = Date.parse(evidence.observed_at);
  const expires = evidence.expires_at ? Date.parse(evidence.expires_at) : NaN;
  return evidence.id === latestId && evidence.result === "pass" && evidence.coverage_complete
    && Number.isFinite(observed) && observed <= now && Number.isFinite(expires) && expires > now;
}
export const workStatus = (value: string) => ({ open: "Open", in_progress: "In progress", awaiting_verification: "Awaiting verification", verified: "Verified" }[value] || value.replaceAll("_", " "));
export function marketplaceWorkStatus(record: MarketplaceWorkDetail, now = Date.now()): MarketplaceWorkDetail["status"] {
  const latest = record.evidence[0];
  return record.status === "verified" && (!latest || !canVerifyMarketplaceEvidence(latest, latest.id, now)) ? "awaiting_verification" : record.status;
}
export function marketplaceConnectionStatus(source: MarketplaceConnection, now = Date.now()): string {
  if (!["success", "connected"].includes(source.status)) return source.status;
  const observed = Date.parse(source.last_success_at || "");
  const expires = Date.parse(source.expires_at || "");
  if (!Number.isFinite(observed) || observed > now || !Number.isFinite(expires) || expires <= now) return "stale";
  return source.coverage_complete ? "connected" : "partial";
}
export function marketplaceCheckComplete(check: MarketplaceCheck, now = Date.now()): boolean {
  const observed = Date.parse(check.checked_at || "");
  const expires = Date.parse(check.expires_at || "");
  return check.complete && Number.isFinite(observed) && observed <= now && Number.isFinite(expires) && expires > now;
}
export function marketplaceCheckStatus(check: MarketplaceCheck, now = Date.now()): MarketplaceCheck["status"] {
  if (check.status !== "healthy") return check.status;
  return marketplaceCheckComplete(check, now) ? "healthy" : "unknown";
}
export function CheckBadge({ check }: { check: MarketplaceCheck }) {
  const [, update] = useState(0);
  useEffect(() => {
    const expires = Date.parse(check.expires_at || "");
    if (check.status !== "healthy" || !Number.isFinite(expires) || expires <= Date.now()) return;
    const timer = window.setTimeout(() => update(value => value + 1), Math.min(2_147_483_647, expires - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [check.expires_at, check.status]);
  // Coverage and freshness expire even when a user leaves the same view open.
  const status = marketplaceCheckStatus(check);
  return <div className="space-y-1"><Badge tone={status === "healthy" ? "good" : status === "failed" ? "bad" : status === "warning" ? "warn" : "neutral"}>{status === "unknown" ? "Not verified" : check.label}</Badge>
    {check.eligible != null && (check.matched != null ? <div className="text-[11px]">{check.matched} / {check.eligible} matched{check.checked != null ? ` · ${check.checked} checked` : ""}</div> : check.checked != null ? <div className="text-[11px]">{check.checked} / {check.eligible} checked</div> : null)}
    {!!check.unmapped && <div className="text-[11px]">{check.unmapped} unmapped</div>}
    {check.checked_at && <div className="text-[10px] text-dark-text3" title="Evidence checked at">{marketplaceDate(check.checked_at)}</div>}
  </div>;
}
