import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ExternalLink, RefreshCw, Check, AlertTriangle, Package, ShieldAlert,
  Truck, MessageSquare, LifeBuoy, Undo2, UserRound, ShoppingBag, Info,
} from "lucide-react";
import { api } from "../lib/api";
import ResizablePopup from "./ui/ResizablePopup";
import PageSkeleton from "./ui/PageSkeleton";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import { SkBlock } from "./ui/SkeletonPrimitives";

/* ── The case drawer ───────────────────────────────────────────
 * Everything one person needs to settle one at-risk order, without leaving the
 * queue: what was bought, what was said, what can be refunded, where the parcel
 * is, and the ticket it came from.
 *
 * Two rules shape the whole thing, because the people using it are not
 * engineers and some of these buttons move real money:
 *
 *   1. **Nothing irreversible happens in one click.** Refunding, replying to a
 *      customer and closing a ticket each state plainly what is about to happen
 *      and wait for a second, deliberate confirmation. Reading is instant;
 *      writing is not.
 *   2. **Say it in plain words.** "Delivered", "Waiting on the carrier", "Not
 *      shipped yet" — never a raw API status. Where a figure is Shopify's own
 *      arithmetic rather than ours, the drawer says so, so nobody has to guess
 *      whether tax is included.
 *
 * Each panel loads only when it is opened. A case drawer that fired six
 * upstream calls on open would make the common act — glance at the order and
 * close it again — the slowest one.
 */

export type CaseRow = {
  id: string;
  order_number: string | null;
  order_number_raw: string;
  order_resolved: boolean;
  order_url: string;
  ticket_url: string;
  ticket_id: number | null;
  issue: string;
  priority: string;
  priority_level: string;
  /** 0 critical, 1 high, 2 medium — the queue's sort order, decided by the
   *  server so every view of the list agrees on what "urgent" means. */
  priority_rank: number;
  next_step: string;
  date: string;
  assignment?: Assignment | null;
};

type Assignment = {
  order_number: string; assignee: string; note: string;
  assigned_by: string; assigned_at: string;
};

type LineItem = {
  id: number; title: string; variant_title: string; sku: string;
  quantity: number; refunded_quantity: number; refundable_quantity: number;
  price: number; line_total: number; image: string | null;
};

type Fulfillment = {
  id: number; tracking_number: string; tracking_company: string;
  tracking_url: string; shipment_status: string; status: string; updated_at: string;
};

type Order = {
  id: number; name: string; created_at: string;
  financial_status: string; fulfillment_status: string; cancelled_at: string | null;
  currency: string; total_price: number; subtotal_price: number;
  total_tax: number; total_shipping: number; total_refunded: number;
  note: string; tags: string;
  customer: {
    name: string; email: string; phone: string; orders_count: number | null;
    total_spent: number; city: string; province: string; country: string;
  };
  line_items: LineItem[];
  fulfillments: Fulfillment[];
  admin_url: string;
  assignment: Assignment | null;
};

type Ticket = {
  id: number; subject: string; description: string;
  status: number; status_label: string; priority_label: string;
  requester_email: string; created_at: string; updated_at: string; url: string;
  conversations: { id: number; body: string; private: boolean; incoming: boolean; created_at: string }[];
};

type PanelKey = "order" | "refund" | "notes" | "tracking" | "ticket";

/* The rail is split by what a panel does rather than listed flat: three that
 * only read the case, two that change it. That split is the drawer's own rule
 * — reading is instant, writing is deliberate — so the navigation may as well
 * say it. */
const PANEL_GROUPS: { group: string; items: { key: PanelKey; label: string; icon: React.ElementType }[] }[] = [
  {
    group: "Look at",
    items: [
      { key: "order",    label: "Order",    icon: ShoppingBag },
      { key: "tracking", label: "Delivery", icon: Truck },
      { key: "ticket",   label: "Ticket",   icon: LifeBuoy },
    ],
  },
  {
    group: "Do",
    items: [
      { key: "refund",   label: "Refund",   icon: Undo2 },
      { key: "notes",    label: "Notes",    icon: MessageSquare },
    ],
  },
];

const PANELS = PANEL_GROUPS.flatMap(g => g.items);

// ── plain-word translations ───────────────────────────────────
/* Shopify and Freshdesk both speak in enum names. Nobody working this queue
 * should have to learn them, so they are translated once, here. */

const MONEY_STATUS: Record<string, { label: string; tone: Tone }> = {
  paid:               { label: "Paid",                tone: "ok" },
  pending:            { label: "Payment pending",     tone: "warn" },
  authorized:         { label: "Authorised",          tone: "warn" },
  partially_paid:     { label: "Part paid",           tone: "warn" },
  refunded:           { label: "Fully refunded",      tone: "neutral" },
  partially_refunded: { label: "Part refunded",       tone: "warn" },
  voided:             { label: "Voided",              tone: "neutral" },
};

const SHIPPING_STATUS: Record<string, { label: string; tone: Tone }> = {
  fulfilled:           { label: "Shipped",            tone: "ok" },
  partial:             { label: "Part shipped",       tone: "warn" },
  unfulfilled:         { label: "Not shipped yet",    tone: "warn" },
  restocked:           { label: "Restocked",          tone: "neutral" },
};

const CARRIER_STATUS: Record<string, { label: string; tone: Tone }> = {
  delivered:            { label: "Delivered",             tone: "ok" },
  in_transit:           { label: "On its way",            tone: "info" },
  out_for_delivery:     { label: "Out for delivery",      tone: "info" },
  attempted_delivery:   { label: "Delivery attempted",    tone: "warn" },
  ready_for_pickup:     { label: "Ready for pickup",      tone: "info" },
  confirmed:            { label: "Label created",         tone: "neutral" },
  label_printed:        { label: "Label printed",         tone: "neutral" },
  label_purchased:      { label: "Label bought",          tone: "neutral" },
  failure:              { label: "Delivery problem",      tone: "err" },
};

