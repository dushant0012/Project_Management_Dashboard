/**
 * Product Sync health rules: turns the Grok Dashboard Sync sheet (Action Queue, Run Log,
 * Issue Types, Ignore List, Settings) into a traffic light, health checks and a 4-column board.
 *
 * Ported from product-issues-dashboard.html `buildModel()`. The check names are what people type
 * on the sheet's Ignore List to snooze a check, so keep them word-for-word in step with the sheet.
 * Pure module (no React) so it runs under `node --test --experimental-strip-types`.
 */

export type Level = "RED" | "YELLOW" | "OK";
export type CheckStatus = Level | "SNOOZED";
export type Light = "RED" | "YELLOW" | "GREEN";

export interface SyncSettings {
  bot_days: number; human_days: number; temp_days: number; repeat_times: number; flag_red: number;
  flag_yellow: number; fail_count: number; expected_styles: number; recent_days: number;
}

export const DEFAULT_SETTINGS: SyncSettings = {
  bot_days: 8, human_days: 14, temp_days: 21, repeat_times: 3, flag_red: 10,
  flag_yellow: 3, fail_count: 1, expected_styles: 485, recent_days: 14,
};

type Text = string;
/** One Action Queue row as the API sends it (dates are naive ISO strings in the sheet's time zone). */
export interface RawIssue {
  id: Text; first: string | null; last: string | null; style: Text; channel: Text; field: Text; header: Text;
  type: Text; sev: Text; cell: Text; expected: Text; before: Text; after: Text; action: Text; fixedIn: Text;
  fixType: Text; status: Text; verified: Text; seen: number | null; days: number | null; prio: number | null;
  light: Text; conf: Text; owner: Text; link: Text; notes: Text;
}
export interface RawRun {
  id: Text; date: string | null; styles: number | null; cells: number | null; red: number | null; orange: number | null;
  yellow: number | null; newI: number | null; recurring: number | null; fixed: number | null; escalated: number | null;
  failed: number | null; cleared: number | null; health: number | null; sent: Text; notes: Text;
}
export interface RawIssueType { name: Text; field: Text; shows?: Text; fix?: Text; auto: Text; owner?: Text; confirmed: Text }
export interface RawIgnore { type: Text; value: Text; reason: Text; by: Text; added: string | null; expires: string | null; active: Text }

export interface ProductSyncPayload {
  queue: RawIssue[]; runs: RawRun[]; types: RawIssueType[]; ignore: RawIgnore[];
  settings: Partial<SyncSettings>; text_dates: number; sheet_url: string; fetched_at: string;
  cached?: boolean; stale?: boolean; error?: string;
}

export interface Issue extends Omit<RawIssue, "first" | "last" | "seen" | "light" | "prio"> {
  first: Date | null; last: Date | null; seen: number; light: Light; prio: number; age: number;
}
export interface Run extends Omit<RawRun, "date"> { date: Date | null }

export interface Check {
  id: string; name: string; level: Level; count: number; flagAt: number; status: CheckStatus;
  todo: string; unit: string; system: boolean; issues: Issue[];
}
export interface BoardCard {
  key: string; level: Level; title: string; tag?: string; age: string; what?: string; tags: string[];
  issue?: Issue; check?: Check;
}
export interface BoardColumn { title: string; hint: string; ok: string; cards: BoardCard[] }
export interface SyncModel {
  overall: Level;
  checks: Check[];
  nums: Array<[value: string, label: string]>;
  botLine: Array<[ok: boolean, text: string]>;
  columns: BoardColumn[];
  footer: {
    summary: string;
    channels: Array<{ name: string; red: number; yellow: number }>;
    types: Array<[type: string, open: number]>;
    trend: Array<{ date: Date | null; flags: number; fixed: number | null; escalated: number | null; health: number | null }>;
  };
}

