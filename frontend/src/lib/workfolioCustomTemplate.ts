import { currentTeamWeek, shiftTeamDay, teamDay } from "./teamReportingDates.ts";

export interface WorkfolioDay {
  date: string;
  workMin: number | null;
  idleMin: number | null;
  clock_in_at?: string | null;
  clock_out_at?: string | null;
  status?: string;
  issue?: string;
  data_status?: string;
}

export interface WorkfolioApp {
  app: string;
  durMin: number | null;
  cls: string;
  dur?: string;
}

export interface WorkfolioDayApps {
  p: number | null;
  n: number | null;
  u: number | null;
  unclassified?: number | null;
  issues?: string[];
  apps: WorkfolioApp[];
  records?: (WorkfolioApp & { recorded_at: string | null; record_id?: string })[];
}

export interface WorkfolioEmployeeRecord {
  name: string;
  email?: string;
  teams?: { id: string; name: string }[];
  days: WorkfolioDay[];
  appDays: Record<string, WorkfolioDayApps>;
  weeklyApps?: WorkfolioApp[];
  stats?: { totalWorkMin?: number | null; totalIdleMin?: number | null; pMin?: number | null; nMin?: number | null; uMin?: number | null };
}

export interface WorkfolioSourceFreshness {
  source_fetched_at?: string | null;
  cache_age_seconds?: number | null;
  source_stale?: boolean;
  freshness_ttl_seconds?: number | null;
}

export interface WorkfolioAppHistory extends WorkfolioSourceFreshness {
  continuation?: string;
  records_loaded?: number;
  email: string;
  appDays: Record<string, WorkfolioDayApps>;
  weeklyApps: WorkfolioApp[];
  apps_status: string;
  apps_notice: string | null;
  data_issues?: string[];
}

export interface WorkfolioMonitoringStatus {
  enabled: boolean | null;
  activated_at: string | null;
  last_poll_at: string | null;
  last_completed_at: string | null;
  pending_count: number | null;
  failed_count: number | null;
  last_error: string | null;
  available: boolean;
  limitation: string | null;
  can_manage: boolean;
  scope: "global";
}

export interface WorkfolioCaptureAnalysis {
  id: number;
  captured_at: string | null;
  capture_key: string | null;
  app: string;
  status: "pending" | "failed" | "done" | "discarded";
  analyzed_at: string | null;
  classification: string | null;
  reason: string | null;
}

export interface WorkfolioCaptureAnalysisResponse {
  email: string;
  date: string;
  results: WorkfolioCaptureAnalysis[];
  monitoring: WorkfolioMonitoringStatus;
}

export interface WorkfolioScreenshot {
  email: string;
  image_url: string;
  app_title: string;
  captured_at: string | null;
  capture_key: string | null;
}

export interface WorkfolioScreenshotPage {
  available: boolean;
  email: string;
  date: string;
  screenshots: WorkfolioScreenshot[];
  next_offset: number | null;
  has_more: boolean;
  limitation: string | null;
}

export function analysisForCapture(results: WorkfolioCaptureAnalysis[], captureKey: string | null | undefined): WorkfolioCaptureAnalysis | undefined {
  if (!captureKey) return undefined;
  const matched = results.filter(result => result.capture_key === captureKey);
  return matched.length === 1 ? matched[0] : undefined;
}

export function captureAnalysisLabel(analysis?: WorkfolioCaptureAnalysis, unavailable = false, loading = false): string {
  if (loading) return "Loading";
  if (unavailable) return "Unavailable";
  if (!analysis) return "Unanalyzed";
  if (analysis.status === "pending") return "Pending";
  if (analysis.status === "failed") return "Failed";
  if (analysis.status === "discarded") return "Retired";
  if (analysis.status !== "done") return "Unavailable";
  switch (analysis.classification?.trim().toLowerCase()) {
    case "productive": return "Productive";
    case "unproductive": return "Unproductive";
    case "idle": return "Idle";
    case "unclear": return "Unclear";
    default: return "Unavailable";
  }
}

