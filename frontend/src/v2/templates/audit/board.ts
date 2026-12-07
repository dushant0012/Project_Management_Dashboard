/**
 * The Audit template's Board view, as plain functions (no React), so the grouping
 * and the saved look can be tested on their own.
 *
 * A Board has one column per value of "Group by": the audit status, where the fix
 * stands, the page's own group (e.g. Running / Paused for Ads), or the owner.
 * Every card is a row; what a card shows is chosen in Customize → Board.
 */
import type { FieldDef, FieldValue } from "../../types";

export type BoardGroupBy = "health" | "fix" | "group" | "owner";
export type BoardDensity = "compact" | "normal" | "roomy";

/** What the team saved in Customize → Board. Every field is optional; see BOARD_DEFAULTS. */
export interface BoardLook {
  groupBy?: BoardGroupBy;
  /** Field keys shown as the numbers on each card (at most MAX_NUMBERS). Empty = the first few number columns that are showing. */
  numbers?: string[];
  showImage?: boolean;
  showFindings?: boolean;
  showVerdict?: boolean;
  showOwner?: boolean;
  showFix?: boolean;
  /** Sub-rows (the ads inside a campaign) can be opened from the card. */
  showChildren?: boolean;
  /** Show the change against the previous period under each number. */
  showChange?: boolean;
  /** Leave out columns with no cards. */
  hideEmpty?: boolean;
  /** A coloured edge on the left of each card, by audit status. */
  edge?: boolean;
  density?: BoardDensity;
}

export const MAX_NUMBERS = 4;

export const BOARD_DEFAULTS: Required<Omit<BoardLook, "numbers">> & { numbers: string[] } = {
  groupBy: "health",
  numbers: [],
  showImage: true,
  showFindings: true,
  showVerdict: false,
  showOwner: true,
  showFix: true,
  showChildren: true,
  showChange: true,
  hideEmpty: false,
  edge: true,
  density: "normal",
};

/** The saved look with the defaults filled in. Unknown values fall back to the default. */
export function resolveBoardLook(saved?: BoardLook | null): typeof BOARD_DEFAULTS {
  const s = saved ?? {};
  const bool = (k: keyof typeof BOARD_DEFAULTS) => (typeof s[k as keyof BoardLook] === "boolean" ? (s[k as keyof BoardLook] as boolean) : (BOARD_DEFAULTS[k] as boolean));
  return {
    groupBy: (["health", "fix", "group", "owner"] as const).includes(s.groupBy as BoardGroupBy) ? (s.groupBy as BoardGroupBy) : BOARD_DEFAULTS.groupBy,
    numbers: Array.isArray(s.numbers) ? s.numbers.filter((k) => typeof k === "string").slice(0, MAX_NUMBERS) : [],
    showImage: bool("showImage"),
    showFindings: bool("showFindings"),
    showVerdict: bool("showVerdict"),
    showOwner: bool("showOwner"),
    showFix: bool("showFix"),
    showChildren: bool("showChildren"),
    showChange: bool("showChange"),
    hideEmpty: bool("hideEmpty"),
    edge: bool("edge"),
    density: (["compact", "normal", "roomy"] as const).includes(s.density as BoardDensity) ? (s.density as BoardDensity) : BOARD_DEFAULTS.density,
  };
}

/** Same colours as the Tasks board (see ui/OldBoard). Kept here so this file needs no React. */
export const COLOR = { red: "#e2445c", amber: "#fdab3d", green: "#00c875", blue: "#579bfc", purple: "#a25ddc", grey: "#c4c4c4", orange: "#ff7a45" } as const;

export type HealthKey = "problem" | "attention" | "good" | "idle";
export type FixKey = "open" | "doing" | "stuck" | "sent_back" | "review" | "fixed";

export const HEALTH_COLOR: Record<HealthKey, string> = { problem: COLOR.red, attention: COLOR.amber, good: COLOR.green, idle: COLOR.grey };
const FIX_ORDER: FixKey[] = ["stuck", "sent_back", "open", "doing", "review", "fixed"];
const FIX_COLOR: Record<FixKey, string> = { stuck: COLOR.red, sent_back: COLOR.orange, open: COLOR.blue, doing: COLOR.purple, review: COLOR.amber, fixed: COLOR.green };
const GROUP_COLORS = [COLOR.blue, COLOR.purple, COLOR.green, COLOR.amber, COLOR.red, COLOR.orange];

export interface BoardColumn<T> {
  key: string;
  label: string;
  color: string;
  items: T[];
  /** Owner columns accept a dropped card (it sets the owner). */
  drop: boolean;
}

