/**
 * Wholesale — every wholesale buyer on WDO, KOS, IA and Faire, checked
 * against their own reorder rhythm. Pop-up: Customer info, Analytics
 * (spend by month, top orders) and Work (the reach-out log, with a form).
 * Data: backend/v2/sources/wholesale.py. Template: Master.
 */
import { BarChart3, ClipboardList, Mail, MapPin, Phone, UserRound } from "lucide-react";
import { useState } from "react";
import { useCreateRowsMutation, useGetRowDetailQuery } from "../api/v2Api";
import type { PopupContext, PopupTab } from "../popup/Popup";
import type { MasterConfig } from "../templates/master/MasterTemplate";
import type { TreeRow } from "../types";
import { formatValue } from "../ui/format";

const PAGE = "wholesale";

interface Buyer {
  cid: number; store: string; store_label: string; name: string; company: string; email: string; phone: string;
  address: string; city: string; province: string; zip: string; country: string; channel: string;
  comm_notes: string; links: string; manager_notes: string; agent_notes: string; first_order: string; registered: string; segment: string;
}
interface Detail {
  months: { month: string; revenue: number; orders: number }[];
  top: { name: string; date: string; revenue: number }[];
  work: { id: number; date: string; who: string; channel: string; worked: boolean; outcome: string; notes: string }[];
}
interface WorkOptions { channels: { key: string; label: string }[]; outcomes: { key: string; label: string }[] }

const buyerOf = (r: TreeRow) => (r.detail as { wholesale?: Buyer } | undefined)?.wholesale;
const money = (n: number) => formatValue("currency", n);

function useDetail(row: TreeRow) {
  return useGetRowDetailQuery({ page: PAGE, row: row.id });
}

