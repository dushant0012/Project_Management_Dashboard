import ColorableTable from "../../table/ColorableTable";
import { LatestReachOutRequest, ReachOutRetry } from "../../../lib/reachOutRequests";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AtSign, Check, ChevronsUpDown, Globe, Radio, MessageSquare, ThumbsDown, ThumbsUp,
  ExternalLink, Instagram, MessageCircle, Phone,  Send, Store, Trash2, UserRound,
} from "lucide-react";
import { api, ApiError, type ReachOut, type ReachOutPage } from "../../../lib/api";
import { DateField } from "../DateTimePickers";
import { AddableCombo } from "../AddableCombo";
import { useIsAdmin } from "../../../hooks/useIsAdmin";
import { ConfirmDialog } from "../ConfirmDialog";
import { displayStamp, toStoredStampOnDay, viewerDaysOf } from "../../../lib/reachOutTime";

/* ── Reach Outs ───────────────────────────────────────────────────────────
 * The W-List customer popup's outreach log: every time someone on the team
 * contacts this customer, they add one row here.
 *
 * Team-shared by design. The banner promises that several people can log
 * against the same customer, so this reads and writes one shared list keyed by
 * customer rather than a per-user note.
 *
 * Presentation follows the company design system: semantic tokens only,
 * `rounded-md` throughout — the status pills are rectangular too, by the
 * director's call, so the sheet reads as one squared-off system rather than
 * chips floating in a table — lucide icons rather than emoji, and both themes
 * painted explicitly so nothing borrows a colour it was not given.
 */

type ChannelKey = "instagram" | "email" | "phone" | "whatsapp" | "website_form" | "sms";
type OutcomeKey = "replied" | "sent_info" | "no_answer" | "requested_info" | "no_response";

/* One place defining how a channel looks, so the dropdown, the selected value
   and the table pill can never drift apart. */