export function filterCapturesByTime<T extends { captured_at: string | null }>(captures: T[], date: string, start: string, end: string) {
  const validTime = (value: string) => !value || /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  const invalidRange = !validTime(start) || !validTime(end) || Boolean(start && end && start > end);
  if (invalidRange) return { captures: [] as T[], missingTimestamps: 0, invalidRange: true };
  if (!start && !end) return { captures, missingTimestamps: 0, invalidRange: false };
  let missingTimestamps = 0;
  const filtered = captures.filter(capture => {
    const timestamp = capture.captured_at ? new Date(capture.captured_at) : null;
    if (!timestamp || !Number.isFinite(timestamp.getTime())) { missingTimestamps += 1; return false; }
    const time = timestamp.toISOString();
    const minute = time.slice(11, 16);
    return time.slice(0, 10) === date && (!start || minute >= start) && (!end || minute <= end);
  });
  return { captures: filtered, missingTimestamps, invalidRange: false };
}

export interface WorkfolioSnapshot extends WorkfolioSourceFreshness {
  reporting_timezone?: string;
  employees: Record<string, WorkfolioEmployeeRecord>;
  dates?: { date: string }[];
  source?: string;
  period?: string;
  date_filter_applied?: boolean;
  apps_status?: string;
  apps_notice?: string | null;
  scope_notice?: string | null;
  requested_start?: string;
  requested_end?: string;
  data_issues?: string[];
  teams?: { id: string; name: string }[];
  team_status?: "available" | "unavailable";
  team_notice?: string | null;
}

export function sourceFreshness(source: WorkfolioSourceFreshness | null | undefined, now = Date.now()) {
  const fetched = source?.source_fetched_at ? Date.parse(source.source_fetched_at) : NaN;
  const known = Number.isFinite(fetched) && typeof source?.cache_age_seconds === "number" && Number.isFinite(source.cache_age_seconds)
    && source.cache_age_seconds >= 0 && typeof source.freshness_ttl_seconds === "number" && Number.isFinite(source.freshness_ttl_seconds) && source.freshness_ttl_seconds > 0;
  const ageSeconds = known ? Math.max(0, (now - fetched) / 1000, source!.cache_age_seconds!) : null;
  return { known, fetchedAt: Number.isFinite(fetched) ? new Date(fetched) : null, ageSeconds,
    stale: !known || Boolean(source?.source_stale) || ageSeconds! >= source!.freshness_ttl_seconds! };
}

export function appHistoryQuality(employee: Pick<WorkfolioEmployeeRecord, "email">, history: WorkfolioAppHistory | null | undefined, error?: string, now = Date.now()): { issues: string[]; pending: boolean } {
  const issues = new Set<string>();
  const add = (value: string | null | undefined) => { const message = value?.trim(); if (message) issues.add(message); };
  if (error?.trim()) add(`App history request failed: ${error.trim()}`);
  if (!employee.email?.trim()) add("Employee email is missing; app history cannot be checked.");
  if (!history) return { issues: [...issues], pending: issues.size === 0 };
  if (!["ok", "empty"].includes(history.apps_status)) {
    add(history.apps_status === "partial" ? "App history is partial; totals include only returned records."
      : history.apps_status ? `App history status is ${history.apps_status}; source coverage cannot be verified.` : "App history status is unverified.");
  }
  const freshness = sourceFreshness(history, now);
  if (!freshness.known) add("App history source fetch time or cache age is unverified.");
  else if (freshness.stale) add("App history source data is stale; reload apps before relying on current totals.");
  const sourceIssues = [...new Set((history.data_issues || []).map(issue => issue.trim()).filter(Boolean))];
  sourceIssues.forEach(add);
  for (const [date, group] of Object.entries(history.appDays || {})) {
    for (const issue of group.issues || []) if (issue.trim()) add(`${date}: ${issue.trim()}`);
  }
  if (history.apps_notice?.trim() !== sourceIssues.join(" ")) add(history.apps_notice);
  return { issues: [...issues], pending: false };
}