export const CHANNELS = ["TDO - Shopify (Retail)", "WDO - Shopify", "KOS - Shopify", "IM - Shopify", "KOS - Faire", "IM - Faire"];
export const CHANNEL_SHORT: Record<string, string> = {
  "TDO - Shopify (Retail)": "TDO", "WDO - Shopify": "WDO", "KOS - Shopify": "KOS",
  "IM - Shopify": "IM", "KOS - Faire": "Faire KOS", "IM - Faire": "Faire IM",
};
export const shortChannel = (channel: string) => CHANNEL_SHORT[channel] || channel;
const NEEDS_YOU = ["Needs Human", "Can't Fix", "Open", "Re-opened"];
const DONE = ["Fixed - Permanent", "Closed"];
const HOUR = 3600e3;
const DAY = 24 * HOUR;

/** Naive ISO from the API → local Date (the sheet runs on Pacific time; the board only needs day precision). */
export function parseSheetDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}

export function ago(date: Date | null, now: Date): string {
  if (!date) return "never";
  const hours = (now.getTime() - date.getTime()) / HOUR;
  if (hours < 0) {
    const ahead = -hours;
    return ahead < 1 ? `in ${Math.round(ahead * 60)}m` : ahead < 48 ? `in ${Math.round(ahead)}h` : `in ${Math.round(ahead / 24)}d`;
  }
  return hours < 1 ? `${Math.max(0, Math.round(hours * 60))}m ago` : hours < 48 ? `${Math.round(hours)}h ago` : `${Math.round(hours / 24)}d ago`;
}

export interface SyncData {
  queue: RawIssue[]; runs: Run[]; types: RawIssueType[];
  ignore: Array<Omit<RawIgnore, "added" | "expires"> & { added: Date | null; expires: Date | null }>;
  settings: SyncSettings; textDates: number; now: Date;
}

export function toSyncData(payload: ProductSyncPayload, now = new Date()): SyncData {
  return {
    queue: payload.queue ?? [],
    runs: (payload.runs ?? []).map(r => ({ ...r, date: parseSheetDate(r.date) })),
    types: payload.types ?? [],
    ignore: (payload.ignore ?? []).map(r => ({ ...r, added: parseSheetDate(r.added), expires: parseSheetDate(r.expires) })),
    settings: { ...DEFAULT_SETTINGS, ...(payload.settings ?? {}) },
    textDates: payload.text_dates ?? 0,
    now,
  };
}

function runHealth(run: Run | undefined): number | null {
  if (!run) return null;
  if (run.health != null && run.health !== 0) return run.health;
  return run.cells ? 1 - ((run.red || 0) + (run.orange || 0) + (run.yellow || 0)) / run.cells : null;
}