function Box({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
      <div className="flex items-center gap-2 border-b border-dark-border px-4 py-2.5 text-xs font-bold text-dark-text"><span className="text-dark-text3">{icon}</span>{title}</div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function Line({ k, v }: { k: string; v: React.ReactNode }) {
  if (!v) return null;
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 py-1.5 text-[13px]">
      <span className="text-dark-text3">{k}</span>
      <span className="min-w-0 break-words text-dark-text">{v}</span>
    </div>
  );
}

/* ── Customer info ───────────────────────────────────────────────────── */
function InfoTab({ row }: PopupContext) {
  const b = buyerOf(row);
  if (!b) return null;
  const place = [b.address, [b.city, b.province, b.zip].filter(Boolean).join(", "), b.country].filter(Boolean).join(" · ");
  return (
    <div className="space-y-3">
      <Box title="Contact" icon={<UserRound size={14} />}>
        <Line k="Company" v={b.company} />
        <Line k="Name" v={b.name} />
        <Line k="Email" v={b.email && <a className="inline-flex items-center gap-1 text-dark-accent" href={`mailto:${b.email}`}><Mail size={12} />{b.email}</a>} />
        <Line k="Phone" v={b.phone && <a className="inline-flex items-center gap-1 text-dark-accent" href={`tel:${b.phone}`}><Phone size={12} />{b.phone}</a>} />
        <Line k="Address" v={place && <span className="inline-flex items-start gap-1"><MapPin size={12} className="mt-0.5 shrink-0" />{place}</span>} />
        <Line k="Talks on" v={b.channel} />
        <Line k="Links" v={b.links} />
      </Box>
      <Box title="Account" icon={<ClipboardList size={14} />}>
        <Line k="Store" v={b.store_label} />
        <Line k="Signed up" v={b.registered} />
        <Line k="First order" v={b.first_order} />
        <Line k="Notes" v={b.comm_notes} />
        <Line k="Manager notes" v={b.manager_notes} />
        <Line k="Agent notes" v={b.agent_notes} />
      </Box>
    </div>
  );
}

/* ── Analytics ───────────────────────────────────────────────────────── */
function AnalyticsTab({ row }: PopupContext) {
  const { data, isLoading } = useDetail(row);
  const d = data as unknown as Detail | undefined;
  if (isLoading || !d) return <p className="text-sm text-dark-text3">Loading…</p>;
  const max = Math.max(1, ...d.months.map((m) => m.revenue));
  const year = d.months.reduce((a, m) => a + m.revenue, 0);
  const orders = d.months.reduce((a, m) => a + m.orders, 0);
  const active = d.months.filter((m) => m.orders).length;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {[["Last 12 months", money(year)], ["Orders", orders.toLocaleString()], ["Months they bought", `${active} of 12`]].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-dark-border bg-dark-bg2 px-3 py-2">
            <div className="text-[11px] uppercase tracking-wide text-dark-text3">{k}</div>
            <div className="text-lg font-bold tabular-nums text-dark-text">{v}</div>
          </div>
        ))}
      </div>
      <Box title="Spend by month" icon={<BarChart3 size={14} />}>
        <div className="flex h-40 items-end gap-1.5">
          {d.months.map((m) => (
            <div key={m.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${m.month}: ${money(m.revenue)} · ${m.orders} order${m.orders === 1 ? "" : "s"}`}>
              <div className={`w-full rounded-t ${m.revenue ? "bg-indigo-500" : "bg-dark-bg3"}`} style={{ height: `${Math.max(2, (m.revenue / max) * 100)}%` }} />
              <span className="text-[10px] text-dark-text3">{new Date(m.month + "-15").toLocaleDateString("en-US", { month: "narrow" })}</span>
            </div>
          ))}
        </div>
      </Box>
      {d.top.length > 0 && (
        <Box title="Biggest orders" icon={<ClipboardList size={14} />}>
          <table className="w-full text-[13px]">
            <tbody>
              {d.top.map((t) => (
                <tr key={t.name} className="border-t border-dark-border first:border-0">
                  <td className="py-1.5 font-medium text-dark-text">{t.name}</td>
                  <td className="py-1.5 text-dark-text3">{t.date}</td>
                  <td className="py-1.5 text-right tabular-nums text-dark-text">{money(t.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Box>
      )}
    </div>
  );
}

/* ── Work: who did what, when, how, and what happened ─────────────────── */
function WorkTab({ row, extras }: PopupContext) {
  const { data, isLoading, refetch } = useDetail(row);
  const d = data as unknown as Detail | undefined;
  const b = buyerOf(row);
  const opts = (extras.meta as { work_options?: WorkOptions } | undefined)?.work_options;
  const [create, { isLoading: saving }] = useCreateRowsMutation();
  const [channel, setChannel] = useState("");
  const [outcome, setOutcome] = useState("");
  const [worked, setWorked] = useState(true);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const channels = opts?.channels ?? [{ key: "email", label: "Email" }, { key: "phone", label: "Phone" }, { key: "instagram", label: "Instagram" }, { key: "whatsapp", label: "WhatsApp" }, { key: "sms", label: "SMS" }];
  const outcomes = opts?.outcomes ?? [];

  const add = async () => {
    if (!b || !channel) return setError("Pick how you reached them.");
    setError("");
    try {
      await create({ page: PAGE, data: { customer_id: b.cid, channel, outcome, worked, notes, occurred_at: new Date().toISOString() } }).unwrap();
      setNotes("");
      setOutcome("");
      void refetch();
    } catch (e) {
      const m = (e as { data?: { detail?: string } })?.data?.detail;
      setError(m || "Couldn't save.");
    }
  };

  return (
    <div className="space-y-3">
      <Box title="Log a reach-out" icon={<ClipboardList size={14} />}>
        <div className="grid gap-2 sm:grid-cols-3">
          <select value={channel} onChange={(e) => setChannel(e.target.value)} className="input-field h-9">
            <option value="">How?</option>
            {channels.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)} className="input-field h-9">
            <option value="">What happened?</option>
            {outcomes.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          <label className="flex h-9 items-center gap-2 text-[13px] text-dark-text2">
            <input type="checkbox" checked={worked} onChange={(e) => setWorked(e.target.checked)} className="h-4 w-4 accent-indigo-600" /> It worked
          </label>
        </div>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What was said or sent (e.g. sent 6 new styles, wants navy in 12)" className="input-field mt-2 min-h-[56px] w-full py-2" maxLength={500} />
        {error && <p className="mt-1 text-[12px] text-red-600 dark:text-red-300">{error}</p>}
        <div className="mt-2 flex justify-end">
          <button type="button" disabled={saving} onClick={() => void add()} className="btn-primary h-8">{saving ? "Saving…" : "Add to work log"}</button>
        </div>
      </Box>
      <Box title={`Work log${d ? ` · ${d.work.length}` : ""}`} icon={<ClipboardList size={14} />}>
        {isLoading || !d ? <p className="text-sm text-dark-text3">Loading…</p> : d.work.length === 0 ? (
          <p className="text-[13px] text-dark-text3">Nobody has logged a reach-out to this buyer yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-[11px] uppercase tracking-wide text-dark-text3">
                <tr><th className="py-1.5 pr-2 font-semibold">When</th><th className="pr-2 font-semibold">Who</th><th className="pr-2 font-semibold">How</th><th className="pr-2 font-semibold">What happened</th><th className="font-semibold">Notes</th></tr>
              </thead>
              <tbody>
                {d.work.map((w) => (
                  <tr key={w.id} className="border-t border-dark-border align-top">
                    <td className="whitespace-nowrap py-1.5 pr-2 text-dark-text2">{w.date}</td>
                    <td className="pr-2 py-1.5 text-dark-text">{w.who}</td>
                    <td className="pr-2 py-1.5 text-dark-text2">{w.channel}</td>
                    <td className="pr-2 py-1.5"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${w.worked ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-dark-bg3 text-dark-text2"}`}>{w.outcome || (w.worked ? "Worked" : "No luck")}</span></td>
                    <td className="py-1.5 text-dark-text2">{w.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  );
}

const infoTab: PopupTab = { key: "info", label: "Customer info", render: (ctx) => <InfoTab {...ctx} /> };
const analyticsTab: PopupTab = { key: "analytics", label: "Analytics", render: (ctx) => <AnalyticsTab {...ctx} /> };
const workTab: PopupTab = { key: "work", label: "Work", badge: ({ row }) => (Number(row.fields.worked) || undefined), render: (ctx) => <WorkTab {...ctx} /> };

const SEG_TONE: Record<string, string> = { active: "bg-emerald-500", slipping: "bg-red-500", lost: "bg-slate-400", lead: "bg-sky-500" };

export const wholesale: MasterConfig = {
  key: PAGE,
  bot: "wholesale-bot",
  title: "Wholesale",
  description: "Every wholesale buyer on WDO, KOS, IA and Faire, checked against their own reorder rhythm, with the work done on each.",
  nameLabel: "Buyer",
  searchPlaceholder: "Search company, name, email, phone, city…",
  noun: ["buyer", "buyers"],
  pageSize: 100,
  checks: [],
  isIdle: (r) => buyerOf(r)?.segment === "lost",
  idleLabel: "Lost",
  stats: [
    { label: "Buyers", key: "buyers", type: "number", hint: "Ordered at least once" },
    { label: "Buying now", key: "active", type: "number", hint: "Ordering on their usual rhythm" },
    { label: "Gone quiet", key: "quiet", type: "number", hint: "Past twice their usual gap" },
    { label: "Spend 12 months", key: "spend", type: "currency" },
    { label: "Avg order", key: "aov", type: "currency" },
    { label: "Reach-outs this week", key: "worked_week", type: "number", hint: "Logged in Work by the team" },
  ],
  storeLabel: (s) => `${s} buyers`,
  renderers: {
    store: (r) => (
      <span className="inline-flex items-center gap-1.5">
        <span className={`h-2 w-2 rounded-full ${SEG_TONE[buyerOf(r)?.segment ?? ""] ?? "bg-slate-400"}`} />
        <span className="rounded-md bg-dark-bg3 px-1.5 py-0.5 text-[11px] font-bold text-dark-text2">{String(r.fields.store ?? "")}</span>
      </span>
    ),
  },
  hiddenColumns: ["company", "contact", "lifetime", "country", "channel", "rhythm"],
  initialSort: { id: "spend_365", desc: true },
  views: [
    { key: "reorder", label: "Reorder rhythm", columns: ["store", "spend_365", "orders", "last_order", "days_since", "rhythm", "worked"] },
    { key: "contact", label: "Contact", columns: ["store", "contact", "channel", "country", "last_contact", "worked"] },
    { key: "value", label: "Value", columns: ["store", "spend_365", "lifetime", "orders", "aov"] },
  ],
  popup: {
    kindOf: (r) => `Wholesale buyer · ${buyerOf(r)?.store_label ?? ""}`,
    highlight: ["spend_365", "orders", "aov", "days_since"],
    badgeFields: ["store"],
    tabs: [infoTab, analyticsTab, workTab],
  },
};
