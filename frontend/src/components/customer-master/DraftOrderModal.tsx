import { PopupHeader } from "../ui/PopupHeader";
import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
/* ── One drafted order, opened in full ─────────────────────────────────
   A wholesale draft is built by hand in Shopify admin, invoiced, and then
   settled in a single lump — so the order that lands carries ONE custom line
   ("Draft Order D735", quantity 1, at the full total) and the Styles Bought
   sheet has no way to show the forty-seven dresses behind it. This dialog is
   where that order is opened back up: every piece, every payment attempt
   including the declines, every return, every shipment.

   It is sized by the same hook as the customer popup and remembers its own
   box, so the two dialogs feel like one product rather than two. It is also
   held BETWEEN THE RAILS — Layout publishes `--tdo-sidebar-w`, PanelHost
   `--tdo-right-panel-w` — so the department sidebar and the Tools panel stay
   visible and clickable behind it. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, FileText, Package, CreditCard, RotateCcw, Truck, AlertTriangle, Info, ExternalLink, CheckCircle2, XCircle, Clock, Calendar, Hash, Layers, Store, CornerUpLeft, MapPin, PackageCheck, Ship } from "lucide-react";
import { RESIZE_HANDLES, useResizableDialog } from "./useResizableDialog";
import type {
  DraftMoneyView, DraftOrderDetail, DraftOrderLine, DraftOrderPayment,
} from "../../lib/api";

export interface DraftModalState {
  loading: boolean;
  error: string;
  data: DraftOrderDetail | null;
}

interface Props {
  open: boolean;
  store: string;
  draftRef: string;
  orderName: string;
  state: DraftModalState | undefined;
  onClose: () => void;
  onRetry: () => void;
  /** The page's Shopify CDN resizer, passed in so a thumbnail here costs the
   *  same few KB it costs in the sheet. */
  thumbUrl: (url: string | null | undefined, cssPx: number) => string;
  onZoom: (src: string, title: string) => void;
  imagePreviewOpen?: boolean;
}

type TabKey = "items" | "payments" | "refunds" | "shipping";

const num = (value: number) =>
  value.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

/* ── Column headers ────────────────────────────────────────────────
   Per the company design system a table header is a contextual pill, not grey
   micro-caps. Each column keeps its own tone so the eye finds Price and Qty
   without reading the words, and every pill is the same height and radius so
   the header row reads as one band. */
const COLUMN_TONE: Record<string, string> = {
  slate:   "border-slate-300/70 bg-slate-100/80 text-slate-600 dark:border-dark-border dark:bg-dark-bg3/70 dark:text-dark-text2",
  indigo:  "border-indigo-400/35 bg-indigo-500/[0.12] text-indigo-700 dark:text-indigo-300",
  violet:  "border-violet-400/35 bg-violet-500/[0.12] text-violet-700 dark:text-violet-300",
  amber:   "border-amber-400/40 bg-amber-500/[0.14] text-amber-800 dark:text-amber-300",
  emerald: "border-emerald-400/35 bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300",
  sky:     "border-sky-400/35 bg-sky-500/[0.12] text-sky-700 dark:text-sky-300",
  rose:    "border-rose-400/35 bg-rose-500/[0.12] text-rose-700 dark:text-rose-300",
};

/** A column header.
 *
 *  `text-center` only centres INLINE content, and the pill is an inline-flex
 *  BOX — on a wide column that box can still sit hard left, which is exactly
 *  how a header row ends up looking half-aligned. The pill is wrapped in a
 *  flex container so the box itself is centred whatever width the column
 *  takes, and every pill is given the same height and radius so the row reads
 *  as one band rather than nine chips of assorted size. */
function ColumnHead({ label, tone = "slate", align = "center" }: { label: string; tone?: string; align?: "center" | "left" }) {
  return (
    <th className="sticky top-0 z-10 bg-dark-bg2 px-2 pb-2 pt-2.5 align-middle">
      <div className={`flex w-full items-center ${align === "left" ? "justify-start" : "justify-center"}`}>
        <span
          className={`inline-flex h-[23px] shrink-0 items-center justify-center whitespace-nowrap rounded-md border px-3 text-[9px] font-bold uppercase leading-none tracking-[0.11em] shadow-sm ${
            COLUMN_TONE[tone] || COLUMN_TONE.slate
          }`}
        >
          {label}
        </span>
      </div>
    </th>
  );
}

/** One money figure. Dollars lead, because every total in this dashboard is in
 *  dollars; when the customer was charged in another currency that amount is
 *  named underneath, the way Shopify's own order page states it. Never the same
 *  number twice wearing two symbols. */