export function buildModel(d: SyncData): SyncModel {
  const S = d.settings, now = d.now;
  const daysSince = (x: Date | null) => (x ? (now.getTime() - x.getTime()) / DAY : Infinity);

  const ignores = d.ignore.filter(r => r.active.toUpperCase() === "Y" && (!r.expires || r.expires >= now));
  const ignoredStyles = new Set(ignores.filter(r => r.type === "Style").map(r => r.value));
  const ignoredIds = new Set(ignores.filter(r => r.type === "Issue ID").map(r => r.value));
  const snoozed = (name: string) => ignores.some(r => r.type === "Health check" && r.value === name);

  const q: Issue[] = d.queue
    // the sheet template's example row is never real data
    .filter(i => !(i.id === "IMF-W47-0001" && /^Came back after last week's fix/.test(i.notes || "")))
    .filter(i => !ignoredStyles.has(i.style) && !ignoredIds.has(i.id))
    .map(i => {
      const first = parseSheetDate(i.first), last = parseSheetDate(i.last);
      const sheetLight = String(i.light).toUpperCase();
      const light: Light = sheetLight === "RED" || sheetLight === "YELLOW" || sheetLight === "GREEN" ? sheetLight
        : DONE.includes(i.status) ? "GREEN" : i.status === "Fixed - Temp" || i.sev === "Yellow" ? "YELLOW" : "RED";
      const age = i.days != null ? i.days : first ? Math.round(daysSince(first)) : 0;
      const seen = Math.max(i.seen || 1, 1);
      const prio = i.prio != null ? i.prio : light === "GREEN" ? 0
        : (i.sev === "Red" ? 100 : i.sev === "Orange" ? 70 : 40) + Math.min(age, 30) * 2 + (seen - 1) * 10 + (i.status === "Needs Human" ? 15 : 0);
      return { ...i, first, last, light, age, prio, seen };
    });
  const open = q.filter(i => i.light !== "GREEN");
  const runs = d.runs.filter(r => !/^example row$/i.test(r.notes || ""))
    .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
  const L = runs[runs.length - 1], P = runs[runs.length - 2];
  const latestHealth = runHealth(L), previousHealth = runHealth(P);
  const flagPct = latestHealth != null ? Math.round((1 - latestHealth) * 1000) / 10 : null;
  const typeNames = new Set(d.types.filter(t => t.field).map(t => t.name));

  const byPrio = (a: Issue, b: Issue) => b.prio - a.prio;
  const redOpen = open.filter(i => i.light === "RED").sort(byPrio);
  const yellowUntouched = open.filter(i => i.light === "YELLOW" && i.status !== "Fixed - Temp").sort(byPrio);
  const human = open.filter(i => i.status === "Needs Human" || i.status === "Can't Fix").sort(byPrio);
  const humanOld = human.filter(i => i.age > S.human_days);
  const temp = q.filter(i => i.status === "Fixed - Temp");
  const tempOld = temp.filter(i => i.age > S.temp_days).sort((a, b) => b.age - a.age);
  const unverified = temp.filter(i => i.verified !== "Yes" && daysSince(i.last) <= S.recent_days);
  const repeat = open.filter(i => i.seen >= S.repeat_times).sort((a, b) => b.seen - a.seen);
  const reopened = q.filter(i => i.status === "Re-opened");
  const unknown = open.filter(i => !typeNames.has(i.type) || /^Other Issue/.test(i.type));
  const missedStyles = L && L.styles != null ? Math.max(0, S.expected_styles - L.styles) : 0;

  const check = (id: string, name: string, level: Level, count: number, flagAt: number, op: ">" | ">=", todo: string,
    extra: { unit?: string; system?: boolean; issues?: Issue[] } = {}): Check => {
    const hit = op === ">" ? count > flagAt : count >= flagAt;
    return {
      id, name, level, count: Math.round(count * 10) / 10, flagAt, todo,
      status: snoozed(name) ? "SNOOZED" : hit ? level : "OK",
      unit: extra.unit ?? "", system: extra.system ?? false, issues: extra.issues ?? [],
    };
  };
  const checks: Check[] = [
    check("bot_silent", "Grokbot hasn't swept the board (days since last run)", "RED", L?.date ? daysSince(L.date) : 999, S.bot_days, ">",
      "The weekly routine runs Sunday night. Check it's switched on and that Grokbot can sign in to the dashboard.", { unit: "d", system: true }),
    check("red_open", "Red / orange flags still on the board", "RED", redOpen.length, 1, ">=",
      "Red or orange cells nobody has fixed yet. They're in 'Needs you'.", { issues: redOpen }),
    check("human_old", `Escalations waiting more than ${S.human_days} days`, "RED", humanOld.length, 1, ">=",
      "Grokbot handed these to a person and nobody has acted.", { issues: humanOld }),
    check("failed", "Fixes that failed on the last sweep", "RED", L ? L.failed || 0 : 0, S.fail_count, ">=",
      "The store refused the change. Rows with Status = Open have the error in Notes. Usually a sign-in or permissions problem.", { system: true }),
    check("incomplete", "Styles the last sweep didn't scan", "RED", missedStyles, 0, ">",
      `Expected ${S.expected_styles} styles. Grokbot stopped early or missed pages, so some issues may be missing.`, { unit: " styles", system: true }),
    check("flag_red", "Board cells flagged (% of cells checked)", "RED", flagPct ?? 0, S.flag_red, ">",
      "A big share of the board is yellow, orange or red. Look for one cause: a sync rule, a feed, a price rule.", { unit: "%", system: true }),
    check("yellow_open", "Yellow flags not yet fixed", "YELLOW", yellowUntouched.length, 1, ">=",
      "Yellow cells Grokbot couldn't or didn't fix.", { issues: yellowUntouched }),
    check("human", "Escalations waiting on a person", "YELLOW", human.length, 1, ">=",
      "Grokbot needs a decision: a price rule, photos, publishing a listing, or a new flag type.", { issues: human }),
    check("temp_old", `Temporary fixes older than ${S.temp_days} days`, "YELLOW", tempOld.length, 1, ">=",
      "Grokbot patched these. Fix the cause, then set Status = Fixed - Permanent.", { issues: tempOld }),
    check("unverified", "Fixes not confirmed on re-check", "YELLOW", unverified.length, 1, ">=",
      "Grokbot saved the change, but the cell wasn't green on the re-check yet.", { issues: unverified, system: true }),
    check("repeat", `Repeat offenders (flagged ${S.repeat_times}+ weeks)`, "YELLOW", repeat.length, 1, ">=",
      "The same cell keeps coming back. Something (a feed, an app, a sync rule) keeps overwriting the fix.", { issues: repeat, system: true }),
    check("reopened", "Issues that came back after being fixed", "YELLOW", reopened.length, 1, ">=",
      "Closed earlier, flagged again this week.", { issues: reopened, system: true }),
    check("flag_yellow", "Board cells flagged above the yellow limit (%)", "YELLOW", flagPct ?? 0, S.flag_yellow, ">",
      "More of the board is flagged than usual.", { unit: "%", system: true }),
    check("unknown", "Flag types without a standard fix", "YELLOW", new Set(unknown.map(i => i.cell + i.type)).size, 1, ">=",
      "New flag text. Fill in the standard fix on the Issue Types tab so Grokbot knows what to do next time.", { issues: unknown, system: true }),
    check("textdates", "Dates saved as text (Grokbot formatting mistake)", "YELLOW", d.textDates, 1, ">=",
      "Grokbot must write dates as YYYY-MM-DD with USER_ENTERED.", { system: true }),
  ];
  // the yellow flag-% check is redundant while the red one fires
  const flagYellow = checks.find(c => c.id === "flag_yellow")!;
  if (checks.find(c => c.id === "flag_red")!.status === "RED" && flagYellow.status === "YELLOW") flagYellow.status = "OK";
  const overall: Level = checks.some(c => c.status === "RED") ? "RED" : checks.some(c => c.status === "YELLOW") ? "YELLOW" : "OK";

  const issueCard = (prefix: string, i: Issue, level: Level, what: string, tags: string[], age = `${i.age}d`): BoardCard =>
    ({ key: `${prefix}:${i.id}`, level, title: i.style, tag: shortChannel(i.channel), age, what, tags: tags.filter(Boolean), issue: i });
  const lightLevel = (l: Light): Level => (l === "GREEN" ? "OK" : l);
  const capHint = (n: number, cap: number) => (n > cap ? ` (${cap} of ${n})` : "");

  const needsYou = open.filter(i => NEEDS_YOU.includes(i.status)).sort(byPrio);
  const permanent = temp.slice().sort((a, b) => b.age - a.age);
  const cleared = q.filter(i => DONE.includes(i.status) && daysSince(i.last) <= S.recent_days)
    .sort((a, b) => (b.last?.getTime() ?? 0) - (a.last?.getTime() ?? 0));
  const systemCards: BoardCard[] = checks.filter(c => c.system && (c.status === "RED" || c.status === "YELLOW")).map(c => ({
    key: `check:${c.id}`, level: c.status as Level, title: c.name, what: c.todo, tags: [], check: c,
    age: c.count >= 999 ? "never" : `${c.count}${c.unit}${c.unit ? "" : " found"}`,
  }));

  const channelNames = [...new Set(CHANNELS.concat(q.map(i => i.channel).filter(Boolean)))];
  const typeCounts = new Map<string, number>();
  open.forEach(i => typeCounts.set(i.type, (typeCounts.get(i.type) || 0) + 1));

  return {
    overall,
    checks,
    nums: [
      [String(redOpen.length), "red flags open"],
      [String(open.length - redOpen.length), "yellow / temp fixes"],
      [String(needsYou.length), "waiting on you"],
      [String(temp.length), "temporary fixes"],
      [latestHealth != null ? `${(latestHealth * 100).toFixed(1)}%` : "—",
        "board health" + (latestHealth != null && previousHealth != null
          ? ` (${latestHealth >= previousHealth ? "▲" : "▼"}${Math.abs((latestHealth - previousHealth) * 100).toFixed(1)})` : "")],
      [L && L.fixed != null ? String(L.fixed) : "—", "fixed last sweep"],
    ],
    botLine: [
      [Boolean(L?.date && daysSince(L.date) <= S.bot_days), `Grokbot swept ${L ? ago(L.date, now) : "never"}`],
      [Boolean(L && !missedStyles), L ? `${L.styles ?? "?"}/${S.expected_styles} styles scanned` : "No sweep logged"],
      [!(L && (L.failed || 0) >= S.fail_count), L ? `${L.failed || 0} failed fixes` : "—"],
    ],
    columns: [
      {
        title: "Needs you", ok: "Nothing waiting on a person",
        hint: `Not fixed by Grokbot (escalated, open or came back), highest priority first${capHint(needsYou.length, 25)}`,
        cards: needsYou.slice(0, 25).map(i => issueCard("need", i, lightLevel(i.light),
          i.cell && i.cell.replace(/^⚠\s*/, "") !== i.type ? `${i.type} · ${i.cell}` : i.type,
          [i.status, i.owner, i.seen > 1 ? `seen ${i.seen}×` : "", i.field])),
      },
      {
        title: "Make it permanent", ok: "No temporary fixes in place",
        hint: `Patched by Grokbot, oldest first. Fix the cause, then mark Fixed - Permanent${capHint(permanent.length, 25)}`,
        cards: permanent.slice(0, 25).map(i => issueCard("temp", i, i.age > S.temp_days || i.verified === "No" ? "RED" : "YELLOW",
          i.action || i.type, [i.type, i.verified === "Yes" ? "cleared ✓" : i.verified === "No" ? "still flagged" : "re-check pending", i.fixedIn])),
      },
      { title: "Fix the system", ok: "Grokbot and the board are healthy", hint: "Grokbot runs, failed fixes, repeat offenders, new flag types", cards: systemCards },
      {
        title: "Cleared recently", ok: "Nothing cleared recently",
        hint: `Fixed permanently or cleared, last ${S.recent_days} days, newest first${capHint(cleared.length, 15)}`,
        cards: cleared.slice(0, 15).map(i => issueCard("done", i, "OK",
          `${i.type} · ${i.status === "Closed" ? "cleared on board" : "fixed permanently"}`, [i.action, i.owner], ago(i.last, now).replace(" ago", ""))),
      },
    ],
    footer: {
      summary: `${open.length} open across ${channelNames.length} channels`,
      channels: channelNames.map(name => {
        const inChannel = open.filter(i => i.channel === name), red = inChannel.filter(i => i.light === "RED").length;
        return { name, red, yellow: inChannel.length - red };
      }),
      types: [...typeCounts.entries()].sort((a, b) => b[1] - a[1]),
      trend: runs.slice(-8).map(r => ({
        date: r.date, flags: (r.red || 0) + (r.orange || 0) + (r.yellow || 0), fixed: r.fixed, escalated: r.escalated, health: runHealth(r),
      })),
    },
  };
}
