/**
 * Sales — where sales come from, whether they're up or down, and why.
 * The block on top explains the change (visits × buy rate × order size, then
 * returns), names what moved most, shows where shoppers leave, and the last
 * 26 weeks. Below, every source, channel, category, product and state is
 * compared with the same number of days before. Data: backend/v2/sources/sales.py (Shopify).
 */
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import type { MasterConfig } from "../templates/master/MasterTemplate";
import type { PageData, TreeRow } from "../types";
import { formatValue } from "../ui/format";

interface Driver { key: string; label: string; now: number | null; before: number | null; change: number | null; type: "number" | "percent" | "currency"; good_down?: boolean }
interface Mover { name: string; kind: string; diff: number; now: number; before: number; row: string }
interface Story {
  store: string; sold: number; before: number; change: number | null; last_year: number; vs_ly: number | null; why: string;
  drivers: Driver[]; down: Mover[]; up: Mover[];
  funnel: { label: string; now: number; before: number; rate: number | null; rate_before: number | null }[];
  weeks: { week: string; sold: number; returns: number; orders: number }[];
}
const money = (n: number) => formatValue("currency", n, { compact: true });
const val = (d: Driver, v: number | null) => (v === null ? "–" : d.type === "percent" ? `${v.toFixed(2)}%` : d.type === "currency" ? money(v) : Math.round(v).toLocaleString());

function Change({ value, goodDown = false, big = false }: { value: number | null | undefined; goodDown?: boolean; big?: boolean }) {
  if (value === null || value === undefined) return <span className="text-dark-text3">–</span>;
  const flat = Math.abs(value) < 1;
  const good = flat ? null : value > 0 !== goodDown;
  const tone = good === null ? "text-dark-text3" : good ? "text-emerald-600 dark:text-emerald-300" : "text-red-600 dark:text-red-300";
  const Icon = flat ? Minus : value > 0 ? ArrowUpRight : ArrowDownRight;
  return <span className={`inline-flex items-center gap-0.5 font-semibold tabular-nums ${tone} ${big ? "text-[17px]" : "text-[15px]"}`}><Icon size={big ? 16 : 13} />{Math.abs(value).toFixed(0)}%</span>;
}

