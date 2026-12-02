/* ── Reach-out timestamps, in the viewer's own timezone ────────────────────
 *
 * THE DEFECT THIS FIXES
 * `customer_reach_outs.occurred_at` was written as `${date}T${HH:mm}` taken
 * from the LOGGER's browser clock, stored with no zone marker, and rendered
 * back character for character — "in no timezone but its own", as the old
 * comment in `ReachOutsBodies` put it honestly.
 *
 * That is fine while everyone sits in one city. This dashboard does not: it is
 * open in the USA and in India, twelve and a half hours apart. A reach out
 * logged at 10:00 PM in Delhi was shown as 10:00 PM to a reader in Los Angeles
 * — an instant that never happened for them — and, far worse, it was filed
 * under the WRONG DAY. The reach-out filter, the "Reach Out" column and the
 * per-day dropdown all cut the day off the front of that string, so a whole
 * evening of India's work landed on tomorrow as far as the US was concerned,
 * and "Today" quietly missed it.
 *
 * THE FIX, IN ONE SENTENCE
 * A new stamp records the INSTANT (it carries its UTC offset); every reader
 * renders that instant in the zone the viewer is actually in.
 *
 * WHY THIS MODULE EXISTS AT ALL
 * Four places used to cut a day or a clock time out of that string by hand —
 * the log table, the log's own day summary, the page's `reachOutDays`, and the
 * SQL behind the list column. Four hand-rolled parsers are four chances to
 * disagree about what day a reach out happened on, which is precisely the bug.
 * There is one parser now and everything reads through it.
 *
 * THE STORED SHAPES, BOTH OF WHICH ARE VALID
 *   "2026-09-16T22:00+05:30"   written from 16 Sep on. An instant.
 *   "2026-09-16T22:00"         LEGACY, written before that. A wall clock.
 *
 * Legacy rows are shown EXACTLY as logged and bucketed on the day they were
 * written under. There is no offset recorded for them, so the zone they were
 * logged in is genuinely unknown — inventing one would shift years of history
 * by up to twelve and a half hours and silently rewrite what the team did on
 * which day. Showing them unconverted is the only honest option, and it is
 * also what every reader saw yesterday, so nothing moves under anyone.
 *
 * The stored timestamp and its offset stay unchanged. Ordering uses the instant;
 * a string comparison cannot correctly compare stamps with different offsets.
 */

/** Where the company is. The fallback, and nothing else.
 *
 *  Not a setting and not a list: this app is read in two places, India and the
 *  USA, and detection below covers both. This is only what to do when the
 *  browser cannot say where it is. */
const HOME_ZONE = "America/Los_Angeles";

/** The IANA zone the browser is in — "Asia/Kolkata", "America/Los_Angeles".
 *
 *  This is the auto-detection. It is the viewer's real, OS-level timezone,
 *  which is both more accurate and cheaper than geolocating their IP: a VPN,
 *  a corporate egress or a datacentre hop moves the IP and not the person,
 *  and an IP lookup is a network round trip on every render. Nothing to
 *  configure, and it is correct for the USA and for India alike.
 *
 *  WHEN IT CANNOT TELL, it falls back to the US office rather than to UTC.
 *  UTC is the neutral answer and it is the wrong one: nobody on this team sits
 *  in it, so a browser that fails to report its zone would show every reach out
 *  at a time no one recognises. The US is where the business runs and where
 *  the majority of readers are, so being wrong in that direction is at least
 *  wrong in a way somebody can work with.
 *
 *  Read once. It cannot change without the tab being reloaded. */
export const VIEWER_ZONE: string =
  (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || HOME_ZONE;
    } catch {
      /* Ancient or locked-down runtime. */
      return HOME_ZONE;
    }
  })();

const STAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** `+05:30` / `-07:00` for a moment, as that moment's actual offset — which is
 *  not a constant anywhere that observes daylight saving. Taken from the Date
 *  itself rather than a table, so a reach out logged in July and one logged in
 *  December each carry the offset that was really in force. */
export function offsetSuffix(d: Date): string {
  const minutes = -d.getTimezoneOffset();          // getTimezoneOffset is inverted
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The value to STORE for a reach out that happened at `d`.
 *
 *  `2026-09-16T22:00+05:30` — the logger's own wall clock, plus the offset that
 *  turns it into an instant. Built from the local parts rather than
 *  `toISOString()` on purpose: the team logs against a wall clock they can see,
 *  and the offset is what makes it portable, not a conversion to UTC that would
 *  make the stored string unreadable to anyone opening the database. */
export function toStoredStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${offsetSuffix(d)}`;
}

/** The same, but for a reach out being logged on a day the user PICKED with the
 *  date box, at the current clock time — which is what the log form does. */
export function toStoredStampOnDay(day: string, now: Date = new Date()): string {
  // Validate the picked day while preserving the existing timestamp/offset rule.
  const chosen = new Date(`${day}T${pad(now.getHours())}:${pad(now.getMinutes())}:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(chosen.getTime()) ||
      `${chosen.getFullYear()}-${pad(chosen.getMonth() + 1)}-${pad(chosen.getDate())}` !== day) {
    throw new Error("Pick a valid reach-out date");
  }
  return `${day}T${pad(now.getHours())}:${pad(now.getMinutes())}${offsetSuffix(now)}`;
}

