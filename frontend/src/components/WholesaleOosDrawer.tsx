import { ProductTableView } from "./table/ProductTableView";
import ProductSelect from "./products/ProductSelect";
import { Clock } from "lucide-react";
import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import PageSkeleton from "./ui/PageSkeleton";
import { SkBlock } from "./ui/SkeletonPrimitives";
import { useCallback, useEffect, useState } from "react";
import { PackageX, ExternalLink, AlertTriangle, Check, Boxes, Truck, ShoppingBag, MessageSquare, RefreshCw, Store, UserRound, ClipboardList } from "lucide-react";
import { api } from "../lib/api";
import ProductErrorDetailModal from "./products/ProductErrorDetailModal";
import { NotesBox } from "./task_management/popup/TaskPopup";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { ChevronLeft, ChevronRight } from "lucide-react";

/* ── The out-of-stock order drawer ─────────────────────────────
 * Everything needed to settle one short wholesale order without leaving the
 * queue: what is missing, what is on the shelf in every store, what the
 * customer asked for, and the two write paths that follow from it.
 *
 * Two rules, because the people using this are not engineers and one of these
 * buttons writes to a live order:
 *
 *   1. **Stock is never cached.** Every inventory figure here is read live when
 *      the panel opens. A replacement promised from a stale count is a second
 *      out-of-stock email to the same customer.
 *   2. **Nothing irreversible happens in one click.** The decision writes back
 *      to the sheet everybody else reads, and the Shopify note writes to a live
 *      order, so both state what is about to happen and wait for a second press.
 *
 * Panels load on demand. An order opened just to glance at it should cost one
 * request, not five.
 */

export type OosItem = {
  sku: string;
  qty_ordered: number;
  qty_available: number;
  colors: string[];
  sizes: string[];
  approved_sku: string;
  approved_qty: string;
  sheet_row: number;
};

export type OosOrder = {
  id: string;
  sheet_row: number;
  order_number: string;
  channel: string;
  store: string;
  date: string;
  decision: string;
  decision_key: string;
  status: string;
  status_key: string;
  recounted: boolean;
  final: string;
  person: string;
  last_update: string;
  comments: string;
  viktor_status: string;
  ticket_id: string;
  responded_at: string;
  customer_request: string;
  minerva: string;
  items: OosItem[];
  items_count: number;
  units_short: number;
  replacements_approved: number;
  open: boolean;
  assignment?: { assignee: string; note: string; assigned_by: string; assigned_at: string } | null;
};

type Variant = {
  sku: string; title: string; color: string; size: string;
  quantity: number; variant_id: string; image: string;
};

type Inventory = {
  sku: string;
  style: string;
  stores: { store: string; ok: boolean; error?: string; variants: Variant[] }[];
  colors_in_stock: string[];
  sizes_in_stock: string[];
  checked_at: string;
};

type PanelKey = "items" | "stock" | "decision" | "shopify" | "record";

/* Five destinations, in the order somebody works the case: what is short, what
   can replace it, what the customer wants, what to send Shopify, and then the
   sheet's own record of the case for anyone who needs the raw cells. A flat
   row — grouping five tabs would be scaffolding around nothing. */
const PANELS: { key: PanelKey; label: string; icon: React.ElementType }[] = [
  { key: "items",    label: "What is short", icon: PackageX },
  { key: "stock",    label: "Replacements",  icon: Boxes },
  { key: "decision", label: "Decision",      icon: Truck },
  { key: "shopify",  label: "Shopify",       icon: ShoppingBag },
  { key: "record",   label: "Sheet record",  icon: ClipboardList },
];

// The wording the sheet already uses. Anything else typed into the sheet by
// hand still shows; this is the list of what can be chosen from here.
const DECISIONS = ["Ship Replacements", "Ship As Is", "Cancel Order"];
const FINALS = ["Shipped", "Canceled"];