export function mergeSourceFreshness(sources: WorkfolioSourceFreshness[]): WorkfolioSourceFreshness {
  const known = sources.length > 0 && sources.every(source => sourceFreshness(source).known);
  return {
    source_fetched_at: known ? sources.map(source => source.source_fetched_at!).sort((a, b) => Date.parse(a) - Date.parse(b))[0] : undefined,
    cache_age_seconds: known ? Math.max(...sources.map(source => source.cache_age_seconds!)) : undefined,
    freshness_ttl_seconds: known ? Math.min(...sources.map(source => source.freshness_ttl_seconds!)) : undefined,
    source_stale: sources.some(source => source.source_stale),
  };
}

export function mergeAppHistories(responses: WorkfolioAppHistory[]): WorkfolioAppHistory {
  if (!responses.length) throw new Error("No app-history responses were received.");
  const email = responses[0].email.trim().toLowerCase();
  if (responses.some(response => response.email.trim().toLowerCase() !== email)) throw new Error("App history did not match the requested employee.");
  const appDays = Object.assign({}, ...responses.map(response => response.appDays));
  return {
    email, appDays, weeklyApps: [],
    apps_status: responses.find(response => !["ok", "empty"].includes(response.apps_status))?.apps_status || (Object.keys(appDays).length ? "ok" : "empty"),
    apps_notice: [...new Set(responses.map(response => response.apps_notice).filter(Boolean))].join(" ") || null,
    data_issues: [...new Set(responses.flatMap(response => response.data_issues || []))],
    ...mergeSourceFreshness(responses),
  };
}

export function unproductiveAppContributors(appDays: WorkfolioAppHistory["appDays"]) {
  const apps = new Map<string, { app: string; minutes: number | null; partial: boolean; days: Map<string, number | null> }>();
  for (const [date, group] of Object.entries(appDays)) {
    for (const record of group.apps || []) {
      if (appClassification(record.cls) !== "Unproductive") continue;
      const app = apps.get(record.app) || { app: record.app, minutes: null, partial: false, days: new Map<string, number | null>() };
      const valid = typeof record.durMin === "number" && Number.isFinite(record.durMin) && record.durMin >= 0 && record.durMin <= 1440;
      if (valid) {
        app.minutes = (app.minutes ?? 0) + record.durMin!;
        app.days.set(date, (app.days.get(date) ?? 0) + record.durMin!);
      } else { app.partial = true; if (!app.days.has(date)) app.days.set(date, null); }
      apps.set(record.app, app);
    }
  }
  return [...apps.values()].sort((left, right) => (right.minutes ?? -1) - (left.minutes ?? -1) || left.app.localeCompare(right.app));
}

const DAY_MS = 86_400_000;

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dayTime(value: string): number {
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(time) || isoDay(new Date(time)) !== value) {
    throw new Error("Choose a valid date range.");
  }
  return time;
}

export function reportingDay(now: Date, timeZone?: string): string {
  if (!timeZone) return teamDay(now);
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)!.value).join("-");
}

export function presetRange(preset: string, now = new Date(), timeZone?: string): { start: string; end: string } {
  const today = reportingDay(now, timeZone);
  if (preset === "week") {
    const start = currentTeamWeek(new Date(`${today}T12:00:00`));
    return { start, end: shiftTeamDay(start, 6) };
  }
  const end = preset === "yesterday" ? shiftTeamDay(today, -1) : today;
  const days = ["7", "14", "30", "60", "90"].includes(preset) ? Number(preset) : 1;
  return { start: shiftTeamDay(end, 1 - days), end };
}