type Tone = "ok" | "warn" | "err" | "info" | "neutral";

/* Light and dark stated in full for each tone. An alpha tint alone reads
   correctly on the dark surface and nearly vanishes on white, so both grounds
   are written out: 600-weight ink on a 50-weight ground in light, 300-weight
   ink on a 500/15 tint in dark. Rectangular, 6px, matching the queue. */
const TONE_CLASS: Record<Tone, string> = {
  ok:      "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  warn:    "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300",
  err:     "border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-300",
  info:    "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300",
  neutral: "border-slate-200 bg-slate-50 text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2",
};

function Pill({ tone = "neutral", children }: { tone?: Tone; children: React.ReactNode }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1 truncate rounded-md border px-2 py-[3px] text-[11px] font-bold leading-none ${TONE_CLASS[tone]}`}>
      {children}
    </span>
  );
}

function money(value: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value || 0);
  } catch {
    return `$${(value || 0).toFixed(2)}`;
  }
}

function when(iso: string): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch { return iso.slice(0, 16); }
}

/** Turn a snake_case upstream status into something readable, for the cases the
 *  maps above have not seen. Better a tidy "In transit" than a raw enum. */
function humanise(value: string): string {
  const text = (value || "").replace(/_/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

// ── shared bits ───────────────────────────────────────────────

function Section({ title, children, action }: {
  title: string; children: React.ReactNode; action?: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-dark-bg2 dark:border-dark-border">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-dark-border dark:bg-dark-bg3">
        <h3 className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-dark-text3">{title}</h3>
        {action}
      </header>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

/** One labelled fact in the summary strip: a quiet label over the value it
 *  belongs to, so four of them read as a row of answers. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3 sm:px-5">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{label}</div>
      <div className="mt-1.5 min-w-0 text-[13px] font-semibold text-dark-text">{children}</div>
    </div>
  );
}

function Empty({ icon: Icon, children }: { icon: React.ElementType; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <Icon size={20} className="text-dark-text3" />
      <p className="max-w-xs text-[12px] leading-relaxed text-dark-text3">{children}</p>
    </div>
  );
}

function CaseItemSkeleton({ refund = false }: { refund?: boolean }) {
  return <div className="flex items-start gap-3 rounded-md border border-dark-border bg-dark-bg3 p-2.5">
    <SkBlock width={48} height={48} className="shrink-0" />
    <div className="min-w-0 flex-1 space-y-2">
      <SkBlock width="72%" height={13} />
      <SkBlock width="48%" height={11} />
    </div>
    <div className="shrink-0 space-y-2">
      <SkBlock width={74} height={refund ? 34 : 13} />
      {!refund && <SkBlock width={58} height={11} />}
    </div>
  </div>;
}

function CaseHistorySkeleton() {
  return <ol className="space-y-2.5">
    {Array.from({ length: 5 }, (_, index) => <li key={index} className="space-y-2 border-l-2 border-dark-border pl-3">
      <SkBlock width={index % 2 ? "68%" : "88%"} height={12} />
      <SkBlock width={126} height={11} />
    </li>)}
  </ol>;
}

function CasePanelSkeleton({ panel }: { panel: PanelKey | "history" }) {
  return <PageSkeleton name={`Chargeback ${panel}`} variant="detail" className="!h-auto !min-h-0">
    <div className="space-y-4">
      {panel === "order" && <>
        <Section title="Where this order stands">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {["Payment", "Shipping", "Order total", "Refunded so far"].map(label => <Figure key={label} label={label}><SkBlock width="75%" height={20} /></Figure>)}
          </div>
          <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 border-t border-dark-border pt-3 sm:grid-cols-2">
            {Array.from({ length: 6 }, (_, index) => <div key={index} className="flex justify-between gap-3"><SkBlock width={62} height={12} /><SkBlock width="52%" height={12} /></div>)}
          </div>
        </Section>
        <Section title="What they bought">
          <div className="space-y-2">{[0, 1, 2].map(index => <CaseItemSkeleton key={index} />)}</div>
          <div className="mt-3 space-y-1.5 border-t border-dark-border pt-3">
            {[0, 1, 2, 3].map(index => <div key={index} className="flex justify-between gap-3"><SkBlock width={60} height={12} /><SkBlock width={74} height={12} /></div>)}
          </div>
        </Section>
      </>}
      {panel === "refund" && <>
        <Section title="Choose what to give back" action={<SkBlock width={110} height={30} />}>
          <div className="space-y-2">{[0, 1, 2].map(index => <CaseItemSkeleton key={index} refund />)}</div>
          <SkBlock height={36} className="mt-3" />
          <div className="mt-4 grid gap-3 border-t border-dark-border pt-3 sm:grid-cols-2">
            <div className="space-y-2"><SkBlock width={52} height={12} /><SkBlock height={34} /></div>
            <div className="flex items-end gap-2 pb-1.5"><SkBlock width={14} height={14} /><SkBlock width="78%" height={12} /></div>
          </div>
        </Section>
        <SkBlock width={156} height={34} />
      </>}
      {panel === "notes" && <>
        <Section title="Add a note to this order"><SkBlock height={92} /><SkBlock width={106} height={34} className="mt-3" /></Section>
        <Section title="Order history"><CaseHistorySkeleton /></Section>
      </>}
      {panel === "history" && <CaseHistorySkeleton />}
      {panel === "tracking" && <Section title="Where the parcel is" action={<SkBlock width={96} height={30} />}>
        <div className="space-y-2">{[0, 1].map(index => <div key={index} className="space-y-3 rounded-md border border-dark-border bg-dark-bg3 p-3">
          <div className="flex justify-between gap-2"><SkBlock width={122} height={24} /><SkBlock width={90} height={11} /></div>
          <SkBlock width="64%" height={12} />
          <div className="flex gap-3"><SkBlock width={128} height={11} /><SkBlock width={126} height={11} /></div>
        </div>)}</div>
      </Section>}
      {panel === "ticket" && <>
        <Section title="Ticket" action={<SkBlock width={136} height={30} />}>
          <div className="mb-3 flex gap-2"><SkBlock width={94} height={24} /><SkBlock width={116} height={24} /></div>
          <div className="space-y-2"><SkBlock width="94%" height={12} /><SkBlock width="86%" height={12} /><SkBlock width="58%" height={12} /></div>
        </Section>
        <Section title="Conversation">
          <div className="space-y-2.5">{[0, 1].map(index => <div key={index} className="space-y-2 rounded-md border border-dark-border bg-dark-bg3 p-2.5">
            <div className="flex gap-2"><SkBlock width={84} height={11} /><SkBlock width={126} height={11} /></div>
            <SkBlock width="94%" height={12} /><SkBlock width="70%" height={12} />
          </div>)}</div>
        </Section>
        <Section title="Respond">
          <SkBlock height={92} />
          <div className="mt-3 flex gap-2"><SkBlock width={14} height={14} /><SkBlock width={228} height={12} /></div>
          <SkBlock width={102} height={34} className="mt-3" />
        </Section>
      </>}
    </div>
  </PageSkeleton>;
}

function Problem({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-8 text-center">
      <AlertTriangle size={20} className="text-amber-600 dark:text-amber-400" />
      <p className="max-w-sm text-[12px] leading-relaxed text-dark-text2">{message}</p>
      {onRetry && (
        <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={onRetry}>Try again</button>
      )}
    </div>
  );
}

/** A short-lived confirmation of something that worked. Sits inside the panel
 *  that did it, rather than as a corner toast that gets missed. */
function Done({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
      <Check size={13} /> {children}
    </p>
  );
}

// ── the drawer ────────────────────────────────────────────────

export default function ChargebackCaseDrawer({ caseRow, canEdit, onClose, onAssignmentChange }: {
  caseRow: CaseRow;
  canEdit: boolean;
  onClose: () => void;
  onAssignmentChange?: (orderNumber: string, assignment: Assignment | null) => void;
}) {
  const [panel, setPanel] = useState<PanelKey>("order");
  const [order, setOrder] = useState<Order | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const orderNumber = caseRow.order_number || "";

  const loadOrder = useCallback(async () => {
    if (!orderNumber) { setLoading(false); return; }
    setLoading(true); setOrderError(null);
    try {
      setOrder(await api.getChargebackOrder(orderNumber) as Order);
    } catch (e: any) {
      setOrderError(e?.message || "Could not load this order from Shopify.");
    } finally { setLoading(false); }
  }, [orderNumber]);

  useEffect(() => { loadOrder(); }, [loadOrder]);

  const priorityTone: Tone =
    caseRow.priority_level === "critical" ? "err"
    : caseRow.priority_level === "high" ? "warn"
    : "info";

  /* The same five destinations twice: a rail on a desktop, a scrolling strip on
     a phone. One list, so they cannot drift apart. */
  const railButton = (p: typeof PANELS[number], layout: "rail" | "strip") => {
    const on = panel === p.key;
    return (
      <button
        key={p.key} type="button" onClick={() => setPanel(p.key)}
        aria-current={on ? "page" : undefined}
        className={`relative inline-flex items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2.5 text-[13px] font-semibold transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          layout === "rail" ? "w-full" : ""
        } ${
          on
            ? "bg-dark-accent/10 text-dark-accent ring-1 ring-inset ring-dark-accent/25"
            : "text-dark-text3 hover:bg-slate-100 hover:text-dark-text dark:hover:bg-dark-bg3"
        }`}
      >
        {/* A bar on the left of the open panel, so the rail says where you are
            without relying on the tint alone. */}
        {on && layout === "rail" && (
          <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-dark-accent" />
        )}
        <p.icon size={16} className="shrink-0" /> {p.label}
      </button>
    );
  };

  return (
    <ResizablePopup
      icon={ShieldAlert}
      ariaLabel={`Case for order ${caseRow.order_number_raw}`}
      onClose={onClose}
      title={order?.name || (orderNumber ? `#${orderNumber}` : "Unmatched case")}
      subtitle={
        <span className="line-clamp-2 leading-relaxed">
          {caseRow.issue || "No issue summary on the sheet."}
        </span>
      }
      headerExtra={
        <div className="mr-1 hidden items-center gap-2 sm:flex">
          <Pill tone={priorityTone}>{caseRow.priority}</Pill>
          {caseRow.next_step && <Pill tone="neutral">{caseRow.next_step}</Pill>}
          {order && (
            <a
              href={order.admin_url} target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:text-dark-text"
            >
              <ExternalLink size={13} aria-hidden /> Shopify
            </a>
          )}
        </div>
      }
      rail={
        <div className="space-y-4">
          {PANEL_GROUPS.map(g => (
            <div key={g.group} className="space-y-1">
              <div className="px-3 pb-1 text-[11px] text-slate-500 dark:text-dark-text3">{g.group}</div>
              {g.items.map(p => railButton(p, "rail"))}
            </div>
          ))}
        </div>
      }
    >
      {/* One strip of four facts, each labelled, in place of the comma-separated
          row and the separate assignment band that used to stack above it.
          Four cells answer the four questions somebody opens this to ask:
          who, how much, when, and whose case it is. */}
      {(order || orderNumber) && (
        <div className="grid shrink-0 grid-cols-2 divide-x divide-y divide-slate-200 border-b border-slate-200 bg-slate-50 dark:divide-dark-border dark:border-dark-border dark:bg-dark-bg sm:grid-cols-4 sm:divide-y-0">
          <Fact label="Customer">
            {order ? (
              <>
                <div className="truncate">{order.customer.name || "Not on the order"}</div>
                {order.customer.email && (
                  <div className="truncate text-[12px] font-normal text-dark-text3">{order.customer.email}</div>
                )}
              </>
            ) : "—"}
          </Fact>

          <Fact label="Order total">
            <span className="tabular-nums">
              {order ? money(order.total_price, order.currency) : "—"}
            </span>
            {order && order.total_refunded > 0 && (
              <div className="text-[12px] font-normal text-dark-text3">
                <span className="tabular-nums">{money(order.total_refunded, order.currency)}</span> refunded
              </div>
            )}
          </Fact>

          <Fact label="Placed">{order ? when(order.created_at) : "—"}</Fact>

          <Fact label="Handled by">
            {orderNumber ? (
              <AssignBar
                orderNumber={orderNumber}
                assignment={order?.assignment ?? caseRow.assignment ?? null}
                canEdit={canEdit}
                onChange={(a) => {
                  setOrder(o => (o ? { ...o, assignment: a } : o));
                  onAssignmentChange?.(orderNumber, a);
                }}
              />
            ) : "—"}
          </Fact>
        </div>
      )}

      {/* The rail's stand-in below md, where a rail would leave no room for what it opens. */}
      <nav className="overflow-x-auto border-b border-dark-border px-2 md:hidden">
        <div className="flex min-w-max gap-1 py-2">
          {PANELS.map(p => railButton(p, "strip"))}
        </div>
      </nav>

      {/* The ticket stands on its own. It needs no Shopify order, so an
          unmatched case — or a Shopify outage — must not take it away: those
          are exactly the moments somebody needs to read the ticket and find the
          order by hand. Everything that genuinely needs the order waits for it;
          the ticket does not. */}
      <div className="p-4 sm:p-5">
        {panel === "ticket" ? (
          <TicketPanel caseRow={caseRow} canEdit={canEdit} />
        ) : !orderNumber ? (
          <Empty icon={Info}>
            The audit could not match this case to an order. Open the Ticket panel to read what
            the customer said and find the order number, then work it from there.
          </Empty>
        ) : (
          <PageLoadingBoundary compact loading={loading && !order} error={!!orderError} name={`Chargeback ${panel}`} skeleton={<CasePanelSkeleton panel={panel} />}>
            {orderError ? <Problem message={orderError} onRetry={loadOrder} /> : order ? <>
              {panel === "order"    && <OrderPanel order={order} />}
              {panel === "refund"   && <RefundPanel order={order} orderNumber={orderNumber} canEdit={canEdit} onRefunded={loadOrder} />}
              {panel === "notes"    && <NotesPanel order={order} orderNumber={orderNumber} canEdit={canEdit} />}
              {panel === "tracking" && <TrackingPanel order={order} orderNumber={orderNumber} />}
            </> : null}
          </PageLoadingBoundary>
        )}
      </div>
    </ResizablePopup>
  );
}