interface BoardRowLike {
  id: string;
  group: string | null;
  meta?: { owner?: string } | null;
}

export interface ColumnOptions<T extends BoardRowLike> {
  groupBy: BoardGroupBy;
  healthOf: (row: T) => HealthKey;
  fixOf: (row: T) => FixKey | null;
  healthLabel: (h: HealthKey) => string;
  fixLabel: Record<FixKey, string>;
  /** The page's groups, in order, with their (possibly renamed) labels. */
  groups: { key: string; label: string }[];
  /** People who can own a row (so an empty owner column can still take a dropped card). */
  owners: string[];
  hideEmpty: boolean;
  /** Per-status colours chosen in Customize → Names & statuses. */
  healthColor?: Partial<Record<HealthKey, string>>;
}

/** The columns of a Board, in order, with each row in exactly one column. */
export function boardColumns<T extends BoardRowLike>(rows: T[], o: ColumnOptions<T>): BoardColumn<T>[] {
  let cols: BoardColumn<T>[] = [];
  if (o.groupBy === "health") {
    cols = (["problem", "attention", "good", "idle"] as HealthKey[]).map((h) => ({
      key: h, label: o.healthLabel(h), color: o.healthColor?.[h] || HEALTH_COLOR[h], drop: false, items: rows.filter((r) => o.healthOf(r) === h),
    }));
    // "No sends / no spend" only shows when something is idle (as before).
    cols = cols.filter((c) => c.key !== "idle" || c.items.length > 0);
  } else if (o.groupBy === "fix") {
    cols = [
      { key: "none", label: "No task yet", color: COLOR.grey, drop: false, items: rows.filter((r) => !o.fixOf(r)) },
      ...FIX_ORDER.map((k) => ({ key: k, label: o.fixLabel[k], color: FIX_COLOR[k], drop: false, items: rows.filter((r) => o.fixOf(r) === k) })),
    ];
  } else if (o.groupBy === "group") {
    const known = new Set(o.groups.map((g) => g.key));
    cols = o.groups.map((g, i) => ({ key: g.key, label: g.label, color: GROUP_COLORS[i % GROUP_COLORS.length], drop: false, items: rows.filter((r) => r.group === g.key) }));
    const other = rows.filter((r) => !r.group || !known.has(r.group));
    if (other.length) cols.push({ key: "_other", label: "Other", color: COLOR.grey, drop: false, items: other });
  } else {
    const present = [...new Set(rows.map((r) => r.meta?.owner || "").filter(Boolean))];
    const names = [...new Set([...o.owners, ...present])];
    cols = [
      { key: "", label: "Nobody yet", color: COLOR.grey, drop: true, items: rows.filter((r) => !r.meta?.owner) },
      ...names.map((n, i) => ({ key: n, label: n, color: GROUP_COLORS[i % GROUP_COLORS.length], drop: true, items: rows.filter((r) => r.meta?.owner === n) })),
    ];
  }
  return o.hideEmpty ? cols.filter((c) => c.items.length > 0) : cols;
}

const NUMERIC = new Set(["number", "percent", "currency"]);

/** The fields shown as numbers on a card: the ones chosen in Customize (that still exist), else the first few number columns that are showing. */
export function pickNumbers(fields: FieldDef[], visibility: Record<string, boolean>, chosen: string[], count = 3): FieldDef[] {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const picked = chosen.map((k) => byKey.get(k)).filter((f): f is FieldDef => Boolean(f) && f!.type !== "image" && f!.type !== "url").slice(0, MAX_NUMBERS);
  if (picked.length) return picked;
  return fields.filter((f) => NUMERIC.has(f.type) && visibility[f.key] !== false).slice(0, count);
}

/** Percent change against the previous period, or null when there's nothing to compare. */
export function changePct(now: FieldValue, prev: FieldValue): number | null {
  if (typeof now !== "number" || typeof prev !== "number" || prev === 0) return null;
  return ((now - prev) / Math.abs(prev)) * 100;
}

/** Copy the Board settings from one page's look to others, leaving everything else in their looks alone. */
export function applyBoardLook<L extends { board?: BoardLook }>(looks: Record<string, L | undefined>, board: BoardLook | undefined): Record<string, L> {
  const out: Record<string, L> = {};
  for (const [page, look] of Object.entries(looks)) {
    const next = { ...(look ?? {}) } as L;
    if (board) next.board = { ...board };
    else delete next.board;
    out[page] = next;
  }
  return out;
}