export const WORKFOLIO_DATE_PRESETS = [["today", "Today"], ["yesterday", "Yesterday"], ["week", "Reporting week"], ["7", "7d"], ["30", "30d"], ["60", "60d"], ["90", "90d"]] as const;

export function splitDateRange(start: string, end: string): { start: string; end: string }[] {
  const first = dayTime(start);
  const last = dayTime(end);
  if (last < first) throw new Error("End date must be on or after start date.");
  if ((last - first) / DAY_MS + 1 > 92) throw new Error("Choose a date range of 92 days or fewer.");
  const ranges: { start: string; end: string }[] = [];
  for (let cursor = first; cursor <= last; cursor += 31 * DAY_MS) {
    ranges.push({ start: isoDay(new Date(cursor)), end: isoDay(new Date(Math.min(last, cursor + 30 * DAY_MS))) });
  }
  return ranges;
}

export function mergeSnapshots(responses: WorkfolioSnapshot[]): WorkfolioSnapshot {
  const employees: Record<string, WorkfolioEmployeeRecord> = {};
  const identityKeys = new Map<string, string>();
  const dates = new Map<string, { date: string }>();
  for (const response of responses) {
    for (const day of response.dates || []) dates.set(day.date, day);
    for (const [key, employee] of Object.entries(response.employees || {})) {
      const identity = employee.email?.trim().toLowerCase() || key;
      let targetKey = identityKeys.get(identity);
      if (!targetKey) {
        targetKey = key;
        if (employees[targetKey]) targetKey = `${key} (${identity})`;
        identityKeys.set(identity, targetKey);
        employees[targetKey] = { ...employee, days: [], appDays: {}, weeklyApps: [] };
      }
      const target = employees[targetKey];
      target.teams = employee.teams;
      const days = new Map(target.days.map(day => [day.date, day]));
      for (const day of employee.days || []) {
        const previous = days.get(day.date);
        days.set(day.date, previous ? {
          ...day,
          workMin: null, idleMin: null, clock_in_at: null, clock_out_at: null, data_status: "duplicate",
          issue: [...new Set([previous.issue, day.issue, "Duplicate daily record received."])]
            .filter(issue => issue && issue !== "—").join(" "),
        } : day);
      }
      target.days = [...days.values()].sort((left, right) => left.date.localeCompare(right.date));
      target.appDays = { ...target.appDays, ...employee.appDays };
      for (const day of target.days) if (day.data_status === "duplicate") {
        target.appDays[day.date] = { p: null, n: null, u: null, unclassified: null, apps: [], issues: ["Duplicate daily record received."] };
      }
      target.stats = undefined;
    }
  }
  return {
    ...responses[0], employees, dates: [...dates.values()].sort((left, right) => left.date.localeCompare(right.date)),
    requested_start: responses[0]?.requested_start,
    requested_end: responses.at(-1)?.requested_end,
    apps_notice: [...new Set(responses.map(response => response.apps_notice).filter(Boolean))].join(" ") || null,
    data_issues: [...new Set(responses.flatMap(response => response.data_issues || []))],
    teams: responses.at(-1)?.teams,
    team_status: responses.every(response => response.team_status === "available") ? "available" : "unavailable",
    team_notice: [...new Set(responses.map(response => response.team_notice).filter(Boolean))].join(" ") || null,
    ...mergeSourceFreshness(responses),
  };
}