// ── assignment ────────────────────────────────────────────────
/* Kept in the header rather than behind a tab: "who owns this" is the first
 * thing a supervisor looks for, and it is a one-field answer. */

function AssignBar({ orderNumber, assignment, canEdit, onChange }: {
  orderNumber: string;
  assignment: Assignment | null;
  canEdit: boolean;
  onChange: (a: Assignment | null) => void;
}) {
  const [people, setPeople] = useState<{ name: string; email: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || people.length) return;
    api.getChargebackAssignees()
      .then((r: any) => setPeople(r.assignees || []))
      .catch(() => setPeople([]));
  }, [open, people.length]);

  async function assign(name: string) {
    setSaving(true); setError(null);
    try {
      if (!name) {
        await api.clearChargebackAssignment(orderNumber);
        onChange(null);
      } else {
        const r: any = await api.setChargebackAssignment(orderNumber, name);
        onChange(r.assignment);
      }
      setOpen(false);
    } catch (e: any) {
      setError(e?.message || "Could not save that.");
    } finally { setSaving(false); }
  }

  /* Lives inside the summary strip's fourth cell now, so it carries no band
     of its own — just the name, and the one control that changes it. */
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {assignment ? (
        <span className="truncate">{assignment.assignee}</span>
      ) : (
        <span className="font-normal text-dark-text3">Nobody yet</span>
      )}

      {canEdit && !open && (
        <button
          type="button" onClick={() => setOpen(true)}
          className="cursor-pointer rounded-md px-1.5 py-0.5 text-[12px] font-semibold text-indigo-600 transition-colors hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-400 dark:hover:bg-indigo-500/10"
        >
          {assignment ? "Change" : "Assign"}
        </button>
      )}

      {canEdit && open && (
        <div className="flex w-full flex-wrap items-center gap-1.5">
          <label htmlFor={`cb-assign-${orderNumber}`} className="sr-only">Choose a person</label>
          <select
            id={`cb-assign-${orderNumber}`}
            className="input-field h-[30px] min-w-[150px] cursor-pointer text-[12px] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            defaultValue="" disabled={saving} autoFocus
            onChange={e => assign(e.target.value)}
          >
            <option value="" disabled>Choose a person</option>
            {people.map(p => (
              <option key={p.email || p.name} value={p.name}>{p.name}</option>
            ))}
          </select>
          {assignment && (
            <button type="button" className="cursor-pointer rounded-md px-1.5 py-0.5 text-[12px] font-semibold text-rose-600 hover:bg-rose-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-rose-400 dark:hover:bg-rose-500/10" disabled={saving} onClick={() => assign("")}>
              Unassign
            </button>
          )}
          <button type="button" className="cursor-pointer rounded-md px-1.5 py-0.5 text-[12px] font-semibold text-dark-text3 hover:text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={saving} onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      )}

      {saving && <span role="status" aria-live="polite" className="text-[11px] text-dark-text3">Saving…</span>}
      {error && <span className="w-full text-[11px] font-normal text-red-600 dark:text-red-400">{error}</span>}
    </div>
  );
}