function WholesaleStockSkeleton({ summary = false }: { summary?: boolean }) {
  return (
    <PageSkeleton name={summary ? "replacement stock" : "available replacements"} variant="detail" className="!min-h-0">
      <div className="space-y-4">
        {summary && <div className="space-y-2 rounded-md border border-dark-border bg-dark-bg3 p-4"><SkBlock width="58%" height={10} /><SkBlock width="72%" height={18} /><SkBlock width="42%" height={22} /></div>}
        {Array.from({ length: summary ? 3 : 1 }, (_, store) => (
          <div key={store} className="overflow-hidden rounded-md border border-dark-border">
            {summary && <div className="flex items-center justify-between border-b border-dark-border bg-dark-bg3 px-3 py-2"><SkBlock width={110} height={12} /><SkBlock width={70} height={20} /></div>}
            {Array.from({ length: 3 }, (_, row) => (
              <div key={row} className="flex items-center gap-3 border-b border-dark-border/40 px-3 py-2 last:border-0">
                <SkBlock width={36} height={36} className="shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-2"><SkBlock width="65%" height={11} /><SkBlock width="42%" height={8} /></div>
                <SkBlock width={summary ? 26 : 66} height={summary ? 12 : 22} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </PageSkeleton>
  );
}

function WholesaleOrderSkeleton() {
  return (
    <PageSkeleton name="Shopify order" variant="detail" className="!min-h-0">
      <div className="space-y-4">
        <section className="space-y-4 rounded-md border border-dark-border p-3">
          <SkBlock width={150} height={16} />
          <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            {["Customer", "Payment", "Shipping", "Total"].map(label => <div key={label} className="flex items-center justify-between gap-3"><span className="text-xs text-dark-text3">{label}</span><SkBlock width={90} height={10} /></div>)}
          </div>
          <div className="space-y-3 border-t border-dark-border pt-3">{[0, 1].map(row => <div key={row} className="flex justify-between gap-3"><SkBlock width="65%" height={22} /><SkBlock width={25} height={12} /></div>)}</div>
        </section>
        <section className="space-y-3 rounded-md border border-dark-border p-3"><SkBlock width={170} height={14} /><SkBlock width="100%" height={80} /><SkBlock width={120} height={32} /></section>
      </div>
    </PageSkeleton>
  );
}

type Tone = "risk" | "warn" | "ok" | "slate";

const PILL: Record<Tone, string> = {
  risk:  "border-red-200 bg-red-50 text-red-700 ring-red-500/10 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400 dark:ring-red-400/10",
  warn:  "border-amber-200 bg-amber-50 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-400 dark:ring-amber-400/10",
  ok:    "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  slate: "border-slate-200 bg-slate-50 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
};

function Pill({ tone = "slate", className = "", children }: {
  tone?: Tone; className?: string; children: React.ReactNode;
}) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-md border px-2 py-1 text-[11px] font-semibold leading-none ring-1 ring-inset shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${PILL[tone]} ${className}`}>
      {children}
    </span>
  );
}

const STATUS_TONE: Record<string, Tone> = {
  open: "risk", waiting: "warn", decided: "slate", cancel: "warn", done: "ok", other: "slate",
};

function Section({ title, children, action, compact = false }: {
  title: string; children: React.ReactNode; action?: React.ReactNode; compact?: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-dark-bg2 dark:border-dark-border">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-dark-border dark:bg-dark-bg3">
        <h3 className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-dark-text3">{title}</h3>
        {action}
      </header>
      <div className={compact ? "p-2 sm:p-3" : "p-4 sm:p-5"}>{children}</div>
    </section>
  );
}

function Fact({ label, children, compact = false }: { label: string; children: React.ReactNode; compact?: boolean }) {
  return (
    <div className={compact ? "min-w-0 px-3 py-2" : "min-w-0 px-4 py-3 sm:px-5"}>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-dark-text3">{label}</div>
      <div className="mt-1.5 min-w-0 text-[13px] font-semibold text-dark-text">{children}</div>
    </div>
  );
}

function Empty({ icon: Icon, children }: { icon: React.ElementType; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <Icon size={20} aria-hidden className="text-dark-text3" />
      <p className="max-w-sm text-[12px] leading-relaxed text-dark-text3">{children}</p>
    </div>
  );
}

function shortDate(value: string): string {
  if (!value) return "—";
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// ── 1. what is short ──────────────────────────────────────────

/** A labelled figure. Three of these side by side answer "how short is this
 *  line" faster than a sentence does, and they line up down the list because
 *  every card lays them out the same way. */
function Stat({ label, value, tone = "plain" }: {
  label: string; value: React.ReactNode; tone?: "plain" | "short";
}) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{label}</div>
      <div className={`mt-0.5 text-[15px] font-bold tabular-nums ${
        tone === "short" ? "text-rose-600 dark:text-rose-400" : "text-dark-text"
      }`}>
        {value}
      </div>
    </div>
  );
}

/** One row of badges behind a fixed-width label, so Colours and Sizes stack
 *  into a readable column instead of two ragged lines. */
function BadgeRow({ label, values, tone = "slate" }: {
  label: string; values: string[]; tone?: Tone;
}) {
  if (!values.length) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5">
      <span className="w-[58px] shrink-0 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
        {label}
      </span>
      <span className="flex flex-wrap gap-1.5">
        {values.map(v => <Pill key={v} tone={tone}>{v}</Pill>)}
      </span>
    </div>
  );
}

function ItemsPanel({ order }: { order: OosOrder }) {
  if (!order.items.length) return <Empty icon={PackageX}>No out-of-stock lines were written against this order.</Empty>;
  const unitsShort = order.items.reduce((total, item) => total + Math.max(0, item.qty_ordered - item.qty_available), 0);
  const approved = order.items.filter(item => item.approved_sku).length;
  return <Section compact title={`Out of stock - ${order.items.length} ${order.items.length === 1 ? "line" : "lines"}`} action={<div className="flex flex-wrap gap-1.5"><Pill tone={unitsShort > 0 ? "risk" : "ok"}>{unitsShort} units short</Pill>{approved > 0 && <Pill tone="ok">{approved} replaced</Pill>}</div>}>
    <div className="min-w-0"><ProductTableView id="WholesaleOosDrawer-items" label="Order shortages" localControls className="min-w-0 max-h-[60vh] overflow-auto"><table className="w-full min-w-[620px] border-collapse text-left text-xs">
      <caption className="sr-only">Recorded shortages. Check Replacements for live stock.</caption>
      <thead><tr className="border-b-2 border-dark-border text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{["SKU", "Ordered", "In stock", "Short", "Colours", "Sizes", "Approved replacement"].map(label => <th key={label} className="px-2 py-2.5">{label}</th>)}</tr></thead>
      <tbody className="divide-y divide-dark-border/50">{order.items.map((item, index) => {
        const short = Math.max(0, item.qty_ordered - item.qty_available);
        return <tr key={`${item.sku}-${index}`} className="align-top hover:bg-dark-bg3/50 h-10">
          <td className="px-2 py-2 font-mono text-[11px] font-semibold text-dark-text">{item.sku || "-"}</td>
          <td className="px-2 py-2 tabular-nums">{item.qty_ordered || 0}</td><td className="px-2 py-2 tabular-nums">{item.qty_available}</td>
          <td className={`px-2 py-2 font-semibold tabular-nums ${short > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>{short}</td>
          <td className="px-2 py-2"><div className="flex flex-wrap gap-1">{item.colors.length ? item.colors.map(value => <span key={value} className="rounded border border-dark-border bg-dark-bg3 px-1.5 py-0.5 text-[10px]">{value}</span>) : "-"}</div></td>
          <td className="px-2 py-2"><div className="flex flex-wrap gap-1">{item.sizes.length ? item.sizes.map(value => <span key={value} className="rounded border border-dark-border bg-dark-bg3 px-1.5 py-0.5 text-[10px]">{value}</span>) : "-"}</div></td>
          <td className="px-2 py-2 text-[11px]">{item.approved_sku ? <span className="font-medium text-emerald-700 dark:text-emerald-400">{item.approved_sku}{item.approved_qty ? ` x ${item.approved_qty}` : ""}</span> : "-"}</td>
        </tr>;
      })}</tbody>
    </table></ProductTableView></div>
  </Section>;
}

// ── 2. stock across the stores ────────────────────────────────

function StockPanel({ order }: { order: OosOrder }) {
  const [sku, setSku] = useState(order.items[0]?.sku || "");
  const [data, setData] = useState<Inventory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* `force` is what the Check again button sends: without it the server may
     answer from its few-second cache, and a button labelled "check again" that
     returns the same cached number is a button that lies. */
  const load = useCallback(async (target: string, force = false) => {
    if (!target) return;
    setBusy(true); setError(null);
    try {
      setData(await api.getWholesaleOosInventory(target, "", force) as Inventory);
    } catch (e: any) {
      setError(e?.message || "Could not read stock from Shopify.");
    } finally { setBusy(false); }
  }, []);

  useEffect(() => { load(sku); }, [sku, load]);

  const offerable = (data?.stores ?? []).reduce(
    (total, store) => total + store.variants.filter(v => v.quantity > 0).length, 0,
  );

  if (!order.items.length) {
    return <Empty icon={Boxes}>There is no SKU on this order to look up.</Empty>;
  }

  return (
    <div className="space-y-4">
      {order.items.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {order.items.map((item, index) => (
            <button
              key={`${item.sku}-${index}`}
              type="button"
              onClick={() => setSku(item.sku)}
              className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                sku === item.sku
                  ? "border-dark-accent/40 bg-dark-accent/10 text-dark-accent"
                  : "border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text2 dark:hover:bg-dark-bg3"
              }`}
            >
              {item.sku}
            </button>
          ))}
        </div>
      )}

      <Section
        title={data ? `Replacements available · style ${data.style}` : "Replacements available"}
        action={
          <div className="flex items-center gap-2">
            {data && (
              <span className="text-[11px] text-slate-500 dark:text-dark-text3">
                Checked {new Date(data.checked_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
              </span>
            )}
            <button
              type="button" onClick={() => load(sku, true)} disabled={busy}
              className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
             aria-busy={busy}>
              <RefreshCw size={12} aria-hidden />  {busy ? "Checking…" : "Check again"} </button>
          </div>
        }
      >
        {error && (
          <p className="mb-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
            <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0" /> {error}
          </p>
        )}

        {<PageLoadingBoundary compact loading={!!(busy && !data)} skeleton={<WholesaleStockSkeleton summary />}>{busy && !data ? null : !data ? null : (
          <div className="space-y-4">
            {/* The summary first, because it is the question being asked: can
                this customer be offered anything, and in what colour and size.
                The per-store breakdown below is the evidence for it. */}
            <div className="relative overflow-hidden rounded-md border border-dark-border bg-dark-bg3">
              <span
                aria-hidden
                className={`absolute inset-y-0 left-0 w-[3px] ${offerable > 0 ? "bg-emerald-500" : "bg-rose-500"}`}
              />
              <div className="px-3.5 py-3 pl-4">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                  Can this customer be offered anything
                </div>
                <p className="mt-1 text-[15px] font-bold text-dark-text">
                  {offerable > 0
                    ? `${offerable} ${offerable === 1 ? "variant" : "variants"} in stock`
                    : "Nothing of this style, anywhere"}
                </p>
              </div>

              {offerable > 0 && (
                <div className="space-y-1.5 border-t border-dark-border/60 px-3.5 py-2.5 pl-4">
                  <BadgeRow label="Colours" values={data.colors_in_stock} tone="ok" />
                  <BadgeRow label="Sizes" values={data.sizes_in_stock} tone="ok" />
                </div>
              )}
            </div>

            {data.stores.map(store => {
              const inStock = store.variants.filter(v => v.quantity > 0);
              return (
                <div key={store.store} className="overflow-hidden rounded-md border border-dark-border">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dark-border bg-dark-bg3 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-dark-text">
                      <Store size={12} aria-hidden /> {store.store}
                      {store.store === order.store && <Pill tone="slate">this order</Pill>}
                    </span>
                    {store.ok
                      ? <Pill tone={inStock.length ? "ok" : "slate"}>
                          {inStock.length ? `${inStock.length} in stock` : "none in stock"}
                        </Pill>
                      : <Pill tone="warn">could not be reached</Pill>}
                  </div>

                  {!store.ok ? (
                    <p className="px-3 py-2.5 text-[12px] text-dark-text3">{store.error}</p>
                  ) : !store.variants.length ? (
                    <p className="px-3 py-2.5 text-[12px] text-dark-text3">This store does not carry the style.</p>
                  ) : (
                    <ul className="divide-y divide-dark-border/40">
                      {store.variants.map(v => (
                        <li key={`${store.store}-${v.variant_id}`} className="flex items-center gap-3 px-3 py-2">
                          {v.image
                            ? <img src={v.image} alt="" className="h-9 w-9 shrink-0 rounded object-cover" />
                            : <span aria-hidden className="h-9 w-9 shrink-0 rounded bg-dark-bg3" />}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12px] text-dark-text2">{v.sku}</span>
                            <span className="block truncate text-[11px] text-dark-text3">
                              {[v.color, v.size].filter(Boolean).join(" · ") || v.title}
                            </span>
                          </span>
                          <span className={`shrink-0 text-[12px] font-semibold tabular-nums ${
                            v.quantity > 0 ? "text-emerald-700 dark:text-emerald-400" : "text-slate-400 dark:text-dark-text3"
                          }`}>
                            {v.quantity}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}</PageLoadingBoundary>}
      </Section>
    </div>
  );
}

// ── 3. the decision, written back to the sheet ────────────────

function DecisionPanel({ order, canEdit, onSaved }: {
  order: OosOrder; canEdit: boolean; onSaved: (o: OosOrder) => void;
}) {
  const [decision, setDecision] = useState(order.decision || "");
  const [final, setFinal] = useState(order.final || "");
  const [comments, setComments] = useState("");
  const [recount, setRecount] = useState(order.recounted);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const changed =
    decision !== (order.decision || "") ||
    final !== (order.final || "") ||
    recount !== order.recounted ||
    comments.trim().length > 0;

  async function save() {
    setBusy(true); setError(null);
    try {
      const r: any = await api.setWholesaleOosDecision(order.sheet_row, {
        decision, final, comments: comments.trim(),
        // Only sent when it actually moved: null leaves the sheet's checkbox
        // alone, so saving a comment never silently unticks a recount.
        recount: recount === order.recounted ? null : recount,
      });
      onSaved(r.order);
      setComments(""); setConfirming(false); setDone(true);
    } catch (e: any) {
      setError(e?.message || "The sheet did not accept that.");
      setConfirming(false);
    } finally { setBusy(false); }
  }

  if (!canEdit) {
    return <Empty icon={Truck}>You have view-only access to this queue, so the decision cannot be changed here.</Empty>;
  }

  return (
    <div className="space-y-4">
      {done && (
        <p className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12px] text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
          <Check size={14} aria-hidden /> Written to the sheet.
        </p>
      )}

      <Section title="What the customer wants">
        <div className="flex flex-wrap gap-1.5">
          {DECISIONS.map(option => (
            <button
              key={option}
              type="button"
              onClick={() => { setDecision(option === decision ? "" : option); setConfirming(false); setDone(false); }}
              className={`cursor-pointer rounded-md border px-3 py-1.5 text-[12px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                decision === option
                  ? "border-dark-accent/40 bg-dark-accent/10 text-dark-accent"
                  : "border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text2 dark:hover:bg-dark-bg3"
              }`}
            >
              {option}
            </button>
          ))}
        </div>

        <div className="mt-4 border-t border-dark-border pt-3">
          <span className="mb-1.5 block text-[12px] text-dark-text3">Where it ended up</span>
          <div className="flex flex-wrap gap-1.5">
            {FINALS.map(option => (
              <button
                key={option}
                type="button"
                onClick={() => { setFinal(option === final ? "" : option); setConfirming(false); setDone(false); }}
                className={`cursor-pointer rounded-md border px-3 py-1.5 text-[12px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  final === option
                    ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                    : "border-slate-200 text-slate-600 hover:border-slate-300 dark:border-dark-border dark:text-dark-text2"
                }`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        {/* The sheet's own Recount checkbox, writable at last. It sits with
            "where it ended up" because that is the pair the sheet groups it
            with under CS Updates. */}
        <div className="mt-4 border-t border-dark-border pt-3">
          <span className="mb-1.5 block text-[12px] text-dark-text3">Stock recounted in the warehouse</span>
          <button
            type="button"
            role="switch"
            aria-checked={recount}
            onClick={() => { setRecount(v => !v); setConfirming(false); setDone(false); }}
            disabled={busy}
            className={`inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-[12px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              recount
                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text2 dark:hover:bg-dark-bg3"
            }`}
          >
            <span
              aria-hidden
              className={`flex h-4 w-4 items-center justify-center rounded-[3px] border transition-colors ${
                recount
                  ? "border-emerald-500 bg-emerald-500 text-white"
                  : "border-slate-300 dark:border-dark-border2"
              }`}
            >
              {recount && <Check size={11} strokeWidth={3} />}
            </span>
            {recount ? "Recounted" : "Not recounted"}
          </button>
        </div>

        <label className="mt-4 block">
          <span className="mb-1.5 block text-[12px] text-dark-text3">Add a comment</span>
          <textarea
            className="input-field min-h-[80px] w-full resize-y text-[12px]"
            placeholder="What happened, in the words the next person needs"
            value={comments}
            onChange={e => { setComments(e.target.value); setConfirming(false); setDone(false); }}
            disabled={busy}
          />
        </label>

        {order.comments && (
          <p className="mt-2 text-[11px] leading-relaxed text-dark-text3">
            Already on the sheet: {order.comments}
          </p>
        )}
      </Section>

      {error && (
        <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">
          <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {/* Step two, kept apart from the pickers: this writes into the workbook
          the whole team reads. */}
      {confirming ? (
        <Section title="Write this to the sheet">
          <p className="text-[12px] leading-relaxed text-dark-text2">
            Row {order.sheet_row} will record
            {decision && <> <span className="font-semibold">{decision}</span></>}
            {final && <> and <span className="font-semibold">{final}</span></>}
            {recount !== order.recounted && (
              <>, recount <span className="font-semibold">{recount ? "ticked" : "cleared"}</span></>
            )}
            {comments.trim() && <>, with your comment</>}
            , against your name and today's date.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={save} aria-busy={busy}>
              {<Check size={13} aria-hidden />}
               {busy ? "Working…" : "Yes, write it"} </button>
            <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={() => setConfirming(false)}>
              Go back
            </button>
          </div>
        </Section>
      ) : (
        <button
          type="button"
          className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"
          disabled={!changed || busy}
          onClick={() => setConfirming(true)}
        >
          <Truck size={13} aria-hidden /> Save to the sheet
        </button>
      )}
    </div>
  );
}

// ── 4. the live order, and the one write against it ───────────

function ShopifyPanel({ order, canEdit }: { order: OosOrder; canEdit: boolean }) {
  const [live, setLive] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setLive(await api.getWholesaleOosShopifyOrder(order.sheet_row));
    } catch (e: any) {
      setError(e?.message || "Could not load this order from Shopify.");
    } finally { setLoading(false); }
  }, [order.sheet_row]);

  useEffect(() => { load(); }, [load]);

  async function send() {
    setBusy(true); setError(null);
    try {
      await api.postWholesaleOosShopifyNote(order.sheet_row, note.trim());
      setNote(""); setConfirming(false); setDone(true);
      load();
    } catch (e: any) {
      setError(e?.message || "Shopify did not accept that.");
      setConfirming(false);
    } finally { setBusy(false); }
  }

  if (loading) {
    return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <WholesaleOrderSkeleton />
    )}>{null}</PageLoadingBoundary>;
  }

  if (error && !live) {
    return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <WholesaleOrderSkeleton />
    )}>{(
      <div className="space-y-3">
        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" /> {error}
        </p>
        <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onClick={load}>
          Try again
        </button>
      </div>
    )}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!!(loading)} skeleton={(
      <WholesaleOrderSkeleton />
    )}>{(
    <div className="space-y-4">
      {done && (
        <p className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12px] text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
          <Check size={14} aria-hidden /> Added to the order in Shopify.
        </p>
      )}

      <Section
        title={live?.name || `Order ${order.order_number}`}
        action={
          live?.admin_url && (
            <a
              href={live.admin_url} target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <ExternalLink size={12} aria-hidden /> Open in Shopify
            </a>
          )
        }
      >
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-[12px] text-dark-text3">Customer</dt>
            <dd className="truncate text-[12px] text-dark-text2">{live?.customer?.name || "—"}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-[12px] text-dark-text3">Payment</dt>
            <dd className="text-[12px] text-dark-text2">{live?.financial_status || "—"}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-[12px] text-dark-text3">Shipping</dt>
            <dd className="text-[12px] text-dark-text2">{live?.fulfillment_status || "not shipped"}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-[12px] text-dark-text3">Total</dt>
            <dd className="text-[12px] tabular-nums text-dark-text2">
              {live ? `${live.currency} ${Number(live.total_price).toFixed(2)}` : "—"}
            </dd>
          </div>
        </dl>

        {!!live?.line_items?.length && (
          <ul className="mt-4 space-y-1.5 border-t border-dark-border pt-3">
            {live.line_items.map((item: any) => (
              <li key={item.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate text-[12px] text-dark-text2">{item.title}</span>
                  <span className="block truncate text-[11px] text-dark-text3">{item.sku || item.variant_title}</span>
                </span>
                <span className="shrink-0 text-[12px] tabular-nums text-dark-text3">× {item.quantity}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <AddItemSection order={order} live={live} canEdit={canEdit} onAdded={load} />

      <Section title="Add a note to the order">
        <textarea
          className="input-field min-h-[80px] w-full resize-y text-[12px]"
          placeholder="What the warehouse or the next person needs to know"
          value={note}
          onChange={e => { setNote(e.target.value); setConfirming(false); setDone(false); }}
          disabled={!canEdit || busy}
        />
        <p className="mt-2 text-[11px] leading-relaxed text-dark-text3">
          This appends to the order's note in Shopify, stamped with your name and today's date.
          Nothing already written there is replaced, and the customer is not emailed.
        </p>

        {error && live && (
          <p className="mt-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>
        )}

        <div className="mt-3">
          {confirming ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={send} aria-busy={busy}>
                {<MessageSquare size={13} aria-hidden />}
                 {busy ? "Creating…" : "Yes, add it to"} {live?.name || "the order"}
              </button>
              <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={() => setConfirming(false)}>
                Go back
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"
              disabled={!canEdit || busy || !note.trim()}
              onClick={() => setConfirming(true)}
            >
              <MessageSquare size={13} aria-hidden /> Add the note
            </button>
          )}
        </div>
      </Section>
    </div>
  )}</PageLoadingBoundary>;
}

// ── 5. the sheet's own record of the case ─────────────────────

/* Every remaining cell the workbook keeps against this order. The queue used to
   carry all 21 columns and could not be read without scrolling sideways; the
   columns did not deserve deletion, they deserved somewhere with room. This is
   that room. Read-only on purpose: the two write paths are Decision and
   Shopify, and a third one here would be a third place to get it wrong. */

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-4 py-2.5 sm:px-5">
      <dt className="shrink-0 text-[12px] text-dark-text3">{label}</dt>
      <dd className="min-w-0 text-right text-[12px] font-medium text-dark-text2">{children}</dd>
    </div>
  );
}

function Blank() {
  return <span className="font-normal text-dark-text3">Not filled in</span>;
}

function RecordPanel({ order }: { order: OosOrder }) {
  const replacements = order.items.filter(i => i.approved_sku);

  return (
    <div className="space-y-4">
      <Section title="Where the case stands">
        <dl className="-mx-4 divide-y divide-dark-border/60 sm:-mx-5">
          <Row label="Date sent">{shortDate(order.date)}</Row>
          <Row label="Store">{order.channel || <Blank />}</Row>
          <Row label="Order"><span className="font-mono tabular-nums">{order.order_number}</span></Row>
          <Row label="What CX want">
            {order.decision ? <Pill tone="warn">{order.decision}</Pill> : <Blank />}
          </Row>
          <Row label="Recount">
            {order.recounted
              ? <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400"><Check size={13} aria-hidden /> Recounted</span>
              : <Blank />}
          </Row>
          <Row label="Final">
            {order.final
              ? <Pill tone={/cancel/i.test(order.final) ? "warn" : "ok"}>{order.final}</Pill>
              : <Blank />}
          </Row>
          <Row label="Last update">{order.last_update ? shortDate(order.last_update) : <Blank />}</Row>
          <Row label="Person on the sheet">{order.person || <Blank />}</Row>
        </dl>
      </Section>

      <Section title="Approved replacements">
        {replacements.length ? (
          <ul className="space-y-2">
            {replacements.map((item, index) => (
              <li key={`${item.sku}-${index}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dark-border bg-dark-bg3 px-3 py-2.5">
                <span className="min-w-0 text-[12px] text-dark-text3">
                  for <span className="font-mono font-semibold text-dark-text2">{item.sku}</span>
                </span>
                <span className="inline-flex items-center gap-2">
                  <Pill tone="ok">{item.approved_sku}</Pill>
                  {item.approved_qty && (
                    <span className="text-[12px] tabular-nums text-dark-text3">&times; {item.approved_qty}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon={Boxes}>Nothing has been approved as a replacement on the sheet yet.</Empty>
        )}
      </Section>

      <Section title="Customer contact">
        <dl className="-mx-4 divide-y divide-dark-border/60 sm:-mx-5">
          <Row label="Viktor outreach">{order.viktor_status || <Blank />}</Row>
          <Row label="Freshdesk ticket">
            {order.ticket_id ? <span className="tabular-nums">{order.ticket_id}</span> : <Blank />}
          </Row>
          <Row label="Response received">{order.responded_at || <Blank />}</Row>
          <Row label="Minerva">{order.minerva || <Blank />}</Row>
        </dl>

        {order.customer_request && (
          <div className="mt-4 border-t border-dark-border pt-3">
            <span className="mb-1.5 block text-[12px] text-dark-text3">What the customer asked for</span>
            <p className="whitespace-pre-line text-[12px] leading-relaxed text-dark-text2">{order.customer_request}</p>
          </div>
        )}
      </Section>

      <Section title="Comments">
        {order.comments
          ? <p className="whitespace-pre-line text-[12px] leading-relaxed text-dark-text2">{order.comments}</p>
          : <Empty icon={MessageSquare}>Nobody has written a comment against this order.</Empty>}
      </Section>
    </div>
  );
}

// ── 4b. putting a replacement line onto the live order ────────

/* The one control in this drawer that changes what the customer is charged.
   It is deliberately a three-step act — choose the SKU being replaced, choose a
   variant that is actually on a shelf, then confirm against a sentence naming
   the order — because "add items" against a live invoice has no undo that does
   not involve a refund. Stock is re-read by the server at the moment of the
   write, so a shelf that emptied while this panel sat open fails loudly. */
function AddItemSection({ order, live, canEdit, onAdded }: {
  order: OosOrder;
  live: any;
  canEdit: boolean;
  onAdded: () => void;
}) {
  const [sku, setSku] = useState(order.items[0]?.sku || "");
  const [stock, setStock] = useState<Inventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosen, setChosen] = useState<Variant | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [notify, setNotify] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  const load = useCallback(async (target: string) => {
    if (!target) return;
    setLoading(true); setError(null); setChosen(null);
    try {
      setStock(await api.getWholesaleOosInventory(target) as Inventory);
    } catch (e: any) {
      setError(e?.message || "Could not read stock from Shopify.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(sku); }, [sku, load]);

  // Only what is genuinely on a shelf can be offered, and the store it sits in
  // is part of the choice, so the same SKU in two stores stays two options.
  const offerable = (stock?.stores ?? []).flatMap(s =>
    s.ok ? s.variants.filter(v => v.quantity > 0).map(v => ({ ...v, store: s.store })) : [],
  );

  async function add() {
    if (!chosen) return;
    setBusy(true); setError(null);
    try {
      const r: any = await api.addWholesaleOosShopifyItem(order.sheet_row, {
        variant_id: chosen.variant_id,
        quantity,
        expected_order_id: String(live?.id ?? ""),
        notify_customer: notify,
      });
      setAdded(`${r.added.quantity} × ${r.added.sku || r.added.title} added to ${r.order?.name || "the order"}.`);
      setChosen(null); setQuantity(1); setConfirming(false);
      onAdded();
    } catch (e: any) {
      setError(e?.message || "Shopify did not accept that.");
      setConfirming(false);
    } finally { setBusy(false); }
  }

  if (!canEdit) {
    return (
      <Section title="Add a replacement to this order">
        <Empty icon={ShoppingBag}>You have view-only access, so items cannot be added from here.</Empty>
      </Section>
    );
  }

  return (
    <Section title="Add a replacement to this order">
      {added && (
        <p className="mb-3 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12px] text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
          <Check size={14} aria-hidden /> {added}
        </p>
      )}

      {order.items.length > 1 && (
        <div className="mb-3">
          <span className="mb-1.5 block text-[12px] text-dark-text3">Replacing which short SKU</span>
          <div className="flex flex-wrap gap-1.5">
            {order.items.map((item, index) => (
              <button
                key={`${item.sku}-${index}`}
                type="button"
                onClick={() => { setSku(item.sku); setAdded(null); }}
                className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  sku === item.sku
                    ? "border-dark-accent/40 bg-dark-accent/10 text-dark-accent"
                    : "border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-dark-border dark:text-dark-text2 dark:hover:bg-dark-bg3"
                }`}
              >
                {item.sku}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <p className="mb-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">
          <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<WholesaleStockSkeleton />}>{loading ? null : !offerable.length ? (
        <Empty icon={Boxes}>Nothing of this style is in stock in any store, so there is nothing to add.</Empty>
      ) : (
        <>
          <span className="mb-1.5 block text-[12px] text-dark-text3">Pick what to send instead</span>
          <ul className="max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
            {offerable.map(v => {
              const on = chosen?.variant_id === v.variant_id;
              return (
                <li key={`${v.store}-${v.variant_id}`}>
                  <button
                    type="button"
                    onClick={() => { setChosen(v); setQuantity(1); setConfirming(false); setAdded(null); }}
                    aria-pressed={on}
                    className={`flex w-full cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                      on
                        ? "border-dark-accent/40 bg-dark-accent/10"
                        : "border-slate-200 hover:bg-slate-50 dark:border-dark-border dark:hover:bg-dark-bg3"
                    }`}
                  >
                    {v.image
                      ? <img src={v.image} alt="" className="h-9 w-9 shrink-0 rounded object-cover" />
                      : <span aria-hidden className="h-9 w-9 shrink-0 rounded bg-dark-bg3" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-semibold text-dark-text2">{v.sku}</span>
                      <span className="block truncate text-[11px] text-dark-text3">
                        {[v.color, v.size].filter(Boolean).join(" · ") || v.title} · {v.store}
                      </span>
                    </span>
                    <Pill tone="ok">{v.quantity} in stock</Pill>
                  </button>
                </li>
              );
            })}
          </ul>

          {chosen && (
            <div className="mt-4 border-t border-dark-border pt-3">
              <div className="flex flex-wrap items-end gap-4">
                <label className="block">
                  <span className="mb-1.5 block text-[12px] text-dark-text3">How many</span>
                  <input
                    type="number" min={1} max={chosen.quantity}
                    className="input-field h-[32px] w-[90px] text-[12px]"
                    value={quantity}
                    onChange={e => {
                      const n = Number(e.target.value);
                      setQuantity(Number.isFinite(n) ? Math.min(Math.max(1, n), chosen.quantity) : 1);
                      setConfirming(false);
                    }}
                    disabled={busy}
                  />
                </label>
                <label className="flex cursor-pointer items-center gap-2 pb-1.5 text-[12px] text-dark-text2">
                  <input
                    type="checkbox" className="cursor-pointer"
                    checked={notify}
                    onChange={e => { setNotify(e.target.checked); setConfirming(false); }}
                    disabled={busy}
                  />
                  Email the customer about this change
                </label>
              </div>

              {confirming ? (
                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <p className="text-[12px] leading-relaxed text-amber-800 dark:text-amber-300">
                    <span className="font-semibold">{quantity} × {chosen.sku}</span> will be added to{" "}
                    <span className="font-semibold">{live?.name || `order ${order.order_number}`}</span>, which changes
                    what the customer is invoiced.{" "}
                    {notify ? "Shopify will email them." : "The customer will not be emailed."}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="btn-primary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={add} aria-busy={busy}>
                      {<Check size={13} aria-hidden />}
                       {busy ? "Creating…" : "Yes, add it to the order"} </button>
                    <button type="button" className="btn-secondary cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" disabled={busy} onClick={() => setConfirming(false)}>
                      Go back
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-primary mt-3 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"
                  disabled={busy || !live?.id}
                  onClick={() => setConfirming(true)}
                >
                  <ShoppingBag size={13} aria-hidden /> Add to the order
                </button>
              )}
            </div>
          )}
        </>
      )}</PageLoadingBoundary>}
    </Section>
  );
}

// ── the drawer itself ─────────────────────────────────────────

export default function WholesaleOosDrawer({
  order, canEdit, people, onClose, onAssignmentChange, onOrderChange, position = 1, total = 1, onPrevious, onNext, selectedTab, onTabChange,
}: {
  position?: number; total?: number; onPrevious?: () => void; onNext?: () => void; selectedTab?: string; onTabChange?: (tab: string) => void;
  order: OosOrder;
  canEdit: boolean;
  people: { id?: number; name: string; email?: string }[];
  onClose: () => void;
  onAssignmentChange?: (sheetRow: number, assignment: any) => void;
  onOrderChange?: (order: OosOrder) => void;
}) {
  const [notes, setNotes] = useUserPreferenceState<Record<string, string>>("wholesaleOos.orderNotes", {}, canEdit);
  const [assigning, setAssigning] = useState(false);
  /* Assigning is cheap; raising a tracked task is not, so it is opt-in and the
     choice is remembered while the drawer is open. The queue's inline menu
     never raises one — this is the considered place to do it. */
  const [asTask, setAsTask] = useState(false);
  const [task, setTask] = useState<{ display_id: string; created: boolean } | null>(null);
  const owner = order.assignment?.assignee || order.person || "";

  async function assign(name: string) {
    setAssigning(true);
    try {
      if (name) {
        const person = people.find(p => p.name === name);
        const r: any = await api.setWholesaleOosAssignment(order.sheet_row, name, "", {
          assignee_id: person?.id ?? null,
          create_task: asTask && !!person?.id,
        });
        onAssignmentChange?.(order.sheet_row, r.assignment);
        if (r.task) setTask({ display_id: r.task.display_id, created: r.task.created });
      } else {
        await api.clearWholesaleOosAssignment(order.sheet_row);
        onAssignmentChange?.(order.sheet_row, null);
        setTask(null);
      }
    } catch { /* the queue's own control reports failures; this is the quiet path */ }
    finally { setAssigning(false); }
  }

  return <ProductErrorDetailModal issueKey={JSON.stringify(["wholesale-oos", order.id])} title={order.order_number} content="" contextLabel="Wholesale OOS" canEdit={canEdit} onClose={onClose}
    layoutKey="wholesaleOos.modalSections.v1" sizeStorageKey="tdo.wholesaleOos.dialogSize.v1" selectedTab={selectedTab} onSelectedTabChange={onTabChange}
    badge={<div className="flex flex-wrap items-center gap-2">{order.decision ? <Pill tone="warn">{order.decision}</Pill> : <Pill tone="risk">No decision yet</Pill>}{order.final && <Pill tone={/cancel/i.test(order.final) ? "warn" : "ok"}>{order.final}</Pill>}</div>}
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous wholesale OOS order" disabled={!onPrevious} onClick={onPrevious} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="min-w-8 border-x border-dark-border px-2 text-center text-[11px] text-dark-text3" title={`${position} of ${total}`}>{position}</span><button type="button" aria-label="Next wholesale OOS order" disabled={!onNext} onClick={onNext} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>}
    extraTabs={[{ key: "overview", label: "Overview", icon: <PackageX size={14} /> }, ...PANELS.filter(panel => panel.key !== "items").map(panel => ({ key: panel.key, label: panel.label, icon: <panel.icon size={14} /> }))]}
    renderExtraTab={panel => <>
      {panel === "overview" && <div className="space-y-3">
      <div className="grid shrink-0 grid-cols-2 divide-x divide-y divide-slate-200 border-b border-slate-200 bg-slate-50 dark:divide-dark-border dark:border-dark-border dark:bg-dark-bg sm:grid-cols-4 sm:divide-y-0">
        <Fact compact label="Store">{order.channel || "—"}</Fact>
        <Fact compact label="Sent">{shortDate(order.date)}</Fact>
        <Fact compact label="Ticket">
          {order.ticket_id
            ? <span className="tabular-nums">{order.ticket_id}</span>
            : <span className="font-normal text-dark-text3">None</span>}
        </Fact>
        <Fact compact label="Handled by">
          {canEdit ? (
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <label htmlFor={`woos-assign-${order.sheet_row}`} className="sr-only">Choose a person</label>
                <ProductSelect aria-label="Choose a person"
                  id={`woos-assign-${order.sheet_row}`}
                  className="input-field h-[30px] min-w-0 flex-1 cursor-pointer text-[12px] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  value={owner}
                  disabled={assigning}
                  onChange={e => assign(e.target.value)}
                >
                  <option value="">Nobody yet</option>
                  {people.map(p => <option key={p.id ?? p.name} value={p.name}>{p.name}</option>)}
                  {owner && !people.some(p => p.name === owner) && <option value={owner}>{owner}</option>}
                </ProductSelect>
                {assigning && <span role="status" aria-live="polite" className="inline-flex items-center gap-1 text-xs text-dark-text3"><Clock size={13} aria-hidden /> Assigning…</span>}
              </div>

              <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-[11px] font-normal text-dark-text3">
                <input
                  type="checkbox" className="cursor-pointer"
                  checked={asTask}
                  onChange={e => setAsTask(e.target.checked)}
                  disabled={assigning}
                />
                Raise a work order too
              </label>

              {task && (
                <span className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  <ClipboardList size={11} aria-hidden />
                  {task.created ? "Task raised" : "Task handed over"} · {task.display_id}
                </span>
              )}
            </div>
          ) : owner ? (
            <span className="inline-flex items-center gap-1.5"><UserRound size={12} aria-hidden /> {owner}</span>
          ) : "—"}
        </Fact>
      </div>


        <ItemsPanel order={order} />
        <div className="[&_textarea]:!h-[88px] [&_textarea]:!min-h-[88px]"><NotesBox value={notes[order.id] ?? order.comments ?? ""} disabled={!canEdit} label={`Notes for wholesale order ${order.order_number}`} onSave={async text => { if (!canEdit) return false; setNotes(previous => ({ ...previous, [order.id]: text })); return true; }} /></div>
      </div>}
      {panel === "stock" && <StockPanel order={order} />}
      {panel === "decision" && <DecisionPanel order={order} canEdit={canEdit} onSaved={updated => onOrderChange?.(updated)} />}
      {panel === "shopify" && <ShopifyPanel order={order} canEdit={canEdit} />}
      {panel === "record" && <RecordPanel order={order} />}
    </>} />;
}
