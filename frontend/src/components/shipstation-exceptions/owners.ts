/* ── owner identity ────────────────────────────────────────────
 * One colour per person, used by both the queue's Owner column and the
 * popup's Assign-to control. It lives here rather than in either file so the
 * two cannot drift: Aiza is the same violet in the table as in the popup, and
 * a name added to the API's vocabulary is coloured in both places at once.
 *
 * The tone is derived from the name itself, not from its position in the list,
 * so it stays put when somebody is added to or removed from the vocabulary —
 * a colour that reshuffles when a colleague joins is worse than no colour.
 *
 * Every entry is at the 50/200/700 steps of a hue already used elsewhere in
 * this dashboard, which keeps it inside the company palette and clears WCAG AA
 * in light mode. Colour is never the only signal: the name is always written.
 */

export const UNASSIGNED = "Unassigned";

const TONES = [
  "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  "border-violet-200 bg-violet-50 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  "border-sky-200 bg-sky-50 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  "border-amber-200 bg-amber-50 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
  "border-teal-200 bg-teal-50 text-teal-700 ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10",
  "border-rose-200 bg-rose-50 text-rose-700 ring-rose-500/10 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10",
  "border-indigo-200 bg-indigo-50 text-indigo-700 ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-400 dark:ring-indigo-400/10",
];

/** The solid badge fill, in the same order as TONES. */
const BADGES = [
  "bg-emerald-600", "bg-violet-600", "bg-sky-600",
  "bg-amber-600", "bg-teal-600", "bg-rose-600", "bg-indigo-600",
];

const SLATE =
  "border-slate-200 bg-slate-50 text-slate-500 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:ring-white/5";

/** Stable, order-independent bucket for a name. */
function bucket(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % TONES.length;
}

export const isOwned = (name: string) => !!name && name !== UNASSIGNED;

/** Border/background/text classes for a name's chip. */
export function ownerTone(name: string): string {
  return isOwned(name) ? TONES[bucket(name)] : SLATE;
}

/** Solid fill for the initials badge. */
export function ownerBadge(name: string): string {
  return isOwned(name) ? BADGES[bucket(name)] : "bg-slate-400";
}

/** Initials for the badge. "CX Team" → "CX", "Carol" → "C" — the first letter
 *  of each word, capped at two, so every name in the vocabulary fits. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  return words.slice(0, 2).map(w => w[0]).join("").toUpperCase();
}