// ── 1. order summary and line items ───────────────────────────

function OrderPanel({ order }: { order: Order }) {
  const money_ = MONEY_STATUS[order.financial_status] ?? { label: humanise(order.financial_status), tone: "neutral" as Tone };
  const ship = SHIPPING_STATUS[order.fulfillment_status] ?? { label: humanise(order.fulfillment_status), tone: "neutral" as Tone };

  return (
    <div className="space-y-4">
      {order.cancelled_at && (
        <p className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-semibold text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">
          <AlertTriangle size={13} /> This order was cancelled on {when(order.cancelled_at)}.
        </p>
      )}

      <Section title="Where this order stands">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure label="Payment"><Pill tone={money_.tone}>{money_.label}</Pill></Figure>
          <Figure label="Shipping"><Pill tone={ship.tone}>{ship.label}</Pill></Figure>
          <Figure label="Order total">{money(order.total_price, order.currency)}</Figure>
          <Figure label="Refunded so far">
            {order.total_refunded > 0
              ? <span className="text-amber-700 dark:text-amber-400">{money(order.total_refunded, order.currency)}</span>
              : "Nothing yet"}
          </Figure>
        </div>

        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 border-t border-dark-border pt-3 text-[12px] sm:grid-cols-2">
          <Line label="Customer" value={order.customer.name || "—"} />
          <Line label="Email" value={order.customer.email || "—"} />
          <Line label="Phone" value={order.customer.phone || "—"} />
          <Line
            label="Ships to"
            value={[order.customer.city, order.customer.province, order.customer.country].filter(Boolean).join(", ") || "—"}
          />
          <Line label="Placed" value={when(order.created_at)} />
          <Line
            label="Past orders"
            value={order.customer.orders_count != null
              ? `${order.customer.orders_count} · ${money(order.customer.total_spent, order.currency)} lifetime`
              : "—"}
          />
        </dl>
      </Section>

      <Section
        title={`What they bought (${order.line_items.length})`}
      >
        <ul className="space-y-2">
          {order.line_items.map(item => (
            <li key={item.id} className="flex items-start gap-3 rounded-md border border-dark-border bg-dark-bg3 p-2.5">
              <Thumb src={item.image} />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold leading-snug text-dark-text">{item.title}</p>
                <p className="mt-0.5 text-[11px] text-dark-text3">
                  {[item.variant_title, item.sku && `SKU ${item.sku}`].filter(Boolean).join(" · ") || "—"}
                </p>
                {item.refunded_quantity > 0 && (
                  <p className="mt-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                    {item.refunded_quantity} of {item.quantity} already refunded
                  </p>
                )}
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[13px] font-bold text-dark-text">{money(item.line_total, order.currency)}</p>
                <p className="text-[11px] text-dark-text3">
                  {item.quantity} × {money(item.price, order.currency)}
                </p>
              </div>
            </li>
          ))}
        </ul>

        <dl className="mt-3 space-y-1.5 border-t border-dark-border pt-3 text-[12px]">
          <Line label="Items" value={money(order.subtotal_price, order.currency)} />
          <Line label="Shipping" value={money(order.total_shipping, order.currency)} />
          <Line label="Tax" value={money(order.total_tax, order.currency)} />
          <div className="flex items-baseline justify-between gap-3 border-t border-dark-border pt-1.5">
            <dt className="text-[12px] font-bold text-dark-text">Total</dt>
            <dd className="text-[14px] font-bold text-dark-text">{money(order.total_price, order.currency)}</dd>
          </div>
        </dl>
      </Section>
    </div>
  );
}