function WhyPanel({ data }: { data: PageData | undefined }) {
  const [, setParams] = useSearchParams();
  const meta = data?.meta as { story?: Story; range?: { start: string; end: string; prev_start: string; prev_end: string; days: number } } | undefined;
  const s = meta?.story;
  if (!s) return null;
  const rg = meta?.range;
  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const when = rg ? `${day(rg.start)} – ${day(rg.end)}` : "last 30 days";
  const before = rg ? `the ${rg.days} day${rg.days === 1 ? "" : "s"} before (${day(rg.prev_start)} – ${day(rg.prev_end)}, ${money(s.before)})` : `the period before (${money(s.before)})`;
  const open = (row: string) => setParams((p) => { const n = new URLSearchParams(p); n.set("row", row); return n; });
  const maxW = Math.max(1, ...s.weeks.map((w) => w.sold));
  const down = (s.change ?? 0) < 0;
  return (
    <div className="space-y-3 rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">Why {s.store} sales moved · {when}</span>
      </div>
      <p className="text-[17px] font-semibold leading-snug text-dark-text">
        {s.store} sold {money(s.sold)}: {down ? "down" : "up"} <Change value={s.change} big /> from {before}
        {s.vs_ly !== null && <> and {s.vs_ly >= 0 ? "up" : "down"} <Change value={s.vs_ly} big /> on the same days last year</>}. <span className="font-normal text-dark-text2">{s.why}</span>
      </p>

      <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {s.drivers.map((d) => (
          <div key={d.key} className="rounded-xl border border-dark-border bg-dark-bg px-3 py-2">
            <div className="flex items-center justify-between text-[13px] font-bold uppercase tracking-wide text-dark-text3">{d.label}<Change value={d.change} goodDown={d.good_down} /></div>
            <div className="text-[20px] font-bold tabular-nums text-dark-text">{val(d, d.now)}</div>
            <div className="text-[13px] text-dark-text3">was {val(d, d.before)}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Movers title="What pulled sales down" list={s.down} tone="red" onOpen={open} empty="Nothing fell by much." />
        <Movers title="What pushed sales up" list={s.up} tone="green" onOpen={open} empty="Nothing grew by much." />
      </div>

      {s.funnel.length > 0 && (
        <div>
          <div className="mb-1.5 text-[13px] font-bold uppercase tracking-wide text-dark-text3">Where shoppers leave</div>
          <div className="grid gap-2 sm:grid-cols-4">
            {s.funnel.map((f, i) => {
              const worse = f.rate !== null && f.rate_before !== null && f.rate < f.rate_before * 0.85;
              return (
                <div key={f.label} className={`rounded-xl border px-3 py-2 ${worse ? "border-red-500/40 bg-red-500/5" : "border-dark-border bg-dark-bg"}`}>
                  <div className="text-[15px] text-dark-text3">{f.label}</div>
                  <div className="text-[20px] font-bold tabular-nums text-dark-text">{Math.round(f.now).toLocaleString()}</div>
                  <div className="text-[13px] text-dark-text3">{i === 0 ? `was ${Math.round(f.before).toLocaleString()}` : <>{f.rate?.toFixed(1)}% of the step before <span className={worse ? "font-semibold text-red-600 dark:text-red-300" : ""}>· was {f.rate_before?.toFixed(1)}%</span></>}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {s.weeks.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center gap-3 text-[13px] font-bold uppercase tracking-wide text-dark-text3">Sold each week · 26 weeks
            <span className="inline-flex items-center gap-1 font-normal normal-case"><span className="h-2 w-2 rounded-sm bg-indigo-500" /> sold</span>
            <span className="inline-flex items-center gap-1 font-normal normal-case"><span className="h-2 w-2 rounded-sm bg-rose-400" /> returned</span>
          </div>
          <div className="flex h-28 items-end gap-1">
            {s.weeks.map((w, i) => (
              <div key={w.week} className="relative flex h-full min-w-0 flex-1 items-end" title={`Week of ${w.week}: sold ${money(w.sold)}, returned ${money(w.returns)}, ${w.orders} orders`}>
                <div className={`w-full rounded-t ${i >= s.weeks.length - 4 ? "bg-indigo-500" : "bg-indigo-500/45"}`} style={{ height: `${(w.sold / maxW) * 100}%` }} />
                <div className="absolute inset-x-0 bottom-0 rounded-t bg-rose-400/90" style={{ height: `${(w.returns / maxW) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[13px] text-dark-text3"><span>{s.weeks[0].week}</span><span>last 4 weeks are darker</span><span>{s.weeks[s.weeks.length - 1].week}</span></div>
        </div>
      )}
    </div>
  );
}

function Movers({ title, list, tone, onOpen, empty }: { title: string; list: Mover[]; tone: "red" | "green"; onOpen: (row: string) => void; empty: string }) {
  const max = Math.max(1, ...list.map((m) => Math.abs(m.diff)));
  return (
    <div className="rounded-xl border border-dark-border bg-dark-bg p-3">
      <div className="mb-2 text-[13px] font-bold uppercase tracking-wide text-dark-text3">{title}</div>
      {list.length === 0 && <p className="text-[15px] text-dark-text3">{empty}</p>}
      <ul className="space-y-1.5">
        {list.map((m) => (
          <li key={m.row}>
            <button type="button" onClick={() => onOpen(m.row)} className="group w-full text-left">
              <div className="flex items-baseline gap-2 text-[15px]">
                <span className="min-w-0 flex-1 truncate font-medium text-dark-text group-hover:text-dark-accent">{m.name}</span>
                <span className="text-[13px] text-dark-text3">{m.kind}</span>
                <span className={`font-semibold tabular-nums ${tone === "red" ? "text-red-600 dark:text-red-300" : "text-emerald-600 dark:text-emerald-300"}`}>{m.diff > 0 ? "+" : "−"}{money(Math.abs(m.diff))}</span>
              </div>
              <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-dark-bg3"><div className={`h-full rounded-full ${tone === "red" ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${(Math.abs(m.diff) / max) * 100}%` }} /></div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const sales: MasterConfig = {
  key: "sales",
  bot: "sales-bot",
  title: "Sales",
  description: "Where sales come from, whether they're up or down, and why.",
  nameLabel: "Line",
  searchPlaceholder: "Search a source, channel, category, product, state…",
  noun: ["line", "lines"],
  pageSize: 300,
  dateRange: { defaultDays: 30 },
  checks: [],
  stats: [
    { label: "Sold", key: "sold", type: "currency", hint: "Before returns, the connected Shopify stores, in the chosen dates" },
    { label: "vs the period before", key: "change", type: "percent", hint: "The same number of days just before" },
    { label: "vs last year", key: "vs_ly", type: "percent", hint: "Same days a year ago, stores that were already selling then" },
    { label: "Orders", key: "orders", type: "number" },
    { label: "Returns", key: "returns", type: "currency" },
    { label: "Kept", key: "kept", type: "currency", hint: "Sold minus returns and discounts" },
  ],
  storeLabel: (s) => s,
  renderers: {
    change: (r: TreeRow) => <Change value={r.fields.change as number | null} />,
    vs_ly: (r: TreeRow) => <Change value={r.fields.vs_ly as number | null} />,
    diff: (r: TreeRow) => {
      const d = r.fields.diff as number | null;
      if (d === null || d === undefined) return <span className="text-dark-text3">–</span>;
      return <span className={`tabular-nums ${d < 0 ? "text-red-600 dark:text-red-300" : d > 0 ? "text-emerald-600 dark:text-emerald-300" : "text-dark-text3"}`}>{d > 0 ? "+" : d < 0 ? "−" : ""}{money(Math.abs(d))}</span>;
    },
  },
  hiddenColumns: ["store", "aov", "units", "returns", "return_rate", "kept", "vs_ly"],
  initialSort: { id: "_default", desc: true },
  views: [
    { key: "money", label: "Money", columns: ["kind", "sold", "prev", "diff", "change", "share", "orders", "aov"] },
    { key: "visits", label: "Visits", columns: ["kind", "visitors", "buy_rate", "change", "share"] },
    { key: "stores", label: "Stores", columns: ["sold", "change", "vs_ly", "orders", "aov", "returns", "return_rate", "kept", "visitors", "buy_rate"] },
  ],
  banner: ({ data }) => <WhyPanel data={data} />,
  popup: {
    kindOf: (r) => String(r.fields.kind ?? "Sales line"),
    highlight: ["sold", "prev", "change", "visitors", "buy_rate", "orders"],
    badgeFields: ["store", "kind"],
    tabs: [],
  },
};