/** The instant a stamp names, or null when it names no instant — a legacy
 *  wall-clock row, or a value that is not a stamp at all. */
export function stampInstant(occurredAt: string | null | undefined): Date | null {
  const m = STAMP.exec(String(occurredAt || ""));
  if (!m || !m[6]) return null;
  const parsed = new Date(String(occurredAt));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/* One formatter per shape, built once. `Intl.DateTimeFormat` is expensive
   enough to matter when a log table renders a few hundred cells. */
const partsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: VIEWER_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});


/** The calendar day a reach out falls on FOR THIS VIEWER, `YYYY-MM-DD`.
 *
 *  This is the function the whole filter rests on. Everything that asks "was
 *  this customer contacted between these two dates" must ask it, or a US reader
 *  and an Indian reader disagree about which day the same row belongs to.
 *
 *  A legacy row keeps the day it was written under (see the header). A value
 *  that is already a bare day — which is what `applyReachOutSummary` hands
 *  back, and what the pre-16-Sep server sent — is returned unchanged, so this
 *  is safe to run over a mixed list. */
export function viewerDay(occurredAt: string | null | undefined): string {
  const text = String(occurredAt || "").trim();
  if (!text) return "";
  const instant = stampInstant(text);
  if (!instant) return text.slice(0, 10);
  const p = Object.fromEntries(partsFmt.formatToParts(instant).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/* `viewerZoneLabel` lived here and is gone. It printed "IST" / "PDT" beside
   the clock, and took a locale fallback to do it, because no single locale
   spells both correctly. None of that is needed: the time is ALWAYS the
   reader's own, so naming the zone answers a question nobody was asking and
   put jargon in a column that should read as a plain date. The conversion is
   the feature; the label was decoration on top of it. */

export type DisplayStamp = {
  /** "Sep 16, 2026" */
  day: string;
  /** "10:00 PM", or "" when the value was not a stamp. */
  time: string;
  /** True when this was rendered in the viewer's zone rather than shown raw.
   *  Lets a caller mark the difference without re-parsing. */
  converted: boolean;
};

/** A stamp, ready to draw. Replaces the hand-rolled `splitStamp`. */
export function displayStamp(occurredAt: string | null | undefined): DisplayStamp {
  const text = String(occurredAt || "").trim();
  const instant = stampInstant(text);

  if (instant) {
    const p = Object.fromEntries(partsFmt.formatToParts(instant).map(part => [part.type, part.value]));
    const h = Number(p.hour);
    const suffix = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return {
      day: `${MONTHS[Number(p.month) - 1]} ${Number(p.day)}, ${p.year}`,
      time: `${h12}:${p.minute} ${suffix}`,
      converted: true,
    };
  }

  /* LEGACY, or not a stamp. Read the wall clock straight off the string —
     never through `new Date(...)`, which would apply the viewer's zone to a
     value that was never in UTC and move it by hours. */
  const m = STAMP.exec(text);
  if (!m) return { day: text || "-", time: "", converted: false };
  const [, y, mo, d, hh, mm] = m;
  const h = Number(hh);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return {
    day: `${MONTHS[Number(mo) - 1]} ${Number(d)}, ${y}`,
    time: `${h12}:${mm} ${suffix}`,
    converted: false,
  };
}

/** Every distinct day a list of stamps falls on, in THIS viewer's zone, newest
 *  first. The one place days are derived from stamps, so the list column, the
 *  day dropdown and the filter cannot bucket the same row differently. */
export function viewerDaysOf(stamps: Iterable<string | null | undefined>): string[] {
  const days = new Set<string>();
  for (const stamp of stamps) {
    const day = viewerDay(stamp);
    if (day) days.add(day);
  }
  return [...days].sort().reverse();
}

/** The most RECENT of a set of stamps, returned exactly as it was stored.
 *
 *  Not `[...stamps].sort().at(-1)`, which is what this replaced and which is
 *  wrong the moment two rows carry different offsets: "2026-09-16T22:00+05:30"
 *  sorts above "2026-09-16T21:00-07:00" and is thirteen and a half hours
 *  EARLIER than it. A team split between India and the USA hits that on any
 *  customer both of them have contacted.
 *
 *  Compared as instants where an instant is available, and by the string
 *  otherwise — a legacy row has no offset to compare, and its prefix is the
 *  only ordering it has ever had.
 *
 *  The STORED value comes back, not the Date: the caller has to hand it on to
 *  `displayStamp`, which still needs to know whether it was a legacy row. */
export function latestStamp(stamps: Iterable<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const stamp of stamps) {
    const text = String(stamp || "").trim();
    if (!text) continue;
    const instant = stampInstant(text);
    /* A legacy row is ranked by reading its wall clock AS IF it were the
       viewer's own, which is exactly how it is displayed and how
       `calendarDaysAgo` already treats it. Consistent beats clever here. */
    const ms = instant ? instant.getTime() : Date.parse(text);
    const rank = Number.isFinite(ms) ? ms : -Infinity;
    if (best === null || rank > bestMs || (rank === bestMs && text > best)) {
      best = text;
      bestMs = rank;
    }
  }
  return best;
}
