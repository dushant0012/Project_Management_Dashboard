import type { ShipStationException, ShipStationExceptionsPayload } from "../../lib/api";

export function relativeAge(value: string | null | undefined, now = Date.now()): string {
  const stamp = Date.parse(value || "");
  if (!Number.isFinite(stamp)) return "not recorded";
  if (stamp > now) return "time unavailable";
  const minutes = Math.max(0, Math.floor((now - stamp) / 60_000));
  return minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}

function localDay(value: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
}
export function deadlineChip(row: Pick<ShipStationException, "deadline_at" | "deadline_kind" | "overdue">, timezone: string, now = Date.now()): { label: string; tone: "overdue" | "today" | "neutral" } {
  const stamp = Date.parse(row.deadline_at);
  if (!Number.isFinite(stamp)) return { label: "No deadline", tone: "neutral" };
  if (row.overdue) {
    const hours = Math.max(1, Math.floor((now - stamp) / 3_600_000));
    return { label: `Overdue ${hours >= 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`}`, tone: "overdue" };
  }
  let zone = row.deadline_kind === "follow_up" ? "UTC" : timezone;
  try { localDay(new Date(now), zone); } catch { zone = "UTC"; }
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(row.deadline_at);
  const day = dateOnly ? row.deadline_at : localDay(new Date(stamp), zone);
  const today = localDay(new Date(now), zone);
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  if (day === today) {
    const minute = new Intl.DateTimeFormat("en-US", { timeZone: zone, minute: "2-digit" }).format(new Date(stamp));
    const time = dateOnly ? "" : new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", ...(minute === "0" || minute === "00" ? {} : { minute: "2-digit" as const }) }).format(new Date(stamp));
    return { label: `Today${time ? ` ${time}` : ""}`, tone: "today" };
  }
  if (day === tomorrow.toISOString().slice(0, 10)) return { label: "Tomorrow", tone: "neutral" };
  return { label: new Intl.DateTimeFormat("en-US", { timeZone: dateOnly ? "UTC" : zone, month: "short", day: "numeric" }).format(new Date(stamp)), tone: "neutral" };
}

/** Accept actual application destinations and HTTP(S), never executable or protocol-relative URLs. */
export function actionUrl(value: string | undefined): string | null {
  const url = (value || "").trim();
  if (!url || /[\u0000-\u001f\\]/.test(url)) return null;
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  try {
    const parsed = new URL(url);
    return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

export function syncVerified(freshness: ShipStationExceptionsPayload["freshness"]): boolean {
  const configured = freshness.configured_stores || [];
  const checked = new Set(freshness.checked_stores || []);
  return Boolean(freshness.coverage_verified && !freshness.stale && !freshness.failed_checks.length && Number.isFinite(Date.parse(freshness.live_last_success_at || "")) && configured.length && configured.every(store => checked.has(store)));
}
export function allClearVerified(data: ShipStationExceptionsPayload | null, readError = ""): boolean {
  return Boolean(data && !readError && data.health.status === "all_clear" && data.summary.overdue_orders === 0 && syncVerified(data.freshness));
}

export function dailyMovementText(movement: ShipStationExceptionsPayload["movement"] | undefined, format: (date: string) => string): string {
  if (movement?.available && movement.new_count != null && movement.resolved_count != null && movement.backlog_change != null) {
    const change = movement.backlog_change;
    return `Last 24h: ${movement.new_count} new · ${movement.resolved_count} resolved · Backlog ${change === 0 ? "unchanged" : `${change < 0 ? "down" : "up"} ${Math.abs(change)}`}`;
  }
  return movement?.available_at ? `Last 24h: collecting history · ready ${format(movement.available_at)}` : "Last 24h: collecting history";
}