export function metricsForEmployee(employee: WorkfolioEmployeeRecord): {
  tracked: number | null; idle: number | null; productive: number | null; unproductive: number | null;
  neutral: number | null; appTotal: number | null; partial: boolean; issues: string[];
} {
  const issues = new Set<string>();
  const days = new Map<string, WorkfolioDay>();
  for (const day of employee.days || []) {
    if (days.has(day.date)) {
      issues.add(`${day.date}: duplicate daily record; its totals are excluded.`);
      days.set(day.date, { ...day, workMin: null, idleMin: null, data_status: "duplicate" });
    } else days.set(day.date, day);
  }
  if (!days.size) issues.add("No daily tracking records available.");
  let tracked: number | null = null;
  let idle: number | null = null;
  let productive: number | null = null;
  let neutral: number | null = null;
  let unproductive: number | null = null;
  let partial = !days.size;
  const minutes = (value: unknown, date: string, label: string): number | null => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_440) {
      issues.add(`${date}: ${label} is missing or outside 0–24 hours.`);
      return null;
    }
    return value;
  };
  const sum = (current: number | null, value: number | null) => value === null ? current : (current ?? 0) + value;
  for (const [date, day] of days) {
    if (day.issue && !/^(—|-|none|n\/a)$/i.test(day.issue.trim())) issues.add(`${date}: ${day.issue}`);
    if (day.data_status === "duplicate" || day.data_status === "missing" || day.data_status === "invalid") {
      issues.add(`${date}: ${day.data_status} daily record; its totals are excluded.`);
      partial = true;
      continue;
    }
    const recordedApps = employee.appDays?.[date];
    if (!day.data_status && day.status === "Unsure" && day.workMin === 0 && [recordedApps?.p, recordedApps?.n, recordedApps?.u].every(value => value == null || value === 0)) {
      issues.add(`${date}: No tracked activity returned; schedule or tracking status is unknown.`);
      partial = true;
      continue;
    }
    const work = minutes(day.workMin, date, "tracked time");
    const dayIdle = minutes(day.idleMin, date, "idle time");
    if (work !== null && dayIdle !== null && dayIdle > work) {
      issues.add(`${date}: idle time exceeds tracked time; check source coverage or overlap.`);
    }
    tracked = sum(tracked, work);
    idle = sum(idle, dayIdle);
    if (work === null || dayIdle === null) partial = true;
    const apps = recordedApps;
    for (const issue of apps?.issues || []) issues.add(`${date}: ${issue}`);
    if (apps?.issues?.length) partial = true;
    let p = minutes(apps?.p, date, "productive time");
    let n = minutes(apps?.n, date, "neutral time");
    let u = minutes(apps?.u, date, "unproductive time");
    if (p !== null && n !== null && u !== null) {
      const total = p + n + u;
      // API rounds the three categories separately, so their sum may differ by one minute.
      if (total > 1_440) {
        issues.add(`${date}: classified app time exceeds 24 hours.`);
        p = n = u = null;
      } else if (work !== null && total > work + 1) {
        issues.add(`${date}: classified app time exceeds tracked time; check source coverage or overlap.`);
      }
    }
    if (p !== null && n !== null && u !== null) {
      productive = sum(productive, p);
      neutral = sum(neutral, n);
      unproductive = sum(unproductive, u);
    } else partial = true;
    for (const app of apps?.apps || []) if (minutes(app.durMin, date, `${app.app || "App"} duration`) === null) partial = true;
  }
  return {
    tracked, idle, productive, unproductive, neutral,
    appTotal: productive === null || neutral === null || unproductive === null ? null : productive + neutral + unproductive,
    partial, issues: [...issues],
  };
}

export function formatDuration(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return "—";
  const rounded = Math.round(minutes);
  return `${Math.floor(rounded / 60)}h ${String(rounded % 60).padStart(2, "0")}m`;
}

export function idleShareLabel(idle: number | null, tracked: number | null): string {
  return idle === null || tracked === null || !Number.isFinite(idle) || !Number.isFinite(tracked) || tracked <= 0 || idle < 0 || idle > tracked
    ? "Idle share unknown" : `${Math.round(idle / tracked * 100)}% of tracked time`;
}

export function appClassification(classification: string | null | undefined): "Productive" | "Unproductive" | "Neutral" | "Unclassified" {
  switch (classification?.trim().toLowerCase()) {
    case "productive": return "Productive";
    case "unproductive": return "Unproductive";
    case "neutral": return "Neutral";
    default: return "Unclassified";
  }
}