const CHANNELS: {
  key: ChannelKey; label: string; Icon: typeof Instagram; pill: string; dot: string;
}[] = [
  { key: "instagram",    label: "Instagram",    Icon: Instagram,     pill: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",             dot: "text-rose-500 dark:text-rose-400" },
  { key: "email",        label: "Email",        Icon: AtSign,        pill: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",             dot: "text-blue-500 dark:text-blue-400" },
  { key: "phone",        label: "Phone",        Icon: Phone,         pill: "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-300",         dot: "text-green-600 dark:text-green-400" },
  { key: "whatsapp",     label: "WhatsApp",     Icon: MessageCircle, pill: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", dot: "text-emerald-600 dark:text-emerald-400" },
  { key: "website_form", label: "Website Form", Icon: Globe,         pill: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-300",     dot: "text-orange-600 dark:text-orange-400" },
  /* SMS arrives here because Customer Info's "How To Reach Them" block was
     removed. That block tracked which channels a customer PREFERRED — a
     separate vocabulary ("SMS", "Mail") from this one ("sms", "email"), kept in
     its own column, and measured as unused: 0 of 11,676 customers had ever set
     a preference. Rather than import four unused labels, the one channel this
     list genuinely lacked was added, so everything a person can be contacted on
     is now in one dropdown with an icon. Also registered server-side, or a reach
     out logged against it would be rejected as an unknown channel. */
  { key: "sms",          label: "SMS",          Icon: MessageSquare, pill: "border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300",             dot: "text-teal-600 dark:text-teal-400" },
];
/** A channel note is free text, but it is very often a link, a handle or a
 *  phone number. Only the first is openable, so only the first gets a button —
 *  guessing a URL out of "ask for Maria" would produce a control that 404s. */
function linkFromNote(value: string): string | null {
  const text = (value || "").trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^www\./i.test(text)) return `https://${text}`;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return `mailto:${text}`;
  return null;
}

/** The channel names, in display order, for anyone who stores a channel as a
 *  LABEL rather than a key — the Wholesale List's "Comm Prefrences" column does
 *  exactly that, and it must offer the same words this tab does. Exported from
 *  here because this is where the channels are defined; two hand-kept lists is
 *  how "Mail" and "Email" end up meaning different things on two screens that
 *  write the same database column. */
export const REACH_OUT_CHANNEL_LABELS = CHANNELS.map(c => c.label);

const CHANNEL_BY_KEY = Object.fromEntries(CHANNELS.map(c => [c.key, c])) as Record<string, (typeof CHANNELS)[number]>;
const channelByStoredKey = (key: string) => CHANNEL_BY_KEY[key]?.label || titleiseKey(key);

/* A channel the team added has no icon or brand colour of its own, so it gets
   a neutral slate treatment and the generic Radio mark — deliberately quieter
   than the five known ones rather than borrowing one of their hues, which
   would read as "this is WhatsApp" to anyone scanning the sheet. */
const customChannel = (key: string, label: string) => ({
  key: key as ChannelKey, label, Icon: Radio,
  pill: "border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300",
  dot: "text-slate-500 dark:text-slate-400",
});

/* ── Outcomes are DATA now, not a hardcoded list ───────────────
 * The five entries that used to live here could not be renamed or removed,
 * because they existed only in this file. They are seeded into the database on
 * first read instead, so every one of them is an ordinary row the team can edit
 * — which is what the director asked for.
 *
 * What stays here is only what the SERVER has no business knowing: the pill
 * colour for a key. An outcome the team invents gets the neutral treatment.
 *
 * "No Answer" is gone from the defaults: it and "No Response" meant the same
 * thing, and two words for one outcome make the column impossible to count.
 * Its LABEL is kept below so reach outs already logged against it still read
 * correctly — retiring an option must never rewrite history. */
const OUTCOME_PILL: Record<string, string> = {
  replied:        "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  sent_info:      "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  requested_info: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  no_response:    "border-slate-400/40 bg-slate-500/10 text-slate-600 dark:text-slate-300",
  no_answer:      "border-slate-400/40 bg-slate-500/10 text-slate-600 dark:text-slate-300",
};
const OUTCOME_PILL_FALLBACK = "border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300";

/** Labels for keys that are no longer offered, so a historic row still reads as
 *  words rather than as `no_answer`. */
const RETIRED_OUTCOME_LABEL: Record<string, string> = { no_answer: "No Answer" };

/** `sent_info` -> `Sent Info`, for anything neither offered nor retired. */
const titleiseKey = (key: string) =>
  key.replace(/_/g, " ").replace(/\b\w/g, ch => ch.toUpperCase());

/* Column plate tones.

   Deliberately NOT the same hues as the pills in those columns: a rose Channel
   header above rose Instagram pills made the header look like one more pill in
   the stack, and the row lost its top edge. These are one flat, low-saturation
   tint per column — enough to tell the columns apart at a glance, quiet enough
   that the pills below stay the brightest thing in the sheet. */
const HEAD_TONES = {
  slate:   "border-slate-200 bg-slate-100 text-slate-500 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3",
  indigo:  "border-indigo-200/70 bg-indigo-50 text-indigo-600 dark:border-indigo-400/20 dark:bg-indigo-500/10 dark:text-indigo-300",
  sky:     "border-sky-200/70 bg-sky-50 text-sky-700 dark:border-sky-400/20 dark:bg-sky-500/10 dark:text-sky-300",
  violet:  "border-violet-200/70 bg-violet-50 text-violet-600 dark:border-violet-400/20 dark:bg-violet-500/10 dark:text-violet-300",
  emerald: "border-emerald-200/70 bg-emerald-50 text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-500/10 dark:text-emerald-300",
  amber:   "border-amber-200/70 bg-amber-50 text-amber-700 dark:border-amber-400/20 dark:bg-amber-500/10 dark:text-amber-300",
  rose:    "border-rose-200/70 bg-rose-50 text-rose-600 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-300",
} as const;

const NOTES_LIMIT = 500;
const PAGE_SIZE = 50;

type Member = { id: number; name: string; custom: boolean };
const notifyReachOuts = () => window.dispatchEvent(new CustomEvent("tdo:reach-outs-updated"));

/* Shared control skin. Every input, select and button starts from this so the
   form reads as one row of siblings rather than five different widgets. */
const CONTROL =
  "h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] font-semibold text-slate-800 " +
  "outline-none transition-colors duration-150 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 " +
  "dark:border-dark-border dark:bg-dark-bg dark:text-dark-text";

const LABEL = "mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3";

/** Local `YYYY-MM-DD` — the day box is a wall-clock day the user picks, so it
 *  is built from local parts. `toISOString()` would shift a late-evening reach
 *  out onto the wrong day for anyone east or west of UTC. */
const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/* `localTime` and the hand-rolled `splitStamp` are gone (16 Sep). Both read a
   stamp as a bare wall clock, which is only correct while the whole team sits
   in one timezone — and this dashboard is open in the USA and in India at once.
   Writing and reading now both go through `lib/reachOutTime`, which records the
   instant and renders it in whichever zone the VIEWER is actually in. See that
   file's header for why legacy rows are deliberately left unconverted. */

type SortKey = "occurred_at" | "author_name" | "worked" | "outcome";

/** Not a team member: the customer got in touch with us. Offered to everyone,
 *  because it is the one assignment that is nobody's own work. */
const CUSTOMER_ASSIGNEE = "Customer";

export type ReachOutLogSummary = Omit<ReachOutPage["summary"], "stamps"> & { days: string[] };

/** Older custom-page reach outs may contain an assignees array. New entries
 * retain that compatible shape but always contain one template-approved user. */
export type StoredReachOut = ReachOut & { assignees?: string[]; request_id?: string };

/** Persistence seam for records that are not backed by `customer_master`.
 * The Customer Master screen keeps using its paginated API; custom-page rows
 * supply this adapter and therefore reuse this exact UI without inventing a
 * second reachout form or presentation. */
export type ReachOutRecordStore = {
  load: () => Promise<StoredReachOut[]>;
  save: (rows: StoredReachOut[], previousRows?: StoredReachOut[]) => Promise<void>;
};

export function ReachOutsBody({
  customerId,
  customerKey,
  currentUserName,
  canEdit,
  onToast,
  preferredChannels,
  onLogChanged,
  variant = "full",
  recordStore,
  allowedAssignees,
  formFieldAfterAssignee,
}: {
  customerId?: number;
  customerKey: string;
  currentUserName: string;
  canEdit: boolean;
  onToast?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
  /** Which channels this customer prefers to be contacted on — the raw stored
   *  string, comma separated, exactly as the Wholesale List column holds it. */
  preferredChannels?: string | null;
  /** Reports this customer's log after it changes, so the Wholesale List's
   *  "Reach Out" column follows a row added or deleted here.
   *
   *  The SUMMARY is sent, not an instruction to refetch: the list already holds
   *  fifty rows and only one of them moved, and the numbers are right here. A
   *  reload would cost a request, lose the reader's scroll position, and still
   *  arrive later than this does. */
  onLogChanged?: (summary: ReachOutLogSummary) => void;
  /** Which slice of this tab to draw. "full" is the tab itself; "channels" is
   *  only the How To Reach Them strip; "log" is the form and history WITHOUT
   *  that strip. Three views of ONE implementation, so a pinned card can never
   *  drift from the tab it came from. */
  variant?: "full" | "channels" | "log";
  /** Optional storage for a custom-page row that has no customer database id. */
  recordStore?: ReachOutRecordStore;
  /** Template-level allow-list. An empty list intentionally offers nobody. */
  allowedAssignees?: Array<{ id: number; name: string }>;
  /** Optional source-owned field placed beside the assignee in the shared form. */
  formFieldAfterAssignee?: ReactNode;
}) {
  /* Deleting a logged reach out is an admin act, same as every other delete
     in the app since the tools work. */
  // Shared option removal and assignment of other people are admin-only.
  const isAdmin = useIsAdmin();
  const [rows, setRows] = useState<StoredReachOut[]>([]);
  /* The row a bin was pressed on, held until the dialog answers. Holding the
     ROW rather than an id is what lets the dialog name what it is about to
     destroy — "a WhatsApp reach out from 14 Sep", not "item 4821". */
  const [pendingDelete, setPendingDelete] = useState<ReachOut | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [pendingOwner, setPendingOwner] = useState<ReachOut | null>(null);
  const [assigningOwner, setAssigningOwner] = useState(false);
  const [ownerError, setOwnerError] = useState("");
  const [ownerReason, setOwnerReason] = useState("");
  const [unverifiedCount, setUnverifiedCount] = useState(0);
  const [reviewHistory, setReviewHistory] = useState(false);
  const reviewMode = reviewHistory && isAdmin && !recordStore;
  const showDelete = isAdmin && canEdit && !reviewMode;
  const [ownershipTarget, setOwnershipTarget] = useState<ReachOutPage["ownership_target"]>();
  const [ownershipCandidates, setOwnershipCandidates] = useState<NonNullable<ReachOutPage["ownership_target"]>[]>([]);
  const [ownershipCandidatesTotal, setOwnershipCandidatesTotal] = useState(0);
  const [ownerAccountId, setOwnerAccountId] = useState<number | null>(null);
  const ownerAccounts = ownershipCandidates.length ? ownershipCandidates : ownershipTarget ? [ownershipTarget] : [];
  const selectedOwnerAccount = ownerAccounts.find(account => account.id === ownerAccountId);
  const customerIdRef = useRef(customerId);
  customerIdRef.current = customerId;
  useEffect(() => {
    setPendingOwner(null); setOwnershipTarget(undefined); setOwnershipCandidates([]);
    setOwnershipCandidatesTotal(0); setOwnerAccountId(null); setOwnerError(""); setOwnerReason("");
    setRows([]); setUnverifiedCount(0); setReviewHistory(false); setPage(1);
    setLoaded(false); loadedPage.current = 0;
  }, [customerId]);
  const [teamMembers, setTeamMembers] = useState<Member[]>([]);
  const [extraChannels, setExtraChannels] = useState<{ key: string; label: string }[]>([]);
  const [extraOutcomes, setExtraOutcomes] = useState<{ key: string; label: string; system?: boolean }[]>([]);
  const [metadataError, setMetadataError] = useState("");
  const [metadataVersion, setMetadataVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [page, setPage] = useState(1);
  const loadedPage = useRef(0);
  const loadedSort = useRef("occurred_at:desc");
  const historyScroll = useRef<HTMLDivElement | null>(null);
  const loadingMore = useRef(false);
  const [total, setTotal] = useState(0);
  const [summaryChannels, setSummaryChannels] = useState<string[]>([]);
  const [savedPreferences, setSavedPreferences] = useState<{ customerId: number; labels: string[] } | null>(null);
  const requests = useRef(new LatestReachOutRequest());
  const metadataRequests = useRef(new LatestReachOutRequest());
  const retry = useRef(new ReachOutRetry());
  const pendingRecordEntry = useRef<StoredReachOut | null>(null);
  const submitting = useRef(false);
  const summaryRef = useRef(onLogChanged);
  summaryRef.current = onLogChanged;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "occurred_at", dir: "desc" });
  const hasTemplateRoster = Array.isArray(allowedAssignees);

  const now = useMemo(() => new Date(), []);
  const [date, setDate] = useState(localDate(now));
  const [author, setAuthor] = useState(allowedAssignees ? "" : currentUserName);
  const [channel, setChannel] = useState<string>("instagram");
  const [worked, setWorked] = useState(true);
  /* A plain string, not `OutcomeKey`: the team can add their own now, so the
     set is no longer closed at compile time. The five built-ins keep their
     typed pills; an added one falls back to the neutral treatment. */
  const [outcome, setOutcome] = useState<string>("replied");
  const [notes, setNotes] = useState("");

  /* `onToast` arrives as an inline arrow from the page, so it is a NEW
     function on every one of that page's renders. Depending on it directly
     made `load` new every render too, which re-fired the effect below and
     refetched the list continuously — the reason the sheet sat on "Loading
     reach outs...". Held in a ref instead: always current when called, never
     part of any dependency list. */
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  const toastRef = useRef(onToast);
  useEffect(() => { toastRef.current = onToast ?? ((message, type) => setNotice({ message, error: type === "error" || type === "warning" })); });

  const load = useCallback(async (opts?: { quiet?: boolean; append?: boolean }) => {
    if (!customerId && !recordStore) return;
    const request = requests.current.start();
    if (!opts?.quiet) setLoading(true);
    try {
      if (recordStore) {
        const stored = await recordStore.load();
        if (!request.isCurrent()) return;
        const direction = sort.dir === "asc" ? 1 : -1;
        const fresh = [...stored].sort((left, right) => {
          const a = left[sort.key];
          const b = right[sort.key];
          return String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true }) * direction;
        });
        setRows(fresh);
        setTotal(fresh.length);
        setSummaryChannels([...new Set(fresh.map(row => channelByStoredKey(row.channel)).filter(Boolean))]);
        setSavedPreferences(null);
        setLoaded(true);
        setLoadError("");
        loadedPage.current = 1;
        loadedSort.current = `${sort.key}:${sort.dir}`;
        return;
      }
      // Custom-page records may omit an ID; customer API reads require one.
      if (!customerId) return;
      const fetchPage = (number: number) => api.customerMaster.listReachOuts(customerId, {
        limit: PAGE_SIZE, offset: (number - 1) * PAGE_SIZE, sort_by: sort.key, sort_dir: sort.dir,
        review: reviewMode,
      }, request.signal);
      const result = await fetchPage(opts?.append ? page : 1);
      if (!request.isCurrent()) return;
      const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
      if (page > lastPage) { setPage(lastPage); return; }
      const fresh = [...result.reach_outs];
      if (!opts?.append) {
        // Refresh the portion the reader has already scrolled through, retaining
        // their place. Limit simultaneous requests when a history is very long.
        for (let start = 2; start <= page; start += 4) {
          const batch = await Promise.all(Array.from({ length: Math.min(4, page - start + 1) }, (_, index) => fetchPage(start + index)));
          if (!request.isCurrent()) return;
          fresh.push(...batch.flatMap(value => value.reach_outs));
        }
      }
      setRows(previous => [...new Map((opts?.append ? [...previous, ...fresh] : fresh).map(row => [row.id, row])).values()]);
      loadedPage.current = page;
      loadedSort.current = `${sort.key}:${sort.dir}`;
      setTotal(result.total);
      setUnverifiedCount(result.summary.unverifiedCount || 0);
      setOwnershipTarget(result.ownership_target);
      setOwnershipCandidates(result.ownership_candidates || []);
      setOwnershipCandidatesTotal(result.ownership_candidates_total || 0);
      setSummaryChannels(result.summary.channels);
      setSavedPreferences(result.summary.customerPreferences ? {
        customerId,
        labels: result.summary.customerPreferences.flatMap(customer =>
          String(customer.communication_preference || "").split(",").map(value => value.trim()).filter(Boolean)),
      } : null);
      setLoaded(true);
      setLoadError("");
      summaryRef.current?.({ ...result.summary, days: viewerDaysOf(result.summary.stamps) });
    } catch (error) {
      if (!request.isCurrent()) return;
      setLoadError(error instanceof Error ? error.message : "Could not load reach outs");
    } finally {
      if (request.isCurrent()) { setLoading(false); loadingMore.current = false; }
    }
  }, [customerId, page, recordStore, reviewMode, sort]);

  useEffect(() => {
    void load({ append: loadedPage.current > 0 && page === loadedPage.current + 1 && loadedSort.current === `${sort.key}:${sort.dir}` });
    const refresh = () => { if (document.visibilityState !== "hidden") void load({ quiet: true }); };
    window.addEventListener("tdo:reach-outs-updated", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    // Reconnection is normally immediate; this visible-only fallback also covers
    // deployments whose proxy temporarily cannot carry the event stream.
    const timer = window.setInterval(refresh, 30000);
    return () => {
      requests.current.cancel();
      window.clearInterval(timer);
      window.removeEventListener("tdo:reach-outs-updated", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, page, sort]);

  const loadMore = useCallback(() => {
    if (!loaded || loading || loadingMore.current || rows.length >= total) return;
    loadingMore.current = true;
    setPage(previous => previous + 1);
  }, [loaded, loading, rows.length, total]);

  useEffect(() => {
    const element = historyScroll.current;
    if (element && element.clientHeight > 0 && element.scrollHeight <= element.clientHeight + 160) loadMore();
  }, [loadMore]);

  useEffect(() => {
    if (hasTemplateRoster) setTeamMembers([]);
    const refresh = async () => {
      if (submitting.current) return;
      const request = metadataRequests.current.start();
      const options = { cache: "no-store" as const, signal: request.signal, timeoutMs: 20000 };
      const values = await Promise.allSettled([
        hasTemplateRoster ? Promise.resolve(null) : api.customerMaster.listTeamMembers(options),
        api.customerMaster.listReachOutChannels(options),
        api.customerMaster.listReachOutOutcomes(options),
      ]);
      if (!request.isCurrent()) return;
      if (values[0].status === "fulfilled" && values[0].value) setTeamMembers(values[0].value.members.map(m => ({ id: m.id, name: m.name, custom: Boolean(m.custom) })));
      if (values[1].status === "fulfilled") setExtraChannels(values[1].value.channels);
      if (values[2].status === "fulfilled") setExtraOutcomes(values[2].value.outcomes);
      setMetadataError(values.some(value => value.status === "rejected") ? "Some Work options could not load." : "");
    };
    void refresh();
    window.addEventListener("tdo:reach-outs-updated", refresh);
    window.addEventListener("tdo:directory-updated", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      metadataRequests.current.cancel();
      window.removeEventListener("tdo:reach-outs-updated", refresh);
      window.removeEventListener("tdo:directory-updated", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [hasTemplateRoster, metadataVersion]);

  useEffect(() => { setAuthor(currentUserName); }, [currentUserName]);

  const confirmDelete = useCallback(async () => {
    const doomed = pendingDelete;
    if (!doomed || !isAdmin || !canEdit) return;
    setPendingDelete(null);
    setDeletingId(doomed.id);
    requests.current.cancel();
    setLoading(false); loadingMore.current = false;
    try {
      if (recordStore) {
        const next = rows.filter(row => row.id !== doomed.id);
        await recordStore.save(next, rows);
        setRows(next);
        setTotal(next.length);
        setSummaryChannels([...new Set(next.map(row => channelByStoredKey(row.channel)).filter(Boolean))]);
      } else {
        await api.customerMaster.deleteReachOut(doomed.id);
        notifyReachOuts();
      }
      toastRef.current?.("Reach out deleted", "success");
    } catch (error) {
      toastRef.current?.(error instanceof Error ? error.message : "Could not delete that reach out", "error");
      void load({ quiet: true });
    } finally { setDeletingId(null); }
  }, [pendingDelete, load, recordStore, rows, isAdmin, canEdit]);

  // Admins can assign colleagues; other members log their own work or Customer.
  // Historical authors still render in the table without granting assignment rights.
  const authorOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: { name: string; custom: boolean }[] = [];
    const customNames = new Set(teamMembers.filter(m => m.custom).map(m => m.name.toLowerCase()));
    /* "Customer" was offered to everybody EXCEPT an admin, though its own note
       says it belongs to everyone — an admin reconciling the team's work is the
       reader most likely to be logging "they contacted us". It is in both pools
       now, and is drawn under a heading of its own so nobody reads it as a
       colleague who somehow has no account. */
    const pool = hasTemplateRoster
      ? (allowedAssignees || []).map(member => member.name)
      : isAdmin
      ? [...teamMembers.map(m => m.name), currentUserName, CUSTOMER_ASSIGNEE, ...rows.map(r => r.author_name)]
      : [currentUserName, CUSTOMER_ASSIGNEE];
    pool.forEach(n => {
      const name = (n || "").trim();
      if (!name || seen.has(name.toLowerCase())) return;
      seen.add(name.toLowerCase());
      out.push({ name, custom: customNames.has(name.toLowerCase()) });
    });
    /* The customer entry sits LAST, under its own heading, because the list is
       "who on the team did this" and it is the one row that is not that. */
    return out.sort((a, b) =>
      Number(a.name === CUSTOMER_ASSIGNEE) - Number(b.name === CUSTOMER_ASSIGNEE));
  }, [rows, currentUserName, teamMembers, isAdmin, hasTemplateRoster, allowedAssignees]);

  const teamAssigneeOptions = useMemo(
    () => authorOptions.filter(option => option.name !== CUSTOMER_ASSIGNEE),
    [authorOptions],
  );

  useEffect(() => {
    if (!hasTemplateRoster) return;
    const names = teamAssigneeOptions.map(option => option.name);
    setAuthor(current => names.some(name => name.toLocaleLowerCase() === current.toLocaleLowerCase()) ? current : "");
  }, [hasTemplateRoster, teamAssigneeOptions]);

  /* The Assigned and Channel pickers now live in AddableCombo, which owns its
     own open/search/keyboard state — so none of it is repeated here. */


  // The log snapshot supplies current saved preferences after a deletion, even
  // while the parent table still holds its previous value. Older servers can
  // continue using that parent value until they provide the snapshot field.
  const preferredList = useMemo(
    () => savedPreferences !== null && savedPreferences.customerId === customerId
      ? savedPreferences.labels
      : String(preferredChannels || "").split(",").map(v => v.trim()).filter(Boolean),
    [customerId, preferredChannels, savedPreferences],
  );

  const allChannels = useMemo(
    () => [...CHANNELS, ...extraChannels.filter(c => !CHANNEL_BY_KEY[c.key]).map(c => customChannel(c.key, c.label))],
    [extraChannels],
  );
  const channelByKey = useMemo(
    () => Object.fromEntries(allChannels.map(c => [c.key, c])) as Record<string, (typeof CHANNELS)[number]>,
    [allChannels],
  );
  const selectedPreferredList = useMemo(() => {
    const selected = new Set<string>([
      ...preferredList,
      ...(recordStore ? rows.map(row => channelByKey[row.channel]?.label || channelByStoredKey(row.channel)) : summaryChannels),
    ]);
    const ordered = allChannels.map(c => c.label).filter(label => selected.has(label));
    const stray = [...selected].filter(label => !allChannels.some(c => c.label === label));
    return [...ordered, ...stray];
  }, [allChannels, channelByKey, preferredList, recordStore, rows, summaryChannels]);
  /* A value stored by some other screen that is not one of our channels — a
     legacy "Mail", or a channel someone typed into the sheet column. Shown as a
     quiet chip rather than dropped, because a preference you cannot see is one
     you cannot turn off. */
  const strayPreferred = useMemo(
    () => selectedPreferredList.filter(label => !allChannels.some(c => c.label === label)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedPreferredList, allChannels],
  );


  /* The five built-ins keep their own pill colours; an outcome the team added
     gets the neutral slate treatment — deliberately quieter rather than
     borrowing one of the five hues, which would read as "this is Replied" to
     anyone scanning the sheet. */
  /* Straight from the server — there is no second, privileged list to merge. */
  const allOutcomes = useMemo(
    () => extraOutcomes.map(x => ({
      key: x.key,
      label: x.label,
      system: Boolean(x.system),
      pill: OUTCOME_PILL[x.key] || OUTCOME_PILL_FALLBACK,
    })),
    [extraOutcomes],
  );
  const outcomeByKey = useMemo(
    () => Object.fromEntries(allOutcomes.map(x => [x.key, x])) as Record<string, { key: string; label: string; pill: string; system?: boolean }>,
    [allOutcomes],
  );
  /** What to draw for a row whose outcome is no longer on offer — deleted, or
   *  retired with the defaults. Never a blank cell. */
  const outcomeFor = useCallback((key: string) => {
    if (!key) return null;
    return outcomeByKey[key] || {
      key,
      label: RETIRED_OUTCOME_LABEL[key] || titleiseKey(key),
      pill: OUTCOME_PILL[key] || OUTCOME_PILL_FALLBACK,
    };
  }, [outcomeByKey]);

  /* The form opens on "replied" because something has to be selected before the
     list arrives. Once it does, the selection is checked against what actually
     exists — that default may have been renamed or removed by the team, and a
     picker pointing at a key the server no longer knows would fail on submit
     with nothing on screen to explain why. */
  useEffect(() => {
    if (allOutcomes.length === 0) return;
    setOutcome(current => (allOutcomes.some(x => x.key === current) ? current : allOutcomes[0].key));
  }, [allOutcomes]);

  // Sort the full history on the server; scrolling progressively loads its rows.
  const sorted = rows;
  const toggleSort = (key: SortKey) => {
    setPage(1);
    setSort(prev => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));
  };

  const confirmOwner = async () => {
    if (!pendingOwner || !customerId || !isAdmin || recordStore || assigningOwner || ownershipTarget?.id !== customerId || !selectedOwnerAccount || !ownerReason.trim()) return;
    const viewingId = customerId;
    const target = selectedOwnerAccount;
    setAssigningOwner(true);
    setOwnerError("");
    try {
      await api.customerMaster.assignReachOutOwner(pendingOwner.id, target.id, ownerReason.trim());
      notifyReachOuts();
      if (customerIdRef.current !== viewingId) return;
      setPendingOwner(null);
      await load({ quiet: true });
      toastRef.current?.(`Reach out confirmed for ${target.store}`, "success");
    } catch (error) {
      if (customerIdRef.current === viewingId) setOwnerError(error instanceof Error ? error.message : "Could not link this reach out");
    } finally {
      setAssigningOwner(false);
    }
  };

  const submit = async () => {
    if ((!customerId && !recordStore) || !canEdit || !loaded || submitting.current) return;
    const selectedAssignees = [author.trim()].filter(Boolean);
    if (!selectedAssignees.length) {
      const message = hasTemplateRoster ? "Add at least one Reach Out user in Customize." : "Pick who reached out";
      setSaveError(message);
      onToast?.(message, "warning");
      return;
    }
    submitting.current = true;
    setSaving(true);
    setSaveError("");
    requests.current.cancel();
    setLoading(false); loadingMore.current = false;
    // A user save takes priority over stale background dropdown reads.
    metadataRequests.current.cancel();
    try {
      const fields = { customer_id: customerId ?? null, customer_key: customerKey, author_name: selectedAssignees[0], channel, worked, outcome, notes };
      if (recordStore) {
        const request = retry.current.forDraft(JSON.stringify({ ...fields, date }), () => toStoredStampOnDay(date));
        const entry = pendingRecordEntry.current?.request_id === request.request_id
          ? pendingRecordEntry.current : {
            id: Date.now(), ...fields, ...request,
            ...(hasTemplateRoster ? { assignees: selectedAssignees } : {}),
            created_at: new Date().toISOString(),
          };
        pendingRecordEntry.current = entry;
        const next = [entry, ...rows.filter(row => row.id !== entry.id && row.request_id !== entry.request_id)];
        await recordStore.save(next, rows);
        setRows(next);
        setTotal(next.length);
        setSummaryChannels([...new Set(next.map(row => channelByStoredKey(row.channel)).filter(Boolean))]);
      } else if (customerId) {
        const request = retry.current.forDraft(JSON.stringify({ ...fields, date }), () => toStoredStampOnDay(date));
        await api.customerMaster.createReachOut({ ...fields, ...request, customer_id: customerId });
        notifyReachOuts();
      }
      retry.current.clear();
      setNotes("");
      setDate(localDate(new Date()));
      toastRef.current?.("Reach out added", "success");
    } catch (error) {
      // A network/5xx failure can mean the transaction committed. Preserve the
      // same request key for Retry so that an uncertain response cannot duplicate it.
      const rejected = error instanceof ApiError && error.status >= 400 && error.status < 500;
      if (rejected && !(recordStore && error.status === 409)) retry.current.clear();
      const reason = error instanceof Error ? error.message : "Save could not be confirmed";
      const message = rejected ? reason : `${reason}. Retry the same entry safely; your form has been kept.`;
      setSaveError(message);
      toastRef.current?.(message, "error");
      void load({ quiet: true });
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  /* Rectangular header plates, one tone per column, so a column is found by
     its colour before its label is read — and the same hue carries down into
     that column's own pills, which is what ties the sheet together. Top-lit
     gradient plus a hairline inset highlight gives each plate a little relief
     without the rounded-full chip look. */
  const SortHead = ({ label, sortKey, tone = "slate" }: { label: string; sortKey?: SortKey; tone?: keyof typeof HEAD_TONES }) => {
    const t = HEAD_TONES[tone];
    /* `justify-center` on the plate itself, not only on the wrapper: the plate
       is an inline-flex BOX, so centring its wrapper positions the box while
       its own contents could still sit left inside it. Both are set, which is
       what makes every header sit dead centre over its column whatever its
       label length. */
    const plate = `inline-flex items-center justify-center rounded-md border px-3 py-1.5 text-[11px] font-bold tracking-tight ${t}`;
    return (
      <th scope="col" className="px-2 py-2.5 text-center">
        <div className="flex items-center justify-center">
        {sortKey ? (
          /* Sorting still works exactly as it did — the header is still a
             button, still toggles, still announces itself to a screen reader.
             Only the CHEVRON is gone. It appeared on hover and conveyed nothing:
             it did not say which way the column was sorted, or whether this was
             the sorted column at all, so it was decoration that made one header
             wider than its neighbours and broke the rhythm of the row. The
             pointer cursor and the hover lift already say "this is clickable". */
          <button
            type="button"
            onClick={() => toggleSort(sortKey)}
            aria-label={`Sort by ${label}`}
            className={`${plate} cursor-pointer transition-shadow duration-150 hover:shadow-sm`}
          >
            {label}
          </button>
        ) : (
          <span className={plate}>{label}</span>
        )}
        </div>
      </th>
    );
  };


  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {notice && notice.message !== saveError && <div role={notice.error ? "alert" : "status"} className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-xs ${notice.error ? "border-red-300 text-red-700 dark:text-red-300" : "border-dark-border text-dark-text2"}`}>
        <span>{notice.message}</span>
        <button type="button" className="shrink-0 underline" onClick={() => setNotice(null)}>Dismiss</button>
      </div>}
      {metadataError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{metadataError} <button type="button" className="underline" onClick={() => setMetadataVersion(value => value + 1)}>Retry Work options</button></p>}
      {!recordStore && ownershipTarget && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs dark:border-indigo-500/30 dark:bg-indigo-500/10">
          <Store size={14} aria-hidden="true" />
          <span className="font-semibold">{ownershipTarget.store} · {ownershipTarget.customer_name}</span>
          <span className="text-dark-text2">Reach-outs are saved only for this store account.</span>
        </div>
      )}
      {variant !== "channels" && !recordStore && (unverifiedCount > 0 || reviewMode) && (
        <div className="shrink-0 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs dark:border-amber-500/30 dark:bg-amber-500/10">
          {isAdmin ? <>
            <div className="mb-2 flex gap-2">
              {[{ review: false, label: "Account history" }, { review: true, label: `Unassigned history (${unverifiedCount})` }].map(view => (
                <button key={view.label} type="button" aria-pressed={reviewMode === view.review} disabled={reviewMode === view.review}
                  className={`rounded-md border px-3 py-1.5 font-semibold ${reviewMode === view.review ? "border-indigo-500 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-700 dark:bg-dark-bg2 dark:text-dark-text"}`}
                  onClick={() => {
                    requests.current.cancel(); setRows([]); setLoaded(false); setPage(1);
                    loadedPage.current = 0; setReviewHistory(view.review);
                  }}>{view.label}</button>
              ))}
            </div>
            <p>{reviewMode
              ? "These old records have no confirmed store account. Ask the original sender or check the original message before assigning them. They are excluded from account dates and counts."
              : "Historical records also need review. The dashboard date reflects only this account's history below."}</p>
          </> : <p>Historical outreach is awaiting store account confirmation by an administrator. It is excluded from this account's dates and counts.</p>}
        </div>
      )}
      {/* The tab is already named "Reach Outs" and its subtitle repeated what
          the form below plainly shows, so both were removed — the panel opens
          straight onto the thing people came here to do. */}
      {/* ── Add a New Reach Out ────────────────────────────────────── */}
      {/* `overflow-hidden` here is what cut the Assigned popover off at the
          card's edge. The card has no scrolling content to clip, so it is
          dropped entirely and the popover can open past the boundary; the
          rounded corners are kept by the border radius alone. `z-20` lifts the
          whole card above the history sheet below it. */}
      {variant === "log" ? null : (
      <>
      {/* ── How to reach them ────────────────────────────────────
          This lived on the Customer Info tab, where it sat among a customer's
          address and company details and had nothing to do with them — measured
          result: 0 of 11,676 customers ever had a preference set. It belongs
          here, at the top of the tab about contacting people, directly above the
          form where the next contact is logged: you read which channels work for
          this customer, then pick one below.

          It uses the SAME channel vocabulary as that form — same keys, same
          icons, same colours — rather than the separate SMS/Phone/Mail/WhatsApp
          list it used to carry. One set of names for one idea; two lists
          describing the same thing is how "Mail" and "Email" end up meaning
          different things to the same team. */}
      <div className="shrink-0 rounded-md border border-slate-200 bg-white p-3 shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/25 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-cyan-700 shadow-sm dark:text-cyan-300">
            <Phone size={11} /> How To Reach Them
          </span>
          <div className="h-px min-w-[16px] flex-1 bg-slate-200 dark:bg-dark-border" />
          <span className="text-[9px] font-medium text-slate-400 dark:text-dark-text3">Read only</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {strayPreferred.map(label => (
            <button
              key={`stray-${label}`}
              type="button"
              disabled
              aria-pressed
              title={`${label} was set elsewhere - read only`}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-400/40 bg-slate-500/10 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-all duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 dark:text-slate-300"
            >
              <Check size={11} className="shrink-0" />
              {label}
            </button>
          ))}
          {allChannels.map(c => {
            const on = selectedPreferredList.includes(c.label);
            return (
              <button
                key={c.key}
                type="button"
                disabled
                aria-pressed={on}
                title={on ? `${c.label} is selected` : `${c.label} is not selected`}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-all duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 ${
                  on
                    ? `${c.pill} shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]`
                    : "border-slate-200 bg-white text-slate-400 hover:border-slate-300 hover:text-slate-600 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text3 dark:hover:text-dark-text2"
                }`}
              >
                {on ? <Check size={11} className="shrink-0" /> : <c.Icon size={11} className="shrink-0" />}
                {c.label}
              </button>
            );
          })}
          {/* No empty-state sentence. The chips are visibly unselected and
              obviously clickable, so a line of grey text saying nothing is
              chosen only repeats what the row already shows. */}
        </div>

        {/* The channel strip is read-only now; notes live elsewhere. */}
      </div>

      </>
      )}

      {variant === "channels" || reviewMode ? null : (
      <div className="relative z-20 shrink-0 rounded-md border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <div className="p-4">
          <div className="flex flex-wrap items-end gap-2.5 [&>*]:min-w-0 [&>*]:max-sm:w-full [&_.h-9]:h-8 [&_.text-[12px]]:text-[11px]">
            {/* Date only. Nobody reads the minute a reach out happened off this
                sheet, and asking for it made the first field of the form two
                controls wide before a single useful fact had been entered. The
                stored `occurred_at` KEEPS a real time — taken at the moment of
                saving — so the log still sorts correctly within a day and no
                existing row loses anything. */}
            {/* Two columns, not three. A date is the shortest value on this
                row — "Sep 10, 2026" and an icon — yet it held the widest box, so
                the form opened with its least interesting field taking the most
                room. The column it gives up goes to Channel, which carries real
                names and was the one being squeezed; What happened takes the
                last one, so the five fields total 12 exactly (2+2+3+2+3) and the
                row ends flush instead of leaving a ragged gap. */}
            <div className="w-[140px]">
              <span className={LABEL}>Date</span>
              <DateField id="ro-date" value={date} onChange={setDate} disabled={!canEdit} />
            </div>

            {/* Reached out by */}
            <div className="w-[160px]">
              <span className={LABEL}>Reached out By</span>
              {hasTemplateRoster ? <AddableCombo
                id="ro-template-author"
                disabled={!canEdit || !teamAssigneeOptions.length}
                triggerClass={`${CONTROL} pl-2.5`}
                value={author}
                onChange={setAuthor}
                placeholder={teamAssigneeOptions.length ? "Select employee" : "Add users in Customize"}
                searchPlaceholder="Search selected users..."
                options={teamAssigneeOptions.map(member => ({ value: member.name, label: member.name, icon: <UserRound size={13} /> }))}
              /> : <AddableCombo
                id="ro-author"
                disabled={!canEdit}
                triggerClass={`${CONTROL} pl-2.5`}
                value={author}
                onChange={setAuthor}
                placeholder="Select employee"
                searchPlaceholder="Search or add a name..."
                options={authorOptions.map(m => {
                  const isCustomer = m.name === CUSTOMER_ASSIGNEE;
                  return {
                    value: m.name,
                    label: m.name,
                    /* Never removable: it is not a roster entry, so a delete
                       control on it would offer to remove something that does
                       not exist. */
                    removable: m.custom && !isCustomer,
                    group: isCustomer ? "Not a team member" : "Team",
                    hint: isCustomer ? "The customer contacted us" : undefined,
                    icon: isCustomer
                      ? <Store size={13} className="text-amber-500 dark:text-amber-300" />
                      : <UserRound size={13} className="text-indigo-500 dark:text-indigo-300" />,
                  };
                })}
                onDelete={!isAdmin || hasTemplateRoster ? undefined : async (opt) => {
                  try {
                    await api.customerMaster.deleteReachOutAssignee(opt.value);
                    setTeamMembers(prev => prev.filter(m => m.name.toLowerCase() !== opt.value.toLowerCase()));
                    notifyReachOuts();
                    // Fall back to the signed-in member if the removed name was selected.
                    setAuthor(a => (a.toLowerCase() === opt.value.toLowerCase() ? currentUserName : a));
                    toastRef.current?.(`${opt.label} removed`, "success");
                    return true;
                  } catch {
                    toastRef.current?.("Could not remove that name", "error");
                    return false;
                  }
                }}
                onCreate={!isAdmin || hasTemplateRoster ? undefined : async (name) => {
                  try {
                    const res = await api.customerMaster.addReachOutAssignee(name);
                    const saved = res.name || name;
                    const entry = { id: 0, name: saved, custom: true };
                    setTeamMembers(prev => (prev.some(m => m.name.toLowerCase() === saved.toLowerCase()) ? prev : [...prev, entry]));
                    notifyReachOuts();
                    toastRef.current?.(`${saved} added to the list`, "success");
                    return saved;
                  } catch {
                    toastRef.current?.("Could not add that name", "error");
                    return null;
                  }
                }}
              />}
            </div>

            {/* Channel — same control as Assigned, so a channel the team
                works on but nobody thought to build in can be added without
                leaving the form. */}
            {formFieldAfterAssignee}
            <div className="w-[150px]">
              <span className={LABEL}>Channel</span>
              <AddableCombo
                id="ro-channel"
                disabled={!canEdit}
                triggerClass={`${CONTROL} pl-2.5`}
                value={channel}
                onChange={(next) => {
                  setChannel(next);
                }}
                placeholder="Pick a channel"
                searchPlaceholder="Search or add a channel..."
                /* Grouped, so a list that now mixes five built-ins, SMS and
                   anything the team invented still reads at a glance. The
                   built-ins come first in the array and the additions after, so
                   the headings fall out of the ordering — see `group` in
                   `ComboOption`. */
                options={allChannels.map(c => {
                  const isBuiltIn = Boolean(CHANNEL_BY_KEY[c.key]);
                  return {
                    value: c.key,
                    label: c.label,
                    removable: !isBuiltIn,
                    group: isBuiltIn ? "Standard channels" : "Added by your team",
                    icon: <c.Icon size={13} className={c.dot} />,
                  };
                })}
                onDelete={!isAdmin ? undefined : async (opt) => {
                  try {
                    await api.customerMaster.deleteReachOutChannel(opt.value);
                    setExtraChannels(prev => prev.filter(c => c.key !== opt.value));
                    notifyReachOuts();
                    setChannel(c => (c === opt.value ? "instagram" : c));
                    toastRef.current?.(`${opt.label} removed`, "success");
                    return true;
                  } catch {
                    toastRef.current?.("Could not remove that channel", "error");
                    return false;
                  }
                }}
                onCreate={async (label) => {
                  try {
                    const res = await api.customerMaster.addReachOutChannel(label);
                    const added = { key: res.key, label: res.label };
                    setExtraChannels(prev => (prev.some(c => c.key === added.key) ? prev : [...prev, added]));
                    notifyReachOuts();
                    toastRef.current?.(`${added.label} added`, "success");
                    return res.key;
                  } catch {
                    toastRef.current?.("Could not add that channel", "error");
                    return null;
                  }
                }}
              />
            </div>

            {/* Did it work? — a dropdown, so the whole form is one kind of
                control at one height instead of a pair of toggle buttons
                sitting among five pickers.

                It stays Yes/No: `customer_reach_outs.worked` is an INTEGER
                column holding a boolean, and inventing a third answer here
                would write something the column cannot represent. */}
            <div className="w-[110px]">
              <label className={LABEL} htmlFor="ro-worked">Did it work?</label>
              <div className="relative">
                <select
                  id="ro-worked"
                  value={worked ? "yes" : "no"}
                  disabled={!canEdit}
                  onChange={e => setWorked(e.target.value === "yes")}
                  className={`${CONTROL} cursor-pointer appearance-none pl-7 pr-7 font-bold disabled:cursor-not-allowed disabled:opacity-50 ${
                    worked
                      ? "text-green-700 dark:text-green-300"
                      : "text-red-700 dark:text-red-300"
                  }`}
                >
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
                {/* The answer is readable before the menu is opened, which a
                    bare select is not — the icon carries it. */}
                {worked ? (
                  <ThumbsUp size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-green-600 dark:text-green-400" />
                ) : (
                  <ThumbsDown size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-red-600 dark:text-red-400" />
                )}
                <ChevronsUpDown size={12} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-dark-text3" />
              </div>
            </div>

            {/* What happened? — the same AddableCombo as Assigned and Channel,
                so an outcome the team actually sees ("Wrong number", "Asked to
                call back") can be added without leaving the form. It was a
                fixed `<select>` of five, which meant anything else had to be
                squeezed into "Replied" or dropped into the free-text note,
                where it cannot be sorted or counted. */}
            <div className="w-[170px]">
              <span className={LABEL}>What happened?</span>
              <AddableCombo
                id="ro-outcome"
                disabled={!canEdit}
                triggerClass={`${CONTROL} pl-2.5`}
                value={outcome}
                onChange={setOutcome}
                placeholder="Pick what happened"
                searchPlaceholder="Search or add an outcome..."
                /* Every entry is removable — there is no protected tier any
                   more, which is the point of moving the list into the table.
                   No group headings either: with one kind of row, a heading
                   labelled the whole list and told nobody anything. */
                options={allOutcomes.map(x => {
                  return {
                    value: x.key,
                    label: x.label,
                    /* Everything can be re-worded; only what somebody ADDED can
                       be deleted. The four standard outcomes are the vocabulary
                       the whole reach-out history is recorded against, so the
                       destructive control is not offered for them. */
                    editable: isAdmin,
                    removable: isAdmin && !x.system,
                    /* No icon. The channel list uses one because each channel
                       has its OWN mark and colour — the icon is what tells
                       Instagram from WhatsApp at a glance. Outcomes have no
                       such vocabulary, so every row carried the SAME question
                       mark: five identical glyphs that add a column of noise
                       and say nothing. The group heading already does the work
                       the icon was pretending to. */
                  };
                })}
                onRename={!isAdmin ? undefined : async (opt, label) => {
                  try {
                    const res = await api.customerMaster.renameReachOutOutcome(opt.value, label);
                    const next = { key: res.key, label: res.label };
                    setExtraOutcomes(prev => prev.map(x => (x.key === opt.value ? { ...x, label: next.label } : x)));
                    notifyReachOuts();
                    toastRef.current?.(`Renamed to ${next.label}`, "success");
                    return true;
                  } catch {
                    toastRef.current?.("Could not rename that outcome", "error");
                    return false;
                  }
                }}
                onDelete={!isAdmin ? undefined : async (opt) => {
                  try {
                    await api.customerMaster.deleteReachOutOutcome(opt.value);
                    setExtraOutcomes(prev => prev.filter(x => x.key !== opt.value));
                    notifyReachOuts();
                    /* Never leave the form pointing at something that no longer
                       exists — the same fallback the channel delete makes. */
                    /* Fall back to whatever is still THERE, not to a
                       hardcoded "replied" that may itself have been removed. */
                    setOutcome(current => {
                      if (current !== opt.value) return current;
                      const next = allOutcomes.find(x => x.key !== opt.value);
                      return next ? next.key : "";
                    });
                    toastRef.current?.(`${opt.label} removed`, "success");
                    return true;
                  } catch {
                    toastRef.current?.("Could not remove that outcome", "error");
                    return false;
                  }
                }}
                onCreate={async (label) => {
                  try {
                    const res = await api.customerMaster.addReachOutOutcome(label);
                    const added = { key: res.key, label: res.label };
                    setExtraOutcomes(prev => (prev.some(x => x.key === added.key) ? prev : [...prev, added]));
                    notifyReachOuts();
                    toastRef.current?.(`${added.label} added`, "success");
                    return res.key;
                  } catch {
                    toastRef.current?.("Could not add that outcome", "error");
                    return null;
                  }
                }}
              />
            </div>
          </div>

          {/* Notes + submit */}
          <div className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0 flex-1">
              <label className={LABEL} htmlFor="ro-notes">Notes (optional)</label>
              <div className="relative">
                <textarea
                  id="ro-notes" rows={2} value={notes} disabled={!canEdit} maxLength={NOTES_LIMIT}
                  onChange={e => setNotes(e.target.value.slice(0, NOTES_LIMIT))}
                  placeholder="Write a short note... (e.g. Sent catalog, customer liked style, will follow up Thursday...)"
                  className="w-full resize-none rounded-md border border-slate-300 bg-white px-3 py-2 pb-6 text-[12px] text-slate-800 outline-none transition-colors duration-150 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3"
                />
                <span className={`pointer-events-none absolute bottom-2 right-3 font-mono text-[10px] ${notes.length >= NOTES_LIMIT ? "font-bold text-amber-600 dark:text-amber-400" : "text-slate-400 dark:text-dark-text3"}`}>
                  {notes.length}/{NOTES_LIMIT}
                </span>
              </div>
            </div>
            <button
              type="button" onClick={submit} disabled={!canEdit || !loaded || saving}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-blue-600 px-4 text-[12px] font-bold text-white shadow-sm transition-colors duration-150 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:cursor-not-allowed disabled:opacity-50"
             aria-busy={saving}>
              {<Send size={14} />}
              {saving ? "Adding..." : "Add Reach Out"}
            </button>
          </div>
          {saveError && <p role="alert" className="mt-3 text-xs text-red-600 dark:text-red-400">{saveError}</p>}
        </div>
      </div>
      )}

      {/* ── History ────────────────────────────────────────────────── */}
      {/* A fixed floor, so one row and twenty rows give the same sheet. It used
          to size to its contents, so a single entry collapsed the panel to a
          strip. */}
      {variant === "channels" ? null : (
      <div className="flex min-h-[340px] flex-1 flex-col rounded-md border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
        <div ref={historyScroll} className="min-h-0 flex-1 overflow-auto rounded-md" onScroll={event => {
          const element = event.currentTarget;
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 160) loadMore();
        }}>
          {/* Fixed proportions. With auto layout a long note stretched the
              Notes column and pushed Actions to the edge, so the menu button no
              longer sat under its own header. */}
          <PageLoadingBoundary compact loading={loading && !loaded} skeleton={<BodySkeleton name="Reach Outs Bodies" kind="table" labels={["Date","Store","Customer","Channel","Message","Status","Actions"]} rows={4} />}>{<ColorableTable id="ReachOutsBodies-1"><table className="w-full min-w-[900px] table-fixed border-collapse text-left">
            <colgroup>
              {/* Seven columns now, not nine. The width freed by dropping Time
                  and Actions goes to Notes, which is the column people actually
                  read and the one that was being truncated. */}
              {/* The bin takes its own narrow column, and ONLY for admins — the
                  widths shift rather than leaving a dead gutter for everyone
                  else. Notes gives up the room, being the one column that can
                  wrap. */}
              {(showDelete
                ? ["6%", "13%", "13%", "13%", "10%", "14%", "25%", "6%"]
                : ["6%", "14%", "14%", "14%", "11%", "15%", "26%"]
              ).map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-10 bg-dark-bg2 backdrop-blur-md">
              <tr className="border-b-2 border-dark-border">
                <SortHead label="#" />
                <SortHead label="Date" sortKey="occurred_at" tone="indigo" />
                <SortHead label="Reached out By" sortKey="author_name" tone="violet" />
                <SortHead label="Channel" tone="amber" />
                {/* No question marks in a column head. Verified this was NOT
                    an encoding fault — the file is clean UTF-8 and these were
                    literal "?" carried over from the form labels. A header
                    names a column; it does not ask. The FORM above still reads
                    "Did it work?" and "What happened?", which is the wording
                    the director specified. */}
                <SortHead label="Worked" sortKey="worked" tone="sky" />
                <SortHead label="Outcome" sortKey="outcome" tone="rose" />
                <SortHead label="Notes" tone="emerald" />
                {showDelete && <th className="px-2 py-2.5" aria-label="Delete" />}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={showDelete ? 8 : 7} className="px-3 py-12 text-center text-[12px] text-slate-500 dark:text-dark-text3"><></></td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td colSpan={showDelete ? 8 : 7} className="px-3 py-12 text-center">
                    <Send size={26} className="mx-auto mb-2 text-slate-300 dark:text-dark-text3" />
                    <div className="text-[12px] font-semibold text-slate-600 dark:text-dark-text2">{reviewMode ? "No unassigned history remains for this name." : recordStore ? "No reach outs recorded for this record." : "No reach outs confirmed for this store account."}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400 dark:text-dark-text3">{reviewMode ? "Return to Account history to see confirmed entries." : unverifiedCount ? "Historical entries are available for admin review above." : "Add the first one with the form above."}</div>
                  </td>
                </tr>
              ) : (
                sorted.map((r, i) => {
                  const ch = channelByKey[r.channel];
                  /* `outcomeByKey`, not the built-in map: a row logged
                     against an outcome the team added resolved to `undefined`
                     there and fell through to the "-" placeholder, hiding what
                     had actually happened. */
                  const oc = outcomeFor(r.outcome);
                  const stamp = displayStamp(r.occurred_at);
                  return (
                    <tr
                      key={r.id}
                      /* Zebra banding rather than a border per row: on a wide
                         sheet the eye loses the line between Notes and Actions,
                         and a tint tracks across far better than a hairline. */
                      className={`transition-colors duration-150 hover:bg-dark-bg3/50 ${
                        i % 2 ? "bg-slate-50/60 dark:bg-white/[0.02]" : ""
                      } h-10`}
                    >
                      <td className="px-2 py-2 text-center">
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold tracking-tight text-slate-700 dark:bg-dark-bg3 dark:text-dark-text">
                          {total - i}
                        </span>
                      </td>
                      {/* Row values carry the weight Styles Bought and Order
                          Details use — `text-[12.5px] font-semibold` in the
                          primary ink. Assigned sat a tone lighter than Date for
                          no reason: both are facts about the same row, and the
                          muted tone belongs to labels and empties. */}
                      {/* ── The day, and the clock time UNDER it ────────────
                          The time was parsed and then thrown away: the cell
                          showed a bare date, so two reach outs logged four
                          hours apart were indistinguishable, and there was no
                          way to tell that an entry belonged to last night.

                          BOTH ARE ALWAYS THE READER'S OWN LOCAL TIME. A reach
                          out logged from India is stored with the offset it was
                          logged at, so when the same row is opened in the US it
                          is re-rendered at the US clock — and the DAY moves with
                          it, which is the half that used to be wrong.

                          No zone is named. "IST" / "PDT" beside every row was
                          jargon in a column that should read as a plain date,
                          and it answered a question nobody asks: the time shown
                          is your time, always, so there is nothing to
                          disambiguate. An older row carries no zone either, so
                          the column reads the same for every row — the one
                          difference is the hover text. */}
                      <td className="px-2 py-2 text-center text-xs font-semibold tabular-nums text-slate-800 dark:text-dark-text">
                        {stamp.day}
                        {r.legacy_ambiguous && <span className="mt-1 block text-[10px] text-amber-600 dark:text-amber-300" title="This old entry did not record a store account. Confirm an account before including it in dates or counts.">
                          Store/account not confirmed
                          {isAdmin && !recordStore && ownershipTarget?.id === customerId && (
                            <button type="button" disabled={assigningOwner} onClick={() => { setOwnerError(""); setOwnerReason(""); setOwnerAccountId(null); setPendingOwner(r); }}
                              className="mx-auto mt-1 block cursor-pointer rounded px-1 text-[10px] font-semibold underline underline-offset-2 hover:text-amber-800 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:text-amber-100">
                              Confirm store/account
                            </button>
                          )}
                        </span>}
                        {stamp.time && (
                          <span
                            className="mt-0.5 block text-[10.5px] font-medium text-slate-500 dark:text-dark-text3"
                            /* ── Why an old row is marked ──────────────────
                               A row logged before 16 Sep has no offset
                               recorded, so there is no way to know which zone
                               its clock was read off, and converting it would
                               mean inventing one and moving history by up to
                               twelve and a half hours. It is shown exactly as
                               it was typed.

                               It carried a visible "old entry" marker for a
                               few hours and that is gone: the Date column is
                               read at a glance and a second label beside every
                               old row was clutter in the one place that has to
                               stay scannable. The distinction survives where it
                               costs nothing — on hover. */
                            title={
                              stamp.converted
                                ? "Shown in your own local time, wherever you are opening this from."
                                : "Logged before reach outs recorded a timezone, so this is shown exactly as it was typed and is not converted."
                            }
                          >
                            {stamp.time}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-center text-xs font-semibold text-slate-800 dark:text-dark-text">
                        {r.assignees?.length ? (
                          <span className="mx-auto flex max-w-full flex-wrap justify-center gap-1">
                            {r.assignees.map(name => <span key={name} className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"><UserRound size={11} />{name}</span>)}
                          </span>
                        ) : r.author_name}
                      </td>
                      <td className="px-2 py-2 text-center">
                        {ch ? (
                          <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] ${ch.pill}`}>
                            <ch.Icon size={12} className="shrink-0" />
                            {ch.label}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400 dark:text-dark-text3">{r.channel}</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-center">
                        <span className={`inline-flex min-w-[52px] items-center justify-center rounded-md border px-2.5 py-1 text-[11px] font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] ${
                          r.worked
                            ? "border-green-500/30 bg-green-500/15 text-green-700 dark:text-green-300"
                            : "border-red-500/30 bg-red-500/15 text-red-700 dark:text-red-300"
                        }`}>
                          {r.worked ? "Yes" : "No"}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-center">
                        {oc ? (
                          <span className={`inline-flex items-center rounded-md border px-2.5 py-1 text-[11px] font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] ${oc.pill}`}>
                            {oc.label}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400 dark:text-dark-text3">-</span>
                        )}
                      </td>
                      {/* Centred like every other column. Left-aligned, a short
                          note floated against the Outcome pill and read as
                          though it belonged to its neighbour. */}
                      <td className="px-2 py-2 text-center align-middle text-xs font-semibold leading-snug text-slate-700 dark:text-dark-text2">
                        <span className="mx-auto block break-words">
                          {r.notes || <span className="text-slate-300 dark:text-dark-text3">-</span>}
                        </span>
                      </td>

                      {/* ── Delete, admins only ──────────────────────────
                          A logged reach out is a record of something that
                          happened, so removing one is an administrative act —
                          the same rule the channel, outcome and assignee bins
                          on this tab already follow, and the same rule the
                          server enforces on its own.

                          Managers, employees and plain users get no column at
                          all rather than a disabled bin: a control you can see
                          and cannot use only advertises what you are missing.

                          The bin is always visible, not hover-revealed. Hover
                          controls are unreachable by touch and by keyboard
                          until focused, and this table is read on tablets. */}
                      {showDelete && (
                        <td className="px-2 py-2 text-center align-middle">
                          <button
                            type="button"
                            onClick={() => setPendingDelete(r)}
                            disabled={deletingId === r.id}
                            title="Delete this reach out"
                            aria-label={`Delete the reach out from ${stamp.day}`}
                            className="grid h-7 w-7 cursor-pointer place-items-center rounded-md text-slate-400 transition-colors duration-150 hover:bg-rose-500/10 hover:text-rose-500 disabled:cursor-not-allowed disabled:opacity-40 dark:text-dark-text3"
                           aria-busy={deletingId === r.id}>
                            {<Trash2 size={13} />}
                          {deletingId === r.id && <span className="sr-only">Working…</span>}</button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table></ColorableTable>}</PageLoadingBoundary>
        </div>
        {loadError && <p role="alert" className="px-3 py-2 text-xs text-red-600 dark:text-red-300">{loadError} <button type="button" className="underline" onClick={() => void load()}>Retry</button></p>}
        {loading && loaded && <p role="status" className="px-3 py-2 text-xs text-slate-500 dark:text-dark-text3">Loading reach outs...</p>}

      </div>
      )}

      {/* Portalled to the body, so it is unaffected by the scrolling popup it
          is rendered inside. */}
      {/* A yes/no question, asked as one.

          This used to open `ToolDeleteDialog`, which is built for removing a
          tool from a board: its real choice is cached-vs-permanent removal, so
          with nothing cached to offer it drew one tall card reading "Permanent
          deletion" and a Cancel underneath — three weights of control, and the
          word "permanent" twice, for a question that is just yes or no. */}
      <ConfirmDialog
        open={pendingOwner !== null}
        title="Confirm this reach-out's store/account"
        size="md"
        confirmLabel="Confirm account"
        cancelLabel="Cancel"
        busyLabel="Linking..."
        busy={assigningOwner}
        canConfirm={ownershipTarget?.id === customerId && Boolean(selectedOwnerAccount) && Boolean(ownerReason.trim())}
        detail={<>
          <label className="block text-left font-semibold">Store/account
            <select className={`${CONTROL} mt-1`} value={ownerAccountId ?? ""} disabled={assigningOwner}
              onChange={event => { setOwnerAccountId(Number(event.target.value)); setOwnerError(""); }}>
              <option value="" disabled>Select the confirmed account</option>
              {ownerAccounts.map(account => <option key={account.id} value={account.id}>
                {account.store} · {account.customer_email || account.customer_company || account.customer_phone || account.customer_name}{account.shopify_top_order_name ? ` · ${account.shopify_top_order_name}` : ""}
              </option>)}
            </select>
          </label>
          {ownershipCandidatesTotal > ownerAccounts.length && <span className="mt-1 block">Showing {ownerAccounts.length} of {ownershipCandidatesTotal} accounts. You can also open the exact account from the dashboard.</span>}
          <span className="mt-2 block font-semibold">{selectedOwnerAccount?.customer_name} · {selectedOwnerAccount?.store}</span>
          <span className="block">{[selectedOwnerAccount?.customer_company, selectedOwnerAccount?.customer_email, selectedOwnerAccount?.customer_phone].filter(Boolean).join(" · ")}</span>
          <span className="block">Latest order: {selectedOwnerAccount?.last_order_date || "Date unavailable"}{selectedOwnerAccount?.shopify_top_order_name ? ` · ${selectedOwnerAccount.shopify_top_order_name}` : ""}</span>
          <span className="mt-2 block">{pendingOwner && `${displayStamp(pendingOwner.occurred_at).day} · ${pendingOwner.author_name} · ${pendingOwner.channel}`}</span>
          {pendingOwner?.notes && <span className="block">{pendingOwner.notes}</span>}
          <span className="mt-2 block">Check the store and contact details. Dates are context only. This entry will count only for the selected store account.</span>
          <label className="mt-3 block text-left font-semibold">How was this account confirmed?
            <textarea className={`${CONTROL} mt-1 h-auto py-2`} rows={2} maxLength={500} value={ownerReason} disabled={assigningOwner}
              placeholder="For example: original sender confirmed the recipient and store."
              onChange={event => setOwnerReason(event.target.value)} />
          </label>
          {ownerError && <span role="alert" className="mt-2 block text-red-600 dark:text-red-400">{ownerError}</span>}
        </>}
        onConfirm={() => void confirmOwner()}
        onCancel={() => { if (!assigningOwner) setPendingOwner(null); }}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Do you want to delete?"
        busy={deletingId !== null}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