function Money({ usd, amount, currency, size = "sm" }: { usd?: number | null; amount: number; currency: string; size?: "sm" | "lg" }) {
  const foreign = String(currency || "USD").toUpperCase() !== "USD";
  const lead = foreign && usd != null ? usd : foreign ? amount : (usd ?? amount);
  const leadCode = foreign && usd != null ? "USD" : String(currency || "USD").toUpperCase();
  return (
    <span className="inline-flex flex-col items-center">
      <span
        className={`inline-flex items-baseline gap-1.5 rounded-md border px-2.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] ${
          leadCode === "USD"
            ? "border-emerald-400/30 bg-emerald-500/10"
            : "border-violet-400/35 bg-violet-500/10"
        }`}
      >
        <span className={`text-[9px] font-bold tracking-wider ${
          leadCode === "USD" ? "text-emerald-700/70 dark:text-emerald-300/70" : "text-violet-600 dark:text-violet-300"
        }`}>
          {leadCode}
        </span>
        <span className={`font-mono font-bold tabular-nums tracking-tight ${size === "lg" ? "text-[15px]" : "text-[12.5px]"} ${
          leadCode === "USD" ? "text-emerald-700 dark:text-emerald-300" : "text-violet-800 dark:text-violet-200"
        }`}>
          {num(lead)}
        </span>
      </span>
      {foreign && usd != null && (
        <span className="mt-0.5 font-mono text-[9.5px] font-semibold text-dark-text3">
          {num(amount)} {String(currency).toUpperCase()} charged
        </span>
      )}
    </span>
  );
}

function MoneyView({ view, size }: { view: DraftMoneyView | undefined; size?: "sm" | "lg" }) {
  if (!view) return <span className="text-[11px] text-dark-text3">-</span>;
  return <Money usd={view.usd} amount={view.amount} currency={view.currency} size={size} />;
}

/** "2026-05-04T14:32:22Z" -> "May 4, 2026 · 2:32 PM", built from the parts.
 *  Going through `Date` would let a late-evening timestamp slide onto the wrong
 *  day for anyone west of Greenwich. */
function stamp(iso: string | null | undefined, withTime = true): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(iso || ""));
  if (!m) return "-";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = `${months[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
  if (!withTime || !m[4]) return day;
  const hour24 = Number(m[4]);
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${day} · ${hour12}:${m[5]} ${hour24 < 12 ? "AM" : "PM"}`;
}

const STATUS_TONE: Record<string, string> = {
  SUCCESS: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  PAID: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  FULFILLED: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  COMPLETED: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  FAILURE: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  ERROR: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  VOIDED: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  REFUNDED: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  PARTIALLY_REFUNDED: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  PENDING: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  UNFULFILLED: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  INVOICE_SENT: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  OPEN: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
};

function StatusChip({ value }: { value: string | null | undefined }) {
  const key = String(value || "").toUpperCase();
  if (!key) return null;
  const tone = STATUS_TONE[key] || "border-dark-border bg-dark-bg3/70 text-dark-text2";
  return (
    <span className={`inline-flex h-[23px] items-center rounded-md border px-2.5 text-[9px] font-bold uppercase tracking-[0.11em] ${tone}`}>
      {key.replace(/_/g, " ")}
    </span>
  );
}

/** A headline figure. Deliberately quiet plates: the numbers are the loud part,
 *  and six saturated blocks would compete with the table beneath them. */
function Stat({ label, tone = "slate", children }: { label: string; tone?: string; children: React.ReactNode }) {
  const tones: Record<string, string> = {
    slate: "border-dark-border bg-dark-bg3/40",
    violet: "border-violet-500/20 bg-violet-500/[0.06]",
    emerald: "border-emerald-500/20 bg-emerald-500/[0.06]",
    amber: "border-amber-500/25 bg-amber-500/[0.07]",
    sky: "border-sky-500/20 bg-sky-500/[0.06]",
    rose: "border-rose-500/25 bg-rose-500/[0.07]",
  };
  return (
    <div className={`flex min-w-0 flex-col items-center gap-1.5 rounded-md border px-3 py-2.5 ${tones[tone] || tones.slate}`}>
      <span className="truncate text-[9px] font-bold uppercase tracking-[0.11em] text-dark-text3">{label}</span>
      <span className="flex min-h-[26px] items-center">{children}</span>
    </div>
  );
}

/** A product thumbnail that copes with a dead CDN link. Wholesale drafts often
 *  reference styles that have since been deleted from Shopify, and their old
 *  image URLs keep resolving to nothing — which the browser draws as a torn
 *  page. An empty crate is the honest answer, so a failed load swaps to one. */
function Thumb({ src, alt, px, onZoom, thumbUrl }: {
  src: string | null; alt: string; px: number;
  onZoom?: () => void; thumbUrl: (url: string | null | undefined, cssPx: number) => string;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);
  const box = px === 44 ? "h-11 w-11" : "h-9 w-9";
  if (!src || broken) {
    return <span className={`mx-auto grid ${box} place-items-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3`}><Package size={px === 44 ? 14 : 12} /></span>;
  }
  return (
    <img
      src={thumbUrl(src, px)}
      alt={alt}
      loading="lazy"
      onError={() => setBroken(true)}
      onClick={onZoom}
      className={`mx-auto ${box} rounded-md object-cover ring-1 ring-dark-border transition-shadow duration-150 ${onZoom ? "cursor-zoom-in hover:shadow-md" : ""}`}
    />
  );
}

