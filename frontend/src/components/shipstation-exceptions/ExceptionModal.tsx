import ProductErrorDetailModal from "../products/ProductErrorDetailModal";
import RecordTools from "../record-tools/RecordTools";
import { ChevronLeft, ChevronRight } from "lucide-react";
import ProductSelect from "../products/ProductSelect";
import { orderTools } from "../record-tools/model";
import { OrderRecordSurface } from "../orders/OrderRecordSurface";
import { useEffect, useRef, useState } from "react";
import { Plus, X, ExternalLink, ListChecks, CalendarClock, Check, CheckCircle2, ChevronDown, MessageSquare, Clock, AlertTriangle, Activity, Store, FileText, Stethoscope, UserRound, RotateCcw } from "lucide-react";
import { api } from "../../lib/api";
import type { ShipStationActivityEvent, ShipStationException, ShipStationWorkflowUpdate } from "../../lib/api";
import { initials, isOwned, ownerBadge, ownerTone } from "./owners";
import { ActionDestination } from "./NextAction";

/* ── the exception, in full ────────────────────────────────────
 * A centred popup: one order, given the middle of the screen. It carries the
 * reference build's sections in the reference build's order — what the sheet
 * says, then the sheet's own advice on its own band, then the four controls
 * this dashboard adds — and it is resizable from any edge or corner, so a long
 * diagnosis can be given room without leaving the record.
 *
 * Source facts remain separate from locally persisted owner, working status,
 * follow-up date, notes and audit history. Missing operational dates stay
 * explicitly unavailable; follow-up changes never replace shipping promises.
 *
 * The one link out is Shopify admin, built from the order number the sheet
 * already gives us — a deep link, not new data.
 */

const SHOPIFY_ADMIN = "https://admin.shopify.com/store";

/** Store code → Shopify admin handle.
 *
 *  These are the handles from the shop domains the backend actually holds in
 *  `store_credentials` (thedressoutlet / wholesaledressoutlet / discountdresses
 *  / immediateapparel), not guesses — an admin handle that does not exist gives
 *  a 404, which is worse than no link at all. IA is mapped to immediateapparel
 *  as the only remaining store on record; if the sheet ever carries a store
 *  code that is not listed here, `adminUrl` returns null and no link is shown
 *  rather than a broken one. */
const STORE_HANDLE: Record<string, string> = {
  TDO: "thedressoutlet",
  WDO: "wholesaledressoutlet",
  KOS: "discountdresses",
  IA: "immediateapparel",
  IM: "immediateapparel",
};

function adminUrl(store: string, orderNumber: string): string | null {
  const handle = STORE_HANDLE[(store || "").toUpperCase()];
  if (!handle || !orderNumber) return null;
  // Admin resolves a name search to the order, which is what we have — the
  // sheet carries the order *number*, not Shopify's internal id.
  return `${SHOPIFY_ADMIN}/${handle}/orders?query=${encodeURIComponent(orderNumber)}`;
}

// Shared field tones keep workflow and source facts visually distinct.
const LABEL_TONE = {
  issue:  "border-violet-200 bg-violet-50 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  cause:  "border-amber-200 bg-amber-50 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
  owner:  "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  date:   "border-sky-200 bg-sky-50 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  status: "border-indigo-200 bg-indigo-50 text-indigo-700 ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-400 dark:ring-indigo-400/10",
  note:   "border-slate-200 bg-slate-100 text-slate-600 ring-slate-500/10 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
} as const;

type LabelTone = keyof typeof LABEL_TONE;

/* A raised plate: hairline border, inset top highlight, a soft drop shadow —
   enough relief to read as a physical tab on the field, not so much that six
   of them turn the column into a toolbar. */
const LABEL_PLATE =
  "flex w-fit items-center gap-1.5 rounded-md border px-2.5 py-[5px] text-[11px] font-bold uppercase " +
  "tracking-[0.07em] leading-none ring-1 ring-inset " +
  "shadow-[0_1px_1px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.75)] " +
  "dark:shadow-[0_1px_1px_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.06)]";

/** A read-only field: the label plate, then its value. */
function Field({ label, tone, icon: Icon, children }: {
  label: string; tone: LabelTone; icon: typeof Clock; children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className={`mb-2.5 ${LABEL_PLATE} ${LABEL_TONE[tone]}`}>
        <Icon size={12} aria-hidden className="opacity-75" />
        {label}
      </p>
      {children}
    </div>
  );
}