function Thumb({ src }: { src: string | null }) {
  if (!src) {
    return (
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3">
        <Package size={15} className="text-dark-text3" />
      </span>
    );
  }
  return (
    <img
      src={src} alt="" loading="lazy"
      className="h-12 w-12 shrink-0 rounded-md border border-dark-border object-cover"
    />
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 dark:border-dark-border dark:bg-dark-bg3">
      <div className="text-[11px] text-slate-500 dark:text-dark-text3">{label}</div>
      <div className="mt-1 text-[13px] font-bold text-slate-900 dark:text-dark-text">{children}</div>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-dark-text3">{label}</dt>
      <dd className="min-w-0 truncate text-right font-semibold text-dark-text2" title={value}>{value}</dd>
    </div>
  );
}

// ── 2. refund ─────────────────────────────────────────────────
/* The only panel that spends money, so it is the most deliberate: pick what to
 * give back, ask Shopify what that costs, read the figure, then confirm. The
 * total shown is Shopify's own calculation — this component never adds up a
 * refund itself, because a number we computed and Shopify disagreed with would
 * be the worst possible thing to show above a confirm button. */

function RefundPanel({ order, orderNumber, canEdit, onRefunded }: {
  order: Order; orderNumber: string; canEdit: boolean; onRefunded: () => void;
}) {
  const refundable = useMemo(
    () => order.line_items.filter(i => i.refundable_quantity > 0),
    [order.line_items],
  );
  const [picked, setPicked] = useState<Record<number, number>>({});
  const [shipping, setShipping] = useState(false);
  const [reason, setReason] = useState("Chargeback risk mitigation");
  const [notify, setNotify] = useState(true);
  const [quote, setQuote] = useState<{ total: number; shipping: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const anyPicked = Object.values(picked).some(q => q > 0) || shipping;

  /* Shipping is refundable in its own right: an order whose every item has
     already been refunded can still owe the customer the postage. */
  const shippingLeft = Math.max(0, (order.total_shipping || 0));
  const nothingLeft = !refundable.length && shippingLeft <= 0;

  /* One press for the common case — give back everything still open. */
  function pickEverything() {
    setPicked(Object.fromEntries(refundable.map(i => [i.id, i.refundable_quantity])));
    setShipping(shippingLeft > 0);
    setQuote(null); setConfirming(false); setError(null);
  }

  // The quote is only ever as current as the selection that produced it, so it
  // is dropped the moment the selection changes. A stale total sitting above a
  // confirm button is exactly how somebody refunds the wrong amount.
  function change(id: number, quantity: number) {
    setPicked(p => ({ ...p, [id]: quantity }));
    setQuote(null); setConfirming(false); setError(null);
  }

  const body = () => ({
    line_items: Object.entries(picked)
      .filter(([, q]) => q > 0)
      .map(([id, q]) => ({ line_item_id: Number(id), quantity: q })),
    refund_shipping: shipping,
    reason,
    notify,
  });

  async function getQuote() {
    setBusy(true); setError(null);
    try {
      const r: any = await api.calculateChargebackRefund(orderNumber, body());
      setQuote({ total: r.total, shipping: r.shipping });
      setConfirming(true);
    } catch (e: any) {
      setError(e?.message || "Shopify would not price that refund.");
    } finally { setBusy(false); }
  }

  async function submit() {
    if (!quote) return;
    setBusy(true); setError(null);
    try {
      const r: any = await api.createChargebackRefund(
        orderNumber, { ...body(), expected_total: quote.total },
      );
      setDone(`Refunded ${money(r.total, r.currency)}.`);
      setPicked({}); setShipping(false); setQuote(null); setConfirming(false);
      onRefunded();
    } catch (e: any) {
      setError(e?.message || "The refund did not go through.");
      setConfirming(false); setQuote(null);
    } finally { setBusy(false); }
  }

  if (!canEdit) {
    return <Empty icon={Undo2}>You have view-only access to this queue, so refunds are turned off for your account.</Empty>;
  }

  /* A cancelled order is not necessarily a refunded one — cancelling stops
     fulfilment, it does not always return the money. So it is a warning to
     read, not a door that is locked. Shopify remains the authority: it prices
     every refund before anything is issued, and refuses what it will not do. */

  if (nothingLeft) {
    return (
      <Empty icon={Check}>
        Every item and the shipping on this order have already been refunded. There is nothing
        left to give back.
      </Empty>
    );
  }

  return (
    <div className="space-y-4">
      {done && <Done>{done}</Done>}

      {order.cancelled_at && (
        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12px] leading-relaxed text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          This order was cancelled on {when(order.cancelled_at)}. Cancelling does not always
          return the money, so check what has actually been refunded before issuing more.
        </p>
      )}

      <Section
        title="Choose what to give back"
        action={
          <button
            type="button" onClick={pickEverything}
            className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            Select everything left
          </button>
        }
      >
        <ul className="space-y-2">
          {refundable.map(item => (
            <li key={item.id} className="flex items-center gap-3 rounded-md border border-dark-border bg-dark-bg3 p-2.5">
              <Thumb src={item.image} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold text-dark-text">{item.title}</p>
                <p className="text-[11px] text-dark-text3">
                  {money(item.price, order.currency)} each · {item.refundable_quantity} available
                </p>
              </div>
              <select
                className="input-field w-[74px] shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                value={picked[item.id] ?? 0}
                onChange={e => change(item.id, Number(e.target.value))}
              >
                {Array.from({ length: item.refundable_quantity + 1 }, (_, n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </li>
          ))}
        </ul>

        {!refundable.length && (
          <p className="text-[12px] text-dark-text3">
            Every item has already been refunded. The shipping below is what is left.
          </p>
        )}

        {order.total_shipping > 0 && (
          <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-md border border-dark-border bg-dark-bg3 p-2.5 text-[12px] text-dark-text2">
            <input
              type="checkbox" checked={shipping}
              onChange={e => { setShipping(e.target.checked); setQuote(null); setConfirming(false); }}
              className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
            />
            Also refund shipping ({money(order.total_shipping, order.currency)})
          </label>
        )}

        <div className="mt-4 grid gap-3 border-t border-dark-border pt-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[12px] text-dark-text3">Reason</span>
            <input className="input-field w-full" value={reason} onChange={e => setReason(e.target.value)} />
          </label>
          <label className="flex items-end gap-2 pb-1.5 text-[12px] text-dark-text2">
            <input
              type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
            />
            Email the customer about this refund
          </label>
        </div>
      </Section>

      {error && (
        <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {/* Step two: the figure, then the commitment. Deliberately a separate
          block — the button that moves money never sits next to the pickers. */}
      {confirming && quote ? (
        <Section title="Confirm the refund">
          <p className="text-[24px] font-bold text-dark-text">{money(quote.total, order.currency)}</p>
          <p className="mt-1 text-[12px] text-dark-text3">
            back to {order.customer.name || "the customer"}
            {notify ? ", and they will be emailed about it" : ", with no email sent"}.
          </p>
          <p className="mt-1 text-[12px] text-amber-600 dark:text-amber-400">
            Shopify's own figure, tax included. This cannot be undone from here.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button aria-busy={busy} type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={submit}>
              <Undo2 size={13} />
              {busy ? "Refunding…" : `Yes, refund ${money(quote.total, order.currency)}`}
            </button>
            <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={() => { setConfirming(false); setQuote(null); }}>
              Go back
            </button>
          </div>
        </Section>
      ) : (
        <button aria-busy={busy} type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={!anyPicked || busy} onClick={getQuote}>
          <Undo2 size={13} />
          {busy ? "Calculating…" : "Work out the refund"}
        </button>
      )}
    </div>
  );
}

// ── 3. timeline notes ─────────────────────────────────────────

function NotesPanel({ order, orderNumber, canEdit }: {
  order: Order; orderNumber: string; canEdit: boolean;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<{ id: number; message: string; created_at: string }[] | null>(null);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [savedNote, setSavedNote] = useState(order.note);

  // Follow the order when it is re-read (a refund reloads it), so this panel
  // cannot sit showing a note that has since changed.
  useEffect(() => { setSavedNote(order.note); }, [order.note]);

  const loadEvents = useCallback(async () => {
    setLoadingEvents(true);
    try {
      const r: any = await api.getChargebackTimeline(orderNumber);
      setEvents((r.events || []).filter((e: any) => e.message));
    } catch { setEvents([]); }
    finally { setLoadingEvents(false); }
  }, [orderNumber]);

  useEffect(() => { loadEvents(); }, [loadEvents]);

  async function submit() {
    if (!note.trim()) return;
    setBusy(true); setError(null);
    try {
      const r: any = await api.postChargebackNote(orderNumber, note.trim());
      setSavedNote(r.note); setNote(""); setDone(true);
      loadEvents();
      setTimeout(() => setDone(false), 4000);
    } catch (e: any) {
      setError(e?.message || "The note did not save.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <Section
        title="Add a note to this order"
      >
        {done && <div className="mb-3"><Done>Note added to the order.</Done></div>}
        <textarea
          className="input-field min-h-[92px] w-full resize-y"
          placeholder="What did you do, or what should the next person know?"
          value={note}
          onChange={e => setNote(e.target.value)}
          disabled={!canEdit || busy}
        />
        {error && <p className="mt-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
        <div className="mt-3 flex items-center gap-2">
          <button aria-busy={busy} type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={!canEdit || busy || !note.trim()} onClick={submit}>
            <MessageSquare size={13} />
            {busy ? "Saving…" : "Save note"}
          </button>
          {!canEdit && <span className="text-[11px] text-dark-text3">View-only access.</span>}
        </div>
      </Section>

      {savedNote && (
        <Section title="Notes already on this order">
          <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-dark-text2">
            {savedNote}
          </pre>
        </Section>
      )}

      <Section
        title="Order history"
        action={
          <button aria-busy={loadingEvents} type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={loadEvents} disabled={loadingEvents}>
            <RefreshCw size={11} /> {loadingEvents ? "Refreshing…" : "Refresh"}
          </button>
        }
      >
        <PageLoadingBoundary compact loading={loadingEvents && events === null} name="Order history" skeleton={<CasePanelSkeleton panel="history" />}>
          {!events?.length ? (
            <Empty icon={Info}>Shopify has no history entries for this order.</Empty>
          ) : (
            <ol className="space-y-2.5">
              {events.slice(0, 30).map(e => (
                <li key={e.id} className="border-l-2 border-dark-border pl-3">
                  <p className="text-[12px] leading-relaxed text-dark-text2">{e.message}</p>
                  <p className="mt-0.5 text-[11px] text-dark-text3">{when(e.created_at)}</p>
                </li>
              ))}
            </ol>
          )}
        </PageLoadingBoundary>
      </Section>
    </div>
  );
}

// ── 4. tracking ───────────────────────────────────────────────

function TrackingPanel({ order, orderNumber }: { order: Order; orderNumber: string }) {
  const [fulfillments, setFulfillments] = useState<Fulfillment[]>(order.fulfillments);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string>("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true); setCheckError(null);
    try {
      const r: any = await api.getChargebackTracking(orderNumber);
      setFulfillments(r.fulfillments || []);
      setCheckedAt(r.checked_at || "");
    } catch (e: any) {
      // What is on screen stays — but silence would read as "nothing changed",
      // which is the one thing a failed check does not tell you.
      setCheckError(e?.message || "Could not reach Shopify for a fresh status.");
    } finally { setBusy(false); }
  }

  if (!fulfillments.length) {
    return (
      <Empty icon={Truck}>
        Nothing has shipped on this order yet, so there is no tracking to follow.
        That alone is often the reason the customer is upset.
      </Empty>
    );
  }

  return (
    <Section
      title="Where the parcel is"
      action={
        <div className="flex items-center gap-2">
          {checkedAt && (
            <span className="text-[11px] text-slate-500 dark:text-dark-text3">Checked {when(checkedAt)}</span>
          )}
          <button aria-busy={busy} type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={refresh} disabled={busy}>
            <RefreshCw size={12} /> {busy ? "Checking…" : "Check now"}
          </button>
        </div>
      }
    >
      {checkError && (
        <p className="mb-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
          <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0" />
          {checkError} What you see below is the last status that loaded.
        </p>
      )}

      <ul className="space-y-2">
        {fulfillments.map(f => {
          const known = CARRIER_STATUS[f.shipment_status];
          const label = known?.label || humanise(f.shipment_status) || "No update from the carrier";
          const tone: Tone = known?.tone ?? "neutral";
          return (
            <li key={`${f.id}-${f.tracking_number}`} className="rounded-md border border-dark-border bg-dark-bg3 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Pill tone={tone}>{label}</Pill>
                <span className="text-[11px] text-dark-text3">{f.tracking_company || "Carrier unknown"}</span>
              </div>
              <p className="mt-2 break-all font-mono text-[12px] text-dark-text2">{f.tracking_number}</p>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                {f.tracking_url && (
                  <a
                    href={f.tracking_url} target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    <ExternalLink size={11} /> Track with the carrier
                  </a>
                )}
                {f.updated_at && <span className="text-[11px] text-dark-text3">Updated {when(f.updated_at)}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

// ── 5. the Freshdesk ticket ───────────────────────────────────

function TicketPanel({ caseRow, canEdit }: { caseRow: CaseRow; canEdit: boolean }) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [asReply, setAsReply] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  const ticketId = caseRow.ticket_id;

  const load = useCallback(async () => {
    if (!ticketId) { setLoading(false); return; }
    setLoading(true); setError(null);
    try {
      setTicket(await api.getChargebackTicket(ticketId) as Ticket);
    } catch (e: any) {
      setError(e?.message || "Could not load the ticket from Freshdesk.");
    } finally { setLoading(false); }
  }, [ticketId]);

  useEffect(() => { load(); }, [load]);

  async function send() {
    if (!ticketId || !message.trim()) return;
    setBusy(true); setError(null);
    try {
      await api.postChargebackTicketNote(ticketId, message.trim(), asReply);
      setDone(asReply ? "Reply sent to the customer." : "Private note added to the ticket.");
      setMessage(""); load();
      setTimeout(() => setDone(null), 4000);
    } catch (e: any) {
      setError(e?.message || "That did not send.");
    } finally { setBusy(false); }
  }

  async function close() {
    if (!ticketId) return;
    setBusy(true); setError(null);
    try {
      await api.setChargebackTicketStatus(ticketId, 5);   // 5 = Closed
      setDone("Ticket closed."); setConfirmClose(false); load();
    } catch (e: any) {
      setError(e?.message || "Could not close the ticket.");
    } finally { setBusy(false); }
  }

  if (!ticketId) {
    return (
      <Empty icon={LifeBuoy}>
        {caseRow.ticket_url
          ? "The sheet links a ticket, but not one this dashboard can read directly."
          : "No Freshdesk ticket is linked to this case on the sheet."}
        {caseRow.ticket_url && (
          <>
            {" "}
            <a href={caseRow.ticket_url} target="_blank" rel="noreferrer" className="font-bold text-indigo-600 hover:underline dark:text-indigo-400">
              Open it in Freshdesk
            </a>
          </>
        )}
      </Empty>
    );
  }

  const closed = ticket?.status === 5 || ticket?.status === 4;

  return (
    <PageLoadingBoundary compact loading={loading && !ticket} error={!!error && !ticket} name="Freshdesk ticket" skeleton={<CasePanelSkeleton panel="ticket" />}>
      {error && !ticket ? <Problem message={error} onRetry={load} /> : ticket ? (
        <div className="space-y-4">
          {done && <Done>{done}</Done>}

          <Section
            title={ticket.subject || `Ticket ${ticket.id}`}
       
            action={
              <a href={ticket.url} target="_blank" rel="noreferrer" className="btn-secondary cursor-pointer inline-flex items-center gap-1.5">
                <ExternalLink size={11} /> Open in Freshdesk
              </a>
            }
          >
            <div className="flex flex-wrap gap-2">
              <Pill tone={closed ? "ok" : "warn"}>{ticket.status_label}</Pill>
              {ticket.priority_label && <Pill tone="neutral">{ticket.priority_label} priority</Pill>}
            </div>
            {ticket.description && (
              <p className="mt-3 whitespace-pre-wrap text-[12px] leading-relaxed text-dark-text2">
                {ticket.description.slice(0, 1200)}
              </p>
            )}
          </Section>

          {ticket.conversations.length > 0 && (
            <Section title={`Conversation (${ticket.conversations.length})`}>
              <ol className="space-y-2.5">
                {ticket.conversations.slice(-12).map(c => (
                  <li
                    key={c.id}
                    className={`rounded-md border p-2.5 ${
                      c.incoming
                        ? "border-slate-200 bg-slate-50 dark:border-dark-border dark:bg-dark-bg3"
                        : "border-indigo-200 bg-indigo-50 dark:border-indigo-500/25 dark:bg-indigo-500/10"
                    }`}
                  >
                    <div className="mb-1 flex items-center gap-2">
                      <span className="text-[11px] font-bold text-dark-text2">
                        {c.incoming ? "Customer" : c.private ? "Internal note" : "Agent reply"}
                      </span>
                      <span className="text-[11px] text-dark-text3">{when(c.created_at)}</span>
                    </div>
                    <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-dark-text2">
                      {c.body.slice(0, 800)}
                    </p>
                  </li>
                ))}
              </ol>
            </Section>
          )}

          <Section
            title="Respond"
          >
            <textarea
              className="input-field min-h-[92px] w-full resize-y"
              placeholder={asReply ? "What should the customer read?" : "What should the team know?"}
              value={message}
              onChange={e => setMessage(e.target.value)}
              disabled={!canEdit || busy}
            />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-dark-text2">
                <input
                  type="checkbox" checked={asReply} onChange={e => setAsReply(e.target.checked)}
                  disabled={!canEdit || busy} className="h-3.5 w-3.5 cursor-pointer accent-indigo-500"
                />
                Send this to the customer by email
              </label>
            </div>
            {asReply && (
              <p className="mt-2 flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                This will email {ticket.requester_email || "the customer"} straight away.
              </p>
            )}
            {error && <p className="mt-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
            <div className="mt-3">
              <button aria-busy={busy} type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={!canEdit || busy || !message.trim()} onClick={send}>
                <MessageSquare size={13} />
                {busy ? (asReply ? "Sending…" : "Saving…") : (asReply ? "Send reply" : "Add note")}
              </button>
            </div>
          </Section>

          {!closed && canEdit && (
            <Section title="Finish this case">
              {confirmClose ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] text-dark-text2">Close ticket {ticket.id}?</span>
                  <button aria-busy={busy} type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={close}>
                    <Check size={13} /> {busy ? "Closing…" : "Yes, close it"}
                  </button>
                  <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={() => setConfirmClose(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={() => setConfirmClose(true)}>
                  Close this ticket
                </button>
              )}
            </Section>
          )}
        </div>
      ) : null}
    </PageLoadingBoundary>
  );
}