export function DraftOrderModal({
  open, store, draftRef, orderName, state, onClose, onRetry, thumbUrl, onZoom, imagePreviewOpen = false,
}: Props) {
  /* The customer popup's own sizing hook, on its own storage key — same default
     box, same eight drag handles, and each dialog remembers its own size. */
  const dialog = useResizableDialog(true, "tdo.wlist.draftDialogSize.v2");
  /* Mounted first, animated a frame later: a CSS transition cannot run from a
     state the element never had, so setting the end class in the same paint
     would simply snap. */
  const [shown, setShown] = useState(false);
  const [tab, setTab] = useState<TabKey>("items");
  const [itemQuery, setItemQuery] = useState("");
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) { setShown(false); return; }
    setTab("items");
    setItemQuery("");
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, [open, store, draftRef, orderName]);

  useEffect(() => {
    if (!open || imagePreviewOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    closeRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose, imagePreviewOpen]);

  const data = state?.data || null;
  const draft = data?.draft || null;
  const order = data?.order || null;
  const lines: DraftOrderLine[] = useMemo(() => draft?.products || [], [draft]);

  /* One box, because a ninety-line draft is not something anyone scrolls
     hunting for a size. Matches style, SKU, product name and colourway at once. */
  const visibleLines = useMemo(() => {
    const q = itemQuery.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter(line =>
      [line.style_number, line.sku, line.title, line.color, line.size, line.variant_title]
        .some(field => String(field || "").toLowerCase().includes(q)),
    );
  }, [lines, itemQuery]);

  const valueOf = (line: DraftOrderLine) => {
    const foreign = Boolean(line.paid_currency) && line.paid_currency !== "USD";
    return (foreign ? line.paid_price : line.price) * (line.quantity || 0);
  };
  const shownUnits = useMemo(() => visibleLines.reduce((sum, l) => sum + (l.quantity || 0), 0), [visibleLines]);
  const shownValue = useMemo(() => visibleLines.reduce((sum, l) => sum + valueOf(l), 0), [visibleLines]);
  const linesTotal = useMemo(() => lines.reduce((sum, l) => sum + valueOf(l), 0), [lines]);
  const lineCurrency = lines.find(l => l.paid_currency && l.paid_currency !== "USD")?.paid_currency || "USD";

  /* Some drafts report a subtotal of zero even though every line is priced —
     WDO's D480 is sixty-seven lines at CAD 55.00 and Shopify still returns 0.
     Showing that beside a footer reading CAD 3,685 is a flat contradiction, so
     when the draft states no subtotal the lines are added up and the tile says
     which figure is on screen. */
  const subtotalReported = Boolean(draft?.draft_subtotal) || Boolean(draft?.draft_paid_subtotal);

  const refundedUnits = useMemo(
    () => (order?.refunds || []).reduce((sum, refund) => sum + refund.item_count, 0),
    [order],
  );

  const tabs = useMemo(() => ([
    { key: "items" as TabKey, label: "Items", icon: Package, count: lines.length },
    { key: "payments" as TabKey, label: "Payments", icon: CreditCard, count: order?.payments?.length || 0 },
    { key: "refunds" as TabKey, label: "Returns", icon: RotateCcw, count: order?.refunds?.length || 0 },
    { key: "shipping" as TabKey, label: "Shipping", icon: Truck, count: order?.fulfillments?.length || 0 },
  ]), [lines.length, order]);

  const handleBackdrop = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  }, [onClose]);

  if (!open) return null;

  /* Into <body>, not into the page. A `position: fixed` box is viewport-
     relative only while no ancestor establishes a containing block, and this
     dialog is opened from a table nested deep inside a scroller — which is how
     the sheet behind it stayed visible along the top edge. */
  return createPortal(
    <div
      className={`fixed inset-y-0 z-[205] flex items-center justify-center p-2 transition-opacity duration-200 motion-reduce:transition-none sm:p-3 ${
        shown ? "opacity-100" : "opacity-0"
      } bg-slate-900/60 backdrop-blur-lg backdrop-saturate-150 dark:bg-slate-950/75`}
      style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }}
      onClick={handleBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label={`Drafted order ${draftRef}`}
    >
      <div
        ref={dialog.ref}
        /* Rises and settles. `transform` and `opacity` only, so the compositor
           handles it and nothing around it reflows. The transition is dropped
           while a resize handle is held, or every pointer move would animate
           against itself. */
        className={`relative flex flex-col overflow-hidden rounded-md border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/40 ${
          dialog.resizing ? "" : "transition-all duration-300 ease-out motion-reduce:transition-none"
        } ${shown ? "translate-y-0 scale-100 opacity-100" : "translate-y-3 scale-[0.985] opacity-0"}`}
        style={{ width: dialog.size.w, height: dialog.size.h, maxWidth: "100%", maxHeight: "100%" }}
        onClick={e => e.stopPropagation()}
      >
        {RESIZE_HANDLES.map(h => (
          <div
            key={h.dir}
            onPointerDown={e => dialog.start(e, h.dir)}
            className={`absolute z-30 ${h.className}`}
          />
        ))}

        {/* ── Header ─────────────────────────────────────────────── */}
        <PopupHeader navigation={          <button
            type="button"
            onClick={onClose}
            title="Back to the customer"
            aria-label="Back to the customer"
            className="group/back mr-0.5 inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-500/10 pl-1.5 pr-2 text-indigo-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] transition-all duration-200 ease-out hover:-translate-x-0.5 hover:border-indigo-500/60 hover:bg-indigo-500/20 hover:shadow-[0_4px_14px_-6px_rgba(99,102,241,0.75)] active:translate-x-0 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-300 motion-reduce:transform-none motion-reduce:transition-none"
          >
            <CornerUpLeft
              size={13}
              className="shrink-0 transition-transform duration-200 ease-out group-hover/back:-translate-x-0.5 motion-reduce:transform-none"
            />
            {/* Opens out on hover rather than sitting there permanently: the
                header is a dense band of chips and a fifth word competing with
                them would cost more than it explains. */}
            <span className="max-w-0 overflow-hidden whitespace-nowrap text-[10px] font-bold opacity-0 transition-all duration-200 ease-out group-hover/back:max-w-[64px] group-hover/back:opacity-100 motion-reduce:transition-none">
              Back
            </span>
          </button>} crumbs="Customer draft order" kind={<span className="tm-pillbtn"><FileText size={13} />Draft order</span>} title={<h2 className="tm-ttl">{draftRef}</h2>} status={<StatusChip value={draft?.draft_status} />} subtitle={<span className="flex flex-wrap items-center gap-2">          {orderName && (
            <span className="inline-flex h-[23px] items-center gap-1 rounded-md border border-dark-border bg-dark-bg3 px-2 font-mono text-[11px] font-bold text-dark-text">
              <Hash size={10} className="opacity-55" />
              {orderName.replace(/^#/, "")}
            </span>
          )}
          <span className="inline-flex h-[23px] items-center gap-1 rounded-md border border-violet-500/30 bg-violet-500/10 px-2 text-[9px] font-bold uppercase tracking-[0.11em] text-violet-700 dark:text-violet-300">
            <Store size={9.5} />
            {store}
          </span>
          {order?.created_at && (
            <span className="inline-flex h-[23px] items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 font-mono text-[10px] font-bold text-sky-700 dark:text-sky-300">
              <Calendar size={10} className="opacity-70" />
              {stamp(order.created_at, false)}
            </span>
          )}
          <StatusChip value={order?.financial_status} />
          <StatusChip value={order?.fulfillment_status} />

</span>} review={{ kind: "draft_order", label: "Draft order" }} actions={<>            {data?.cached && (
              /* Says plainly that this painted from local disk rather than a
                 fresh read, so a figure that looks stale can be explained
                 instead of doubted. */
              <span
                className="hidden h-[23px] items-center gap-1 rounded-md border border-dark-border bg-dark-bg3/60 px-2 text-[9px] font-semibold text-dark-text3 sm:inline-flex"
                title={data.age_seconds != null ? `Read from Shopify ${Math.max(1, Math.round(data.age_seconds / 60))} min ago` : "Served from the local store"}
              >
                <Clock size={9} /> saved copy
              </span>
            )}
            {draft?.invoice_url && (
              /* The invoice is the document this whole order came from — the
                 thing a rep forwards when a customer asks what they bought. It
                 gets a real button, not a grey link tucked in a corner. */
              <a
                href={draft.invoice_url}
                target="_blank"
                rel="noreferrer"
                title={`Open the Shopify invoice for ${draftRef}`}
                className="inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 text-[10.5px] font-bold text-indigo-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-colors duration-150 hover:bg-indigo-500/25 dark:text-indigo-200"
              >
                <ExternalLink size={11} />
                Invoice
              </a>
            )}
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close drafted order"
              className="cursor-pointer rounded-md p-1.5 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
            >
              <X size={15} />
            </button>
</>} />

        {/* ── Body ───────────────────────────────────────────────── */}
        {<PageLoadingBoundary loading={!!(state?.loading)} skeleton={<BodySkeleton name="Draft Order" kind="list" avatar rows={4} />}>{state?.loading ? null : state?.error ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <AlertTriangle size={20} className="text-rose-600 dark:text-rose-400" />
            <div className="max-w-md text-[12px] text-rose-700 dark:text-rose-300">{state.error}</div>
            <button
              type="button"
              onClick={onRetry}
              className="cursor-pointer rounded-md border border-dark-border bg-dark-bg3 px-3 py-1.5 text-[11px] font-bold text-dark-text transition-colors duration-150 hover:bg-dark-bg3/70"
            >
              Try again
            </button>
          </div>
        ) : data && data.found === false ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <Info size={20} className="text-amber-600 dark:text-amber-400" />
            <div className="max-w-md text-[12px] text-amber-800 dark:text-amber-300">{data.reason || `Shopify no longer holds a draft named ${draftRef}.`}</div>
          </div>
        ) : (
          <>
            {/* Headline figures */}
            <div className="shrink-0 border-b border-dark-border px-4 py-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <Stat label="Pieces" tone="sky">
                  <span className="font-mono text-[16px] font-bold text-sky-700 dark:text-sky-300">
                    {(draft?.draft_item_count || 0).toLocaleString()}
                  </span>
                </Stat>
                <Stat label="Lines" tone="violet">
                  <span className="font-mono text-[16px] font-bold text-violet-700 dark:text-violet-300">
                    {(draft?.draft_line_count || 0).toLocaleString()}
                  </span>
                </Stat>
                <Stat label={subtotalReported ? "Draft subtotal" : "Items total"} tone="emerald">
                  {subtotalReported
                    ? <Money usd={draft?.draft_subtotal} amount={draft?.draft_paid_subtotal ?? 0} currency={draft?.draft_currency || "USD"} size="lg" />
                    : <Money amount={linesTotal} currency={lineCurrency} size="lg" />}
                </Stat>
                <Stat label="Order settled" tone="emerald">
                  <MoneyView view={order?.total} size="lg" />
                </Stat>
                <Stat label="Returned" tone={refundedUnits > 0 || (order?.refunded?.amount || 0) > 0 ? "amber" : "slate"}>
                  <span className="flex flex-col items-center">
                    <MoneyView view={order?.refunded} />
                    {refundedUnits > 0 && (
                      <span className="mt-0.5 text-[9.5px] font-bold text-amber-700 dark:text-amber-400">
                        {refundedUnits} of {draft?.draft_item_count || 0} pieces back
                      </span>
                    )}
                  </span>
                </Stat>
                <Stat label="Card attempts" tone={(order?.attempts_failed || 0) > 0 ? "rose" : "slate"}>
                  <span className="flex flex-col items-center">
                    <span className="font-mono text-[16px] font-bold text-dark-text">{order?.attempts_total || 0}</span>
                    {(order?.attempts_failed || 0) > 0 && (
                      <span className="mt-0.5 text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                        {order?.attempts_failed} declined
                      </span>
                    )}
                  </span>
                </Stat>
              </div>
              {draft?.truncated && (
                <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                  <Info size={11} className="mt-px shrink-0" />
                  Shopify returns at most 250 lines per draft. This one holds more, so the list below stops short.
                </div>
              )}
              {draft && !draft.detail_available && (
                <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                  <Info size={11} className="mt-px shrink-0" />
                  Shopify answered the summary but refused the detailed field set, so the totals are known and the piece list is not.
                </div>
              )}
            </div>

            {/* Tabs */}
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-dark-border px-4">
              {tabs.map(({ key, label, icon: Icon, count }) => {
                const active = tab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTab(key)}
                    aria-pressed={active}
                    className={`relative inline-flex cursor-pointer items-center gap-1.5 px-3 py-2.5 text-[11px] font-bold transition-colors duration-150 ${
                      active ? "text-dark-text" : "text-dark-text3 hover:text-dark-text2"
                    }`}
                  >
                    <Icon size={12} />
                    {label}
                    <span className={`rounded-md px-1.5 py-0.5 font-mono text-[9.5px] ${
                      active ? "bg-amber-500/20 text-amber-800 dark:text-amber-300" : "bg-dark-bg3 text-dark-text3"
                    }`}>
                      {count}
                    </span>
                    {/* One underline per tab that scales in, rather than one bar
                        being flown across — nothing to keep in sync. */}
                    <span
                      className={`absolute inset-x-2 bottom-0 h-[2px] origin-left rounded-sm bg-amber-500 transition-transform duration-200 motion-reduce:transition-none ${
                        active ? "scale-x-100" : "scale-x-0"
                      }`}
                    />
                  </button>
                );
              })}
              {tab === "items" && lines.length > 8 && (
                <div className="ml-auto py-1.5">
                  <input
                    value={itemQuery}
                    onChange={e => setItemQuery(e.target.value)}
                    placeholder="Find a style, SKU or colour"
                    aria-label="Filter drafted items"
                    className="h-8 w-[210px] rounded-md border border-dark-border bg-dark-bg px-2.5 text-[11px] font-semibold text-dark-text outline-none transition-colors duration-150 placeholder:font-normal placeholder:text-dark-text3 hover:border-amber-500/40 focus:border-amber-500/50"
                  />
                </div>
              )}
            </div>

            {/* The one scroll region in this dialog. */}
            <div className="min-h-0 flex-1 overflow-auto">
              {tab === "items" && (
                <div className="overflow-x-auto">
                  <ColorableTable id="customer-master-DraftOrderModal-1"><table className="w-full min-w-[900px] table-fixed border-collapse text-left">
                    {/* Declared widths rather than automatic ones: with `auto`
                        the Product column absorbs the slack and every other
                        header drifts off centre as soon as one draft holds a
                        longer name than the next. */}
                    <colgroup>
                      {["4%", "7%", "9%", "15%", "27%", "13%", "9%", "6%", "10%"].map((w, i) => (
                        <col key={i} style={{ width: w }} />
                      ))}
                    </colgroup>
                    <thead>
                      <tr className="border-b-2 border-dark-border">
                        <ColumnHead label="#" />
                        <ColumnHead label="Image" tone="indigo" />
                        <ColumnHead label="Style" tone="violet" />
                        <ColumnHead label="SKU" />
                        {/* Centred like the other eight. It was the one header left aligned
                            to its data, which made it the one plate out of step on an
                            otherwise even band — the column is wide, so a left-set plate
                            floated a long way from the cells it names. The CELLS stay
                            left-aligned: a product title is prose of varying length, and
                            centring those would leave every row ragged. */}
                        <ColumnHead label="Product" />
                        <ColumnHead label="Colour / Size" tone="amber" />
                        <ColumnHead label="Price" tone="emerald" />
                        <ColumnHead label="Qty" tone="sky" />
                        <ColumnHead label="Line total" tone="emerald" />
                      </tr>
                    </thead>
                    <tbody>
                      {visibleLines.map((item, index) => {
                        const foreign = Boolean(item.paid_currency) && item.paid_currency !== "USD";
                        const unit = foreign ? item.paid_price : item.price;
                        const code = foreign ? item.paid_currency : "USD";
                        return (
                          <tr key={`${item.sku || item.title}-${index}`} className="border-t border-dark-border/50 transition-colors duration-150 hover:bg-dark-bg3/50 h-10">
                            <td className="px-2 py-2 text-center font-mono text-[10px] text-dark-text3">{index + 1}</td>
                            <td className="px-2 py-2 text-center">
                              <Thumb src={item.image_url} alt={item.title} px={44} thumbUrl={thumbUrl}
                                     onZoom={item.image_url ? () => onZoom(item.image_url as string, item.title) : undefined} />
                            </td>
                            <td className="px-2 py-2 text-center">
                              {item.style_number ? (
                                <span className="inline-block rounded-md border border-violet-500/25 bg-violet-500/10 px-2 py-0.5 font-mono text-[11px] font-bold text-violet-700 dark:text-violet-300">
                                  {item.style_number}
                                </span>
                              ) : (
                                <span className="text-[11px] text-dark-text3">-</span>
                              )}
                            </td>
                            <td className="px-2 py-2 text-center font-mono text-[10.5px] text-dark-text2">{item.sku || "-"}</td>
                            <td className="px-2 py-2 text-[11px] leading-snug text-dark-text" title={item.title}>
                              <span className="line-clamp-2">{item.title}</span>
                            </td>
                            <td className="px-2 py-2 text-center">
                              {item.color || item.size ? (
                                <span className="inline-flex flex-wrap items-center justify-center gap-1">
                                  {item.color && <span className="rounded-md border border-dark-border bg-dark-bg3/70 px-1.5 py-0.5 text-[10px] font-semibold text-dark-text2">{item.color}</span>}
                                  {item.size && <span className="rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-700 dark:text-sky-300">{item.size}</span>}
                                </span>
                              ) : (
                                <span className="text-[11px] text-dark-text3">{item.variant_title || "-"}</span>
                              )}
                            </td>
                            <td className="px-2 py-2 text-center"><Money amount={unit} currency={code} /></td>
                            <td className="px-2 py-2 text-center font-mono text-xs font-bold text-dark-text">{item.quantity}</td>
                            <td className="px-2 py-2 text-center"><Money amount={unit * (item.quantity || 0)} currency={code} /></td>
                          </tr>
                        );
                      })}
                      {visibleLines.length === 0 && (
                        <tr>
                          <td colSpan={9} className="px-3 py-12 text-center text-[11px] text-dark-text3">
                            {itemQuery ? `No line in ${draftRef} matches "${itemQuery}".` : `Shopify returned no lines for ${draftRef}.`}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table></ColorableTable>
                </div>
              )}

              {tab === "payments" && (
                <div className="space-y-2 p-3">
                  {(order?.payments || []).length === 0 && (
                    <div className="py-12 text-center text-[11px] text-dark-text3">Shopify holds no transaction record for {orderName || "this order"}.</div>
                  )}
                  {(order?.payments || []).map((pay: DraftOrderPayment, index) => {
                    const failed = pay.status.toUpperCase() === "FAILURE";
                    return (
                      <div
                        key={pay.id || index}
                        className={`flex flex-wrap items-center gap-2.5 rounded-md border px-3 py-2.5 ${
                          failed ? "border-rose-500/25 bg-rose-500/[0.05]" : "border-emerald-500/25 bg-emerald-500/[0.05]"
                        }`}
                      >
                        {failed
                          ? <XCircle size={14} className="shrink-0 text-rose-600 dark:text-rose-400" />
                          : <CheckCircle2 size={14} className="shrink-0 text-emerald-600 dark:text-emerald-400" />}
                        <div className="min-w-[160px]">
                          <div className="font-mono text-[11px] font-bold text-dark-text">{stamp(pay.processed_at)}</div>
                          <div className="text-[9.5px] font-semibold uppercase tracking-[0.11em] text-dark-text3">{pay.kind}</div>
                        </div>
                        <StatusChip value={pay.status} />
                        {pay.card_company && (
                          <span className="inline-flex h-[23px] items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg3/70 px-2">
                            <CreditCard size={10} className="text-dark-text3" />
                            <span className="text-[10px] font-bold text-dark-text2">{pay.card_company}</span>
                            {pay.card_number && <span className="font-mono text-[10px] text-dark-text3">{pay.card_number}</span>}
                          </span>
                        )}
                        {pay.gateway && (
                          <span className="inline-flex h-[23px] items-center rounded-md border border-dark-border bg-dark-bg3/50 px-2 text-[9.5px] font-semibold text-dark-text3">{pay.gateway}</span>
                        )}
                        {pay.wallet && (
                          <span className="inline-flex h-[23px] items-center rounded-md border border-sky-500/25 bg-sky-500/10 px-2 text-[9.5px] font-bold text-sky-700 dark:text-sky-300">{pay.wallet}</span>
                        )}
                        {pay.test && (
                          <span className="inline-flex h-[23px] items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 text-[9.5px] font-bold text-amber-800 dark:text-amber-300">TEST</span>
                        )}
                        {pay.error_code && (
                          <span className="inline-flex h-[23px] items-center rounded-md border border-rose-500/30 bg-rose-500/10 px-2 font-mono text-[9.5px] font-bold text-rose-700 dark:text-rose-300">{pay.error_code}</span>
                        )}
                        <div className="ml-auto"><Money usd={pay.usd} amount={pay.amount} currency={pay.currency} /></div>
                      </div>
                    );
                  })}
                  {(order?.attempts_failed || 0) > 0 && (
                    /* Why this tab is worth opening: a wholesale customer whose
                       card was declined three times before one went through is
                       a phone call, not a footnote. */
                    <div className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-[10.5px] font-semibold text-amber-800 dark:text-amber-300">
                      <Info size={11} className="mt-px shrink-0" />
                      {order?.attempts_failed} of {order?.attempts_total} attempts were declined before this order settled.
                    </div>
                  )}
                </div>
              )}

              {tab === "refunds" && (
                <div className="space-y-3 p-3">
                  {(order?.refunds || []).length === 0 && (
                    <div className="py-12 text-center text-[11px] text-dark-text3">Nothing has come back from {orderName || "this order"}.</div>
                  )}
                  {(order?.refunds || []).map((refund, index) => (
                    <div key={refund.id || index} className="overflow-hidden rounded-md border border-amber-500/25 bg-amber-500/[0.04]">
                      <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/20 px-3 py-2">
                        <RotateCcw size={12} className="shrink-0 text-amber-700 dark:text-amber-300" />
                        <span className="font-mono text-[11px] font-bold text-dark-text">{stamp(refund.created_at)}</span>
                        <span className="inline-flex h-[23px] items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 font-mono text-[10px] font-bold text-amber-800 dark:text-amber-300">
                          {refund.item_count} piece{refund.item_count === 1 ? "" : "s"}
                        </span>
                        {refund.note && <span className="text-[10.5px] italic text-dark-text3">"{refund.note}"</span>}
                        <div className="ml-auto"><Money usd={refund.usd} amount={refund.amount} currency={refund.currency} /></div>
                      </div>
                      <div className="divide-y divide-dark-border/50">
                        {refund.lines.map((line, li) => (
                          <div key={`${line.sku}-${li}`} className="flex items-center gap-3 px-3 py-2">
                            <Thumb src={line.image_url} alt={line.title} px={36} thumbUrl={thumbUrl} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[11px] font-semibold text-dark-text">{line.title}</div>
                              <div className="font-mono text-[9.5px] text-dark-text3">{[line.sku, line.variant_title].filter(Boolean).join(" · ") || "-"}</div>
                            </div>
                            {line.restock_type && line.restock_type.toUpperCase() !== "NO_RESTOCK" && (
                              <span className="inline-flex h-[21px] items-center rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 text-[9px] font-bold uppercase tracking-[0.11em] text-sky-700 dark:text-sky-300">
                                {line.restock_type.replace(/_/g, " ")}
                              </span>
                            )}
                            <span className="font-mono text-[11px] font-bold text-dark-text">x{line.quantity}</span>
                            <Money usd={line.usd} amount={line.amount} currency={line.currency} />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* ── Shipping ──────────────────────────────────────────
                  Every fulfilment used to be one flat row of chips: an icon, a
                  status, a date and a tracking number all at the same weight,
                  wrapping into each other. A shipment is a small STORY — it left
                  on a day, it travelled with a carrier under a number, and it
                  either arrived or has not yet — so it is now told in that
                  order, as a card with a spine.

                  The left rail is a timeline: a numbered node per shipment with
                  a line running between them, so several parcels on one order
                  read as a sequence instead of a stack of identical boxes. The
                  card lifts on hover — `transform` and `shadow` only — and the
                  tracking number is the one thing sized up, because it is the
                  thing people came here to copy. */}
              {tab === "shipping" && (
                <div className="space-y-2.5 p-3">
                  {(order?.fulfillments || []).length === 0 && (
                    <div className="flex flex-col items-center gap-2 py-14 text-center">
                      <span className="grid h-11 w-11 place-items-center rounded-md border border-dark-border bg-dark-bg3/60 text-dark-text3 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
                        <Ship size={19} />
                      </span>
                      <div className="text-[12px] font-semibold text-dark-text2">Nothing has shipped yet</div>
                      <div className="max-w-[280px] text-[10.5px] leading-relaxed text-dark-text3">
                        When {orderName || "this order"} leaves the warehouse, each parcel and its tracking will appear here.
                      </div>
                    </div>
                  )}
                  {(order?.fulfillments || []).map((f, index) => {
                    const delivered = Boolean(f.delivered_at);
                    const total = (order?.fulfillments || []).length;
                    return (
                      <div key={f.id || index} className="group/ship flex gap-3">
                        {/* The spine. Hidden for a single shipment — a timeline
                            of one is decoration, not information. */}
                        {total > 1 && (
                          <div className="flex w-6 shrink-0 flex-col items-center pt-3">
                            <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border font-mono text-[10px] font-bold shadow-sm ${
                              delivered
                                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300"
                            }`}>
                              {index + 1}
                            </span>
                            {index < total - 1 && <span className="mt-1 w-px flex-1 bg-dark-border" />}
                          </div>
                        )}

                        <div className={`min-w-0 flex-1 overflow-hidden rounded-md border bg-gradient-to-br shadow-sm transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-14px_rgba(15,23,42,0.5)] motion-reduce:transform-none motion-reduce:transition-none ${
                          delivered
                            ? "border-emerald-500/30 from-emerald-500/[0.07] to-transparent"
                            : "border-sky-500/30 from-sky-500/[0.07] to-transparent"
                        }`}>
                          <div className="flex flex-wrap items-center gap-2 border-b border-dark-border/70 px-3 py-2">
                            <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-md border shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] ${
                              delivered
                                ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                : "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300"
                            }`}>
                              {delivered ? <PackageCheck size={14} /> : <Truck size={14} />}
                            </span>
                            <StatusChip value={f.status} />
                            <span className="inline-flex h-[23px] items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 px-2 font-mono text-[10.5px] font-bold text-dark-text">
                              <Calendar size={10} className="opacity-60" />
                              {stamp(f.created_at)}
                            </span>
                            {delivered && (
                              <span className="ml-auto inline-flex h-[23px] items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/12 px-2 text-[9.5px] font-bold text-emerald-700 dark:text-emerald-300">
                                <CheckCircle2 size={10} />
                                Delivered {stamp(f.delivered_at, false)}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                            {f.tracking.length === 0 ? (
                              <span className="inline-flex items-center gap-1.5 text-[10.5px] text-dark-text3">
                                <MapPin size={11} className="opacity-60" />
                                No tracking number recorded
                              </span>
                            ) : (
                              f.tracking.map((t, ti) => (
                                <span
                                  key={ti}
                                  className="inline-flex items-center gap-2 rounded-md border border-dark-border bg-dark-bg2 py-1 pl-2 pr-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
                                >
                                  <span className="text-[9px] font-bold uppercase tracking-[0.11em] text-dark-text3">
                                    {t.company || "Carrier"}
                                  </span>
                                  {t.url ? (
                                    <a
                                      href={t.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      /* The number IS the link. Making the whole
                                         chip clickable and sizing the digits up
                                         is what turns this from a fact into the
                                         action people open this tab to take. */
                                      className="group/trk inline-flex cursor-pointer items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[11px] font-bold tracking-tight text-sky-700 transition-all duration-150 hover:border-sky-500/60 hover:bg-sky-500/20 dark:text-sky-300"
                                    >
                                      {t.number || "Track"}
                                      <ExternalLink size={9} className="opacity-60 transition-transform duration-150 group-hover/trk:translate-x-0.5 motion-reduce:transform-none" />
                                    </a>
                                  ) : (
                                    <span className="font-mono text-[11px] font-bold text-dark-text2">{t.number || "-"}</span>
                                  )}
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── Footer ─────────────────────────────────────────── */}
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-dark-border bg-dark-bg3/25 px-4 py-2.5">
              <Layers size={12} className="shrink-0 text-amber-700 dark:text-amber-300" />
              {tab === "items" ? (
                <span className="text-[10.5px] font-semibold text-dark-text2">
                  {visibleLines.length === lines.length
                    ? `${lines.length} line${lines.length === 1 ? "" : "s"}`
                    : `${visibleLines.length} of ${lines.length} lines`}
                  {" · "}
                  <span className="font-mono font-bold text-dark-text">{shownUnits.toLocaleString()}</span> pieces
                </span>
              ) : (
                <span className="text-[10.5px] font-semibold text-dark-text2">
                  Draft {draftRef}{orderName ? ` · settled by ${orderName}` : ""}
                </span>
              )}
              {tab === "items" && (
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-[9px] font-bold uppercase tracking-[0.11em] text-dark-text3">
                    {visibleLines.length === lines.length ? "Draft total" : "Shown"}
                  </span>
                  <Money amount={shownValue} currency={lineCurrency} size="lg" />
                </div>
              )}
            </div>
          </>
        )}</PageLoadingBoundary>}
      </div>
    </div>,
    document.body,
  );
}