/** The same plate, as a real `<label>` bound to a control. */
function Label({ children, htmlFor, tone, icon: Icon }: {
  children: React.ReactNode; htmlFor?: string; tone: LabelTone; icon: typeof Clock;
}) {
  return (
    <label htmlFor={htmlFor} className={`mb-2 ${LABEL_PLATE} ${LABEL_TONE[tone]}`}>
      <Icon size={12} aria-hidden className="opacity-75" />
      {children}
    </label>
  );
}

/** A date the way a person writes one: "10 Sep". The year is only shown when
 *  it is not the current one, because on a follow-up date it is noise 11
 *  months of the year. Anything unparseable is returned untouched — the sheet
 *  is the source, and inventing a format for a value we cannot read would be
 *  worse than showing it raw. */
function niceDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  const base = d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return d.getFullYear() === new Date().getFullYear()
    ? base
    : `${base} ${d.getFullYear()}`;
}

/** A status chip. Rectangular, like every other label in this dialog — the
 *  radius hierarchy permits `rounded-full` for status chips, but mixing round
 *  chips above with rectangular label plates below made the header and the
 *  body read as two different designs. One rectangle vocabulary throughout.
 *  Tones match the sheet's own column tones, so a chip here and a heading in
 *  the table behind it mean the same thing. */
const CHIP_TONE = {
  risk:  "border-red-200 bg-red-50 text-red-700 ring-red-500/10 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400 dark:ring-red-400/10",
  date:  "border-sky-200 bg-sky-50 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  slate: "border-slate-200 bg-slate-50 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
} as const;

