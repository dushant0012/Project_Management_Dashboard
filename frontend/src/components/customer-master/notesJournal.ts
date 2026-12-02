/* ── Dated customer notes ──────────────────────────────────────
 * A customer's notes are stored as ONE text column (`manager_notes`,
 * `agent_notes`). People want a diary — "what did we say about this customer
 * today" — but a single textarea only ever holds a final state, so yesterday's
 * observation is silently overwritten by today's.
 *
 * This gives that column a shape without changing the schema or the API: the
 * text is a list of dated entries, newest first.
 *
 *     [2026-09-08]
 *     Called about the return.
 *
 *     [2026-09-05]
 *     Asked for a size exchange.
 *
 * Only TODAY's entry is editable; earlier days are history. That is the whole
 * point — a note about a phone call last week should not be quietly rewritten
 * a week later.
 *
 * Chosen over a new `customer_notes` table because the existing column already
 * carries years of notes for real customers. A migration would have to invent
 * dates for text that never had any; this reads that text as a single undated
 * entry and keeps it, which loses nothing.
 */

export type JournalEntry = {
  /** `YYYY-MM-DD`, or null for notes written before dating existed. */
  date: string | null;
  body: string;
};

const ENTRY_HEADING = /^\[(\d{4}-\d{2}-\d{2})\]\s*$/;
/* Legacy text needs a heading of its own once anything dated exists. Written
   back bare, it sits AFTER the last dated heading and the next parse folds it
   into that day's entry — so yesterday's note would silently absorb notes
   written years earlier, and a later edit would file the whole lot under
   today. Caught by a round-trip test, not in review. */
const UNDATED_HEADING = /^\[undated\]\s*$/i;

/** Today in the VIEWER's local timezone, which is the date they believe it is.
 *  `toISOString()` would be UTC and would file an evening note in India under
 *  tomorrow, or a late-night note in the US under yesterday. */
export function todayKey(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function parseJournal(raw: string | null | undefined): JournalEntry[] {
  const text = String(raw ?? "");
  if (!text.trim()) return [];

  const lines = text.split(/\r?\n/);
  const entries: JournalEntry[] = [];
  let current: JournalEntry | null = null;
  let preamble: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const match = ENTRY_HEADING.exec(trimmed);
    if (match) {
      if (current) entries.push({ ...current, body: current.body.trim() });
      current = { date: match[1], body: "" };
      continue;
    }
    if (UNDATED_HEADING.test(trimmed)) {
      if (current) entries.push({ ...current, body: current.body.trim() });
      current = { date: null, body: "" };
      continue;
    }
    if (current) current.body += (current.body ? "\n" : "") + line;
    else preamble.push(line);
  }
  if (current) entries.push({ ...current, body: current.body.trim() });

  /* Anything before the first heading is a legacy note. Kept as an undated
     entry rather than guessed at, and placed last so it reads as the oldest
     thing on the page. */
  const legacy = preamble.join("\n").trim();
  if (legacy) entries.push({ date: null, body: legacy });

  return entries.filter(entry => entry.body.trim().length > 0 || entry.date === todayKey());
}

export function serializeJournal(entries: JournalEntry[]): string {
  const dated = entries
    .filter(entry => entry.date && entry.body.trim())
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const undated = entries.filter(entry => !entry.date && entry.body.trim());

  const blocks = [
    ...dated.map(entry => `[${entry.date}]\n${entry.body.trim()}`),
    ...undated.map(entry => `[undated]\n${entry.body.trim()}`),
  ];
  return blocks.join("\n\n");
}

/** One specific day's text. `date` null means the legacy undated block. */
export function getEntry(raw: string | null | undefined, date: string | null): string {
  return parseJournal(raw).find(entry => entry.date === date)?.body ?? "";
}

/** Replace ONE day's entry, leaving every other day untouched.
 *  An empty body deletes that day rather than storing a blank heading. */
export function setEntry(raw: string | null | undefined, date: string | null, body: string): string {
  const entries = parseJournal(raw).filter(entry => entry.date !== date);
  if (body.trim()) entries.unshift({ date, body });
  return serializeJournal(entries);
}

export function getTodayEntry(raw: string | null | undefined): string {
  return getEntry(raw, todayKey());
}

export function setTodayEntry(raw: string | null | undefined, body: string): string {
  return setEntry(raw, todayKey(), body);
}

/** Every day that actually has something written, newest first — the index
 *  the picker lists. Without this the journal is write-only: you can add to
 *  today but have no way back to what you wrote yesterday. */
export function entryDates(raw: string | null | undefined): JournalEntry[] {
  return parseJournal(raw)
    .filter(entry => entry.body.trim())
    .sort((a, b) => {
      // The undated legacy block sorts last; it is older than any dated entry.
      if (!a.date) return 1;
      if (!b.date) return -1;
      return b.date.localeCompare(a.date);
    });
}

/** Earlier days only — kept for callers that just want the history. */
export function historyEntries(raw: string | null | undefined): JournalEntry[] {
  const today = todayKey();
  return entryDates(raw).filter(entry => entry.date !== today);
}

/** "Today" / "Yesterday" / "8 Sep 2026" — a date someone can read at a glance. */
export function formatEntryDate(date: string | null): string {
  if (!date) return "Earlier notes";
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  const days = Math.round((new Date(`${todayKey()}T00:00:00`).getTime() - parsed.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return parsed.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