function Chip({ tone, icon: Icon, mono = false, children }: {
  tone: keyof typeof CHIP_TONE; icon: typeof Clock; mono?: boolean; children: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-[5px] text-[11.5px] font-semibold leading-none ring-1 ring-inset shadow-[0_1px_1px_rgba(15,23,42,0.05),inset_0_1px_0_rgba(255,255,255,0.7)] dark:shadow-[0_1px_1px_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.06)] ${CHIP_TONE[tone]} ${mono ? "font-mono tabular-nums" : ""}`}
    >
      <Icon size={12} aria-hidden className="opacity-70" />
      {children}
    </span>
  );
}

const CONTROL =
  "h-[38px] w-full rounded-md border border-slate-300 bg-white px-3 text-[12.5px] text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] transition-colors duration-150 hover:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text dark:shadow-none";

/* The two vocabulary selects. Glass: a translucent tinted plate over a blur,
   with an inner highlight along the top edge so it reads as a raised surface
   rather than a painted rectangle. The tint is the app's own accent, kept
   faint — this is a control, not a call to action. Radius stays `rounded-md`
   per the radius hierarchy, and the colour is never the only signal: the
   label above still names the field. */
/* ── button skins ──────────────────────────────────────────────
 * Light tinted plates with dark text, never a dark fill with light text.
 * That is a correctness decision, not a taste one: the filled primary went
 * invisible twice here, both times because a light label inherited a dark
 * colour. A dark label on a pale tint cannot fail that way — the worst case is
 * a button that looks plain, not one that looks empty.
 *
 * One hue per action, each carrying its meaning: violet hands the row to
 * somebody, amber saves pending edits, emerald closes the exception. All at
 * the 50/200/700 steps, which clears WCAG AA in light mode and has a declared
 * dark-theme counterpart. Colour is never the only signal — every button has
 * both an icon and a word.
 */
const BTN_BASE =
  "inline-flex h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-md border px-3.5 " +
  "text-[12.5px] font-semibold ring-1 ring-inset shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] " +
  "transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 " +
  "disabled:cursor-not-allowed disabled:opacity-45 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";

const BTN_VIOLET = `${BTN_BASE} border-violet-200 bg-violet-50 !text-violet-800 ring-violet-500/10 hover:bg-violet-100 hover:border-violet-300 dark:border-violet-500/40 dark:bg-violet-500/15 dark:!text-violet-300 dark:ring-violet-400/10 dark:hover:bg-violet-500/25`;

const BTN_AMBER = `${BTN_BASE} border-amber-200 bg-amber-50 !text-amber-800 ring-amber-500/10 hover:bg-amber-100 hover:border-amber-300 dark:border-amber-500/40 dark:bg-amber-500/15 dark:!text-amber-300 dark:ring-amber-400/10 dark:hover:bg-amber-500/25`;

/* The primary reads as primary through weight and a heavier border, not
   through a dark fill. */
const BTN_EMERALD = `${BTN_BASE} !px-4 border-emerald-300 bg-emerald-50 !font-bold !text-emerald-800 ring-emerald-500/15 hover:bg-emerald-100 hover:border-emerald-400 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:!text-emerald-300 dark:ring-emerald-400/15 dark:hover:bg-emerald-500/25`;

const SELECT_BASE =
  "h-[38px] w-full cursor-pointer appearance-none rounded-md border pr-9 text-[12.5px] font-semibold " +
  "ring-1 ring-inset shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] transition-colors duration-150 " +
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed " +
  "disabled:opacity-60 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";

const GLASS_SELECT =
  "h-[38px] w-full cursor-pointer appearance-none rounded-md border border-slate-300 bg-gradient-to-b from-white to-slate-100/70 px-3 pr-9 text-[12.5px] font-semibold text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] transition-colors duration-150 hover:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-dark-border2 dark:from-dark-bg2 dark:to-dark-bg3 dark:text-dark-text dark:shadow-[0_1px_2px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.07)]";

function eventDate(value: string): string {
  if (!value) return "Not available";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return niceDate(value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}

const HISTORY_FIELDS: Record<string, string> = {
  assignee: "Owner", stage: "Working status", due_date: "Follow-up date", note: "Internal note",
  status: "Source status", resolution_reason: "Resolution reason",
};

function ActivityHistory({ row, revision }: { row: ShipStationException; revision: number }) {
  const [events, setEvents] = useState<ShipStationActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api.getShipStationHistory(row.order_number, row.store)
      .then(result => { if (active) setEvents(result.events); })
      .catch(() => { if (active) setError("Activity could not be loaded."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [row.order_number, row.store, revision, retry]);

  return (
    <section aria-labelledby="sse-activity-title" className="border-t border-dark-border bg-dark-bg2 px-6 py-5">
      <h3 id="sse-activity-title" className="mb-3 flex items-center gap-2 text-sm font-semibold text-dark-text">
        <Activity size={15} aria-hidden /> Activity history
      </h3>
      {loading ? <p role="status" className="text-xs text-dark-text2">Loading activity…</p> : error ? (
        <div role="alert" className="flex items-center gap-3 text-xs text-dark-text2">
          {error}
          <button type="button" onClick={() => setRetry(value => value + 1)} className="cursor-pointer rounded-md border border-dark-border2 px-3 py-2 font-semibold text-dark-accent transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-dark-accent">Retry</button>
        </div>
      ) : events.length === 0 ? (
        <p className="text-xs text-dark-text2">No recorded activity yet. Earlier changes may predate activity tracking.</p>
      ) : (
        <ol className="divide-y divide-dark-border">
          {events.map(event => (
            <li key={event.id} className="py-3 first:pt-0">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-dark-text">{event.action.replace(/_/g, " ")}</span>
                <time dateTime={event.created_at} className="text-dark-text2">{eventDate(event.created_at)}</time>
              </div>
              <p className="mt-1 text-xs text-dark-text2">{event.actor || "Source reconciliation"}</p>
              <dl className="mt-2 space-y-1.5 text-xs">
                {Object.entries(event.changes).map(([field, change]) => (
                  <div key={field} className="grid gap-1 sm:grid-cols-[130px_minmax(0,1fr)]">
                    <dt className="font-medium text-dark-text2">{HISTORY_FIELDS[field] || field.replace(/_/g, " ")}</dt>
                    <dd className="whitespace-pre-wrap break-words text-dark-text">
                      <span className="text-dark-text2">{change.before || "Not set"}</span> → {change.after || "Cleared"}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default function ExceptionModal({ row, people, stages, canEdit = false, onSaved, onClose, embedded = false, selectedTab, onTabChange, position = 1, total = 1, onPrevious, onNext }: {
  row: ShipStationException;
  selectedTab?: string; onTabChange?: (tab: string) => void; position?: number; total?: number; onPrevious?: () => void; onNext?: () => void;
  embedded?: boolean;
  /** Owner vocabulary, straight from the API. Never hardcoded here. */
  people: string[];
  /** Working-status vocabulary, straight from the API. */
  stages: string[];
  canEdit?: boolean;
  onSaved: (patch: Partial<ShipStationException> & { order_number: string }) => void;
  onClose: () => void;
}) {

  /* The editable workflow state, seeded from the row and kept locally while
     the drawer is open. Re-seeded when a different order opens in it. */
  const [assignee, setAssignee] = useState(row.assignee || "Unassigned");
  const [stage, setStage] = useState(row.stage || "New");
  const [due, setDue] = useState(row.due_date || "");
  const [note, setNote] = useState(row.note || "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const mayEdit = canEdit && Boolean(row.store);
  const savedDraft = useRef({ assignee: row.assignee || "Unassigned", stage: row.stage || "New", due: row.due_date || "", note: row.note || "" });

  /* Re-seed only when a DIFFERENT order is opened.
     This previously watched every field of `row` as well — and since a
     successful save merges the result back into the open row, the save itself
     retriggered this effect, which called `setSaved(false)` and wiped the
     confirmation the instant it appeared. The record had saved; the popup just
     denied it. Local edit state belongs to the open order, so the order number
     is the only correct dependency. */
  useEffect(() => {
    savedDraft.current = { assignee: row.assignee || "Unassigned", stage: row.stage || "New", due: row.due_date || "", note: row.note || "" };
    setAssignee(row.assignee || "Unassigned");
    setStage(row.stage || "New");
    setDue(row.due_date || "");
    setNote(row.note || "");
    setSaved(false); setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id, row.store, row.order_number]);

  const dirty =
    assignee !== savedDraft.current.assignee ||
    stage !== savedDraft.current.stage ||
    due !== savedDraft.current.due ||
    note !== savedDraft.current.note;

  // Warm polling can update another operator's work. Refresh an untouched
  // form, but preserve a draft and send only the fields its author changed.
  useEffect(() => {
    if (dirty) return;
    const next = { assignee: row.assignee || "Unassigned", stage: row.stage || "New", due: row.due_date || "", note: row.note || "" };
    savedDraft.current = next;
    setAssignee(next.assignee); setStage(next.stage); setDue(next.due); setNote(next.note);
  }, [dirty, row.assignee, row.stage, row.due_date, row.note]);

  /** One dated line, appended rather than replacing what is already noted. */
  function stamp(line: string, existing: string): string {
    const today = new Date().toISOString().slice(0, 10);
    return existing ? `${existing}\n${today} — ${line}` : `${today} — ${line}`;
  }

  async function queueCx() {
    const currentNote = note === savedDraft.current.note ? row.note || "" : note;
    const nextNote = stamp("Assigned to CX Team for follow-up.", currentNote);
    setAssignee("CX Team");
    setStage("In Progress");
    setNote(nextNote);
    await save("In Progress", { assignee: "CX Team", note: nextNote });
  }

  async function save(nextStage?: string, override?: { assignee?: string; note?: string }) {
    setSaving(true); setError(""); setSaved(false);
    try {
      const before = savedDraft.current;
      const nextOwner = override?.assignee ?? assignee;
      const nextNote = override?.note ?? note;
      const changes: ShipStationWorkflowUpdate = { store: row.store };
      if (nextOwner !== before.assignee) changes.assignee = nextOwner;
      if (nextStage !== undefined || stage !== before.stage) changes.stage = nextStage ?? stage;
      if (due !== before.due) changes.due_date = due;
      if (nextNote !== before.note) changes.note = nextNote;
      if (Object.keys(changes).length === 1) return;
      const r = await api.setShipStationAssignment(row.order_number, changes);
      savedDraft.current = { assignee: r.assignee, stage: r.stage, due: r.due_date, note: r.note };
      onSaved({
        id: r.id,
        store: r.store,
        order_number: row.order_number,
        assignee: r.assignee, stage: r.stage,
        due_date: r.due_date, note: r.note,
        assigned_at: r.updated_at, assigned_by: r.updated_by,
      });
      setAssignee(r.assignee);
      setStage(r.stage);
      setNote(r.note);
      setDue(r.due_date);
      setHistoryRevision(value => value + 1);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not save. Check the connection and try again.");
    } finally { setSaving(false); }
  }

  const href = adminUrl(row.store, row.order_number);
  const isP1 = row.priority_label === "Critical";
  const resolved = stage === "Resolved";

  const recordBody = <>
    <div className="mb-4 flex flex-wrap gap-2"><Chip tone={isP1 ? "risk" : "slate"} icon={AlertTriangle}>{row.priority_label || row.priority}</Chip><Chip tone="slate" icon={Activity}>{row.status}</Chip><Chip tone="date" icon={Clock}>{row.time_pending ? `${row.time_pending} pending` : "Age unavailable"}</Chip></div>
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.05fr_1fr]">

            {/* ── from the sheet ── */}
            <section className="rounded-xl border border-dark-border bg-dark-bg2 p-5">
              <div className="space-y-5">
                <Field label="Issue" tone="issue" icon={FileText}>
                  <p className="text-[15px] font-bold leading-snug text-slate-900 dark:text-dark-text">
                    {row.issue_type || "—"}
                  </p>
                </Field>

                <Field label="Why it was flagged" tone="cause" icon={Stethoscope}>
                  <p className="text-[12.5px] leading-relaxed text-slate-700 dark:text-dark-text2">
                    {row.root_cause || "—"}
                  </p>
                </Field>

                {/* The sheet's own advice, on its own card — it is the one
                    thing here somebody acts on, so it is the one thing that
                    gets a surface of its own. */}
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3.5 ring-1 ring-inset ring-amber-500/10 dark:border-amber-500/30 dark:bg-amber-500/[0.08] dark:ring-amber-400/10">
                  <p className="mb-1.5 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.09em] text-amber-700 dark:text-amber-400">
                    <ListChecks size={12} aria-hidden />
                    Recommended next move
                  </p>
                  <p className="text-[12.5px] leading-relaxed text-slate-800 dark:text-dark-text2">
                    {row.next_action || "Review exception"}
                  </p>
                  {row.suggested_action && <p className="mt-1.5 text-xs leading-relaxed text-dark-text2">{row.suggested_action}</p>}
                  <ActionDestination row={row} showLabel className="mt-3 bg-dark-bg2" />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Shipping deadline" tone="date" icon={CalendarClock}>
                    <p className="text-xs text-dark-text">{eventDate(row.shipping_deadline)}</p>
                  </Field>
                  <Field label="Last actual event" tone="date" icon={Activity}>
                    <p className="text-xs text-dark-text">{row.last_event || "—"}</p>
                    {row.last_event_at && <p className="mt-1 text-xs text-dark-text2">{eventDate(row.last_event_at)}</p>}
                  </Field>
                </div>

                <dl className="grid gap-x-5 gap-y-3 text-xs sm:grid-cols-2">
                  {([
                    ["SKU", row.sku], ["Tracking", row.tracking_number],
                    ["Carrier", [row.carrier, row.service].filter(Boolean).join(" · ")],
                    ["Inventory", row.inventory], ["Customer promise", row.customer_promise],
                    ["Event date", row.customer_event_date ? eventDate(row.customer_event_date) : ""],
                    ["Expected delivery", row.expected_delivery_date ? eventDate(row.expected_delivery_date) : ""],
                    ["Delivered on", row.actual_delivery_date ? eventDate(row.actual_delivery_date) : ""],
                  ] as [string, string | undefined | null][]).filter(([, value]) => value).map(([label, value]) => (
                    <div key={label} className="min-w-0">
                      <dt className="font-medium text-dark-text2">{label}</dt>
                      <dd className={`mt-1 break-words text-dark-text ${label === "SKU" || label === "Tracking" ? "font-mono" : ""}`}>{value}</dd>
                    </div>
                  ))}
                </dl>

                {row.review_reasons.length > 0 && (
                  <div className="rounded-md border border-dark-border2 bg-dark-bg3 p-3 text-xs text-dark-text2">
                    <p className="mb-1 font-semibold text-dark-text">Data to verify</p>
                    <ul className="list-disc space-y-1 pl-4">{row.review_reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
                  </div>
                )}
                {row.resolution_reason && <p className="text-xs text-dark-text2"><span className="font-semibold text-dark-text">Resolution: </span>{row.resolution_reason}</p>}

              </div>
            </section>

            {/* ── what this dashboard adds ── */}
            <section className="rounded-xl border border-dark-border bg-dark-bg2 p-5">
              <div className="space-y-4">
                <div>
                  <Label htmlFor="sse-assign" tone="owner" icon={UserRound}>Assign to</Label>
                  <div className="relative">
                    {isOwned(assignee) && (
                      <span
                        aria-hidden
                        className={`pointer-events-none absolute left-2.5 top-1/2 z-10 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-[4px] text-[9px] font-bold leading-none text-white ${ownerBadge(assignee)}`}
                      >
                        {initials(assignee)}
                      </span>
                    )}
                    <ProductSelect
                      id="sse-assign"
                      className={`${SELECT_BASE} ${isOwned(assignee) ? "pl-9" : "pl-3"} ${ownerTone(assignee)}`}
                      value={assignee}
                      aria-label="Exception owner"
                      disabled={!mayEdit || saving}
                      onChange={e => setAssignee(e.target.value)}
                    >
                      {assignee && !people.includes(assignee) && <option value={assignee} disabled>{assignee} (current)</option>}
                      {people.map(p => <option key={p} value={p}>{p}</option>)}
                    </ProductSelect>
                  </div>
                </div>

                <div>
                  <Label htmlFor="sse-stage" tone="status" icon={Activity}>Working status</Label>
                  <div className="relative">
                    <ProductSelect
                      id="sse-stage"
                      className={GLASS_SELECT}
                      value={stage}
                      aria-label="Working status"
                      disabled={!mayEdit || saving}
                      onChange={e => setStage(e.target.value)}
                    >
                      {stages.map(s => <option key={s} value={s}>{s}</option>)}
                    </ProductSelect>
                  </div>
                </div>

                <div>
                  <Label htmlFor="sse-due" tone="date" icon={CalendarClock}>Follow-up date</Label>
                  {/* One date, not two. The native control paints its own
                      `dd-mm-yyyy` and that text cannot be reformatted, so a
                      readable echo beside it simply showed the same day twice.
                      Instead the native text is hidden once a value is set
                      (`::-webkit-datetime-edit`, and `color: transparent` for
                      the engines that ignore it) and the formatted value is
                      painted over it. The input itself is untouched — its
                      calendar button, keyboard behaviour and accessible value
                      all still work, and the overlay is `pointer-events-none`
                      so every click reaches the control underneath.

                      With no value set the native placeholder is left alone:
                      an empty field should look like the one the browser and
                      the rest of the app already use. */}
                  <div className="relative">
                    <input
                      id="sse-due"
                      type="date"
                      className={`${CONTROL} ${due ? "text-transparent [&::-webkit-datetime-edit]:opacity-0" : ""}`}
                      value={due}
                      disabled={!mayEdit || saving}
                      onChange={e => setDue(e.target.value)}
                    />
                    {due && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute left-3 top-1/2 z-10 inline-flex -translate-y-1/2 items-center gap-1.5 text-[12.5px] font-semibold text-sky-700 dark:text-sky-300"
                      >
                        <CalendarClock size={12} />
                        {niceDate(due)}
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <Label htmlFor="sse-note" tone="note" icon={MessageSquare}>Internal action note</Label>
                  <textarea
                    id="sse-note"
                    rows={5}
                    maxLength={2000}
                    className={`${CONTROL} h-auto resize-y py-2 leading-relaxed`}
                    placeholder="What happened, what is next, or what is blocking this?"
                    value={note}
                    disabled={!mayEdit || saving}
                    onChange={e => setNote(e.target.value)}
                  />
                  <p className="mt-1 text-right text-[10.5px] tabular-nums text-dark-text2">
                    {note.length}/2000
                  </p>
                </div>

                <Field label="Last workflow update" tone="owner" icon={UserRound}>
                  <span className="block pt-0.5 text-[12.5px] text-slate-700 dark:text-dark-text2">
                    {row.assigned_by
                      ? `${row.assigned_by}${row.assigned_at ? ` · ${niceDate(row.assigned_at.slice(0, 10))}` : ""}`
                      : "Not set from this dashboard yet"}
                  </span>
                </Field>
              </div>
            </section>
          </div>
          {row.store ? <ActivityHistory row={row} revision={historyRevision} /> : (
            <p className="border-t border-dark-border bg-dark-bg2 px-6 py-5 text-xs text-dark-text2">Verify this order’s store before assigning work or opening its activity history.</p>
          )}
        </div>

        {/* ── footer ──
            Three actions, one row, sized by importance: two neutral plates and
            one filled primary. Every label carries an explicit text colour —
            inheriting it is what once left the primary dark-on-dark and
            invisible. Nothing here is translucent: a footer you can see the
            record through is a footer you cannot read. */}
        <footer className="shrink-0 border-t border-slate-200 bg-white px-6 py-3.5 dark:border-dark-border dark:bg-dark-bg2">
          {error && (
            <p className="mb-2.5 inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11.5px] font-semibold text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">
              <AlertTriangle size={12} aria-hidden />
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Status and the way out, kept left — neither is an action on the
                record, so neither belongs among the buttons. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {saved && !dirty && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-[5px] text-[11px] font-semibold leading-none text-emerald-700 ring-1 ring-inset ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10">
                  <Check size={11} aria-hidden /> Saved
                </span>
              )}
              {dirty && !saving && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-[5px] text-[11px] font-semibold leading-none text-amber-700 ring-1 ring-inset ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-400 dark:ring-amber-400/10">
                  Unsaved changes
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={queueCx}
                disabled={!mayEdit || saving}
                title="Hand this to the CX Team, move it to In Progress, and date the note"
                className={BTN_VIOLET}
              >
                <MessageSquare size={14} aria-hidden />
                Assign to CX
              </button>

              <button
                type="button"
                onClick={() => save()}
                disabled={!mayEdit || saving || !dirty}
                className={BTN_AMBER}
               aria-busy={saving}>
                {<CalendarClock size={14} aria-hidden />}
                 {saving ? "Saving…" : "Save changes"} </button>

              <button
                type="button"
                onClick={() => save("Resolved")}
                disabled={!mayEdit || saving || resolved}
                className={BTN_EMERALD}
               aria-busy={saving}>
                {<CheckCircle2 size={15} aria-hidden />}
                {resolved ? "Resolved" : "Resolve order exceptions"}
              {saving && <span className="sr-only">Working…</span>}</button>
            </div>
          </div>

        </footer>
  </>;
  const tools = orderTools("action-queue", row.order_number, row.store, [row]);
  const shopifyAction = href ? <a href={href} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap !py-0"><ExternalLink size={14} />Shopify</a> : undefined;
  if (embedded) return <OrderRecordSurface embedded label="Action Queue" tools={tools} title={`Order ${row.order_number}`} subtitle={row.store} onClose={onClose} headerExtra={shopifyAction}>{recordBody}</OrderRecordSurface>;
  return <ProductErrorDetailModal issueKey={JSON.stringify(["shipstation-exception", row.store, row.order_number])} title={`Order ${row.order_number.startsWith("#") ? row.order_number : `#${row.order_number}`}`} content="" contextLabel="Action Queue" canEdit={canEdit} onClose={onClose}
    footerContent={<span className="text-xs text-dark-text3">Use Save changes to update the owner, working status, follow-up, or notes.</span>} layoutKey="shipstationExceptions.modalSections.v2" sizeStorageKey="tdo.shipstationExceptions.dialogSize.v2" variant="task" selectedTab={selectedTab} onSelectedTabChange={onTabChange} badge={shopifyAction}
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous exception" title={dirty ? "Save changes before moving to another order" : "Previous exception"} disabled={!onPrevious || dirty || saving} onClick={onPrevious} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="min-w-8 border-x border-dark-border px-2 text-center text-[11px] text-dark-text3" title={`${position} of ${total}`}>{position}</span><button type="button" aria-label="Next exception" title={dirty ? "Save changes before moving to another order" : "Next exception"} disabled={!onNext || dirty || saving} onClick={onNext} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>}
    extraTabs={[{ key: "overview", label: "Overview", icon: <FileText size={14} /> }]}
    trailingTabs={[{ key: "tools", label: "Add tool", icon: <Plus size={14} /> }]}
    renderExtraTab={tab => tab === "overview" ? recordBody : tab === "tools" ? <RecordTools context={tools} label="Overview" directAdd /> : null} />;

}
