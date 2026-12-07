/**
 * Bookkeeping — everything the company pays for: what it is, who uses it,
 * what it costs, and whether to keep it. A bundled charge (Apple, Google…)
 * opens into the things inside it. Every charge gets a decision.
 * Data: backend/v2/sources/bookkeeping.py. Template: Master.
 */
import { FileUp, Plus, Receipt } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fileToBase64 } from "../../lib/pickDeskApi";
import { useCreateRowsMutation, useUpdateRowMutation } from "../api/v2Api";
import type { MasterConfig } from "../templates/master/MasterTemplate";
import type { PageData, TreeRow } from "../types";
import { formatValue } from "../ui/format";

const PAGE = "bookkeeping";
const DECISIONS = ["Undecided", "Keep", "Downgrade", "Cancel", "Cancelled"];
const TONE: Record<string, string> = {
  Undecided: "bg-dark-bg3 text-dark-text2 ring-dark-border",
  Keep: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300",
  Downgrade: "bg-amber-500/10 text-amber-700 ring-amber-500/30 dark:text-amber-300",
  Cancel: "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300",
  Cancelled: "bg-slate-500/10 text-slate-500 ring-slate-500/30 line-through",
};
const money = (n: number) => formatValue("currency", n);

interface Book { kind: "vendor" | "item"; raw?: string; cycle?: string; seats?: number | null; seats_used?: number | null; charges?: { date: string; amount: number }[]; usual?: number | null; inside?: number; items?: number; vendor?: string }
const bookOf = (r: TreeRow) => (r.detail as { book?: Book } | undefined)?.book;

function DecisionCell({ row, canEdit }: { row: TreeRow; canEdit: boolean }) {
  const [save, { isLoading }] = useUpdateRowMutation();
  const d = String(row.fields.decision ?? "Undecided");
  const pill = `inline-flex h-7 items-center rounded-full px-2.5 text-[15px] font-semibold ring-1 ring-inset ${TONE[d] ?? TONE.Undecided}`;
  if (!canEdit) return <span className={pill}>{d}</span>;
  return (
    <select value={d} disabled={isLoading} onClick={(e) => e.stopPropagation()} onChange={(e) => void save({ page: PAGE, row: row.id, changes: { decision: e.target.value } })}
      className={`${pill} cursor-pointer appearance-none border-0 outline-none disabled:opacity-60`} title="Keep it, pay less, or cancel">
      {DECISIONS.map((x) => <option key={x}>{x}</option>)}
    </select>
  );
}

/** A text box that saves when you leave it. */
function Saved({ row, field, label, placeholder, area, type = "text" }: { row: TreeRow; field: string; label: string; placeholder?: string; area?: boolean; type?: string }) {
  const [save] = useUpdateRowMutation();
  const cur = String(row.fields[field] ?? "");
  const [v, setV] = useState(cur);
  useEffect(() => setV(cur), [cur]);
  const commit = () => v !== cur && void save({ page: PAGE, row: row.id, changes: { [field]: v } });
  const cls = "mt-1 w-full rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60";
  return (
    <label className="block">
      <span className="text-[13px] font-bold uppercase tracking-wider text-dark-text3">{label}</span>
      {area ? <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder={placeholder} rows={2} className={cls} /> : <input type={type} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder={placeholder} className={`${cls} h-9`} />}
    </label>
  );
}

function BookPanel({ row, canEdit, children }: { row: TreeRow; canEdit: boolean; children: TreeRow[] }) {
  const b = bookOf(row);
  const [create, { isLoading }] = useCreateRowsMutation();
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  if (!b) return null;
  const monthly = Number(row.fields.monthly ?? 0);
  const charges = b.charges ?? [];
  const max = Math.max(1, ...charges.map((c) => c.amount));
  const inside = b.inside ?? 0;
  const gap = Math.round((monthly - inside) * 100) / 100;
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Receipt size={15} className="text-dark-text3" />
          <span className="text-[13px] font-bold text-dark-text">{b.kind === "item" ? `Inside the ${b.vendor} charge` : "What this charge is"}</span>
          {b.raw && <code className="rounded bg-dark-bg3 px-1.5 py-0.5 text-[13px] text-dark-text2">{b.raw}</code>}
          <span className="ml-auto"><DecisionCell row={row} canEdit={canEdit} /></span>
        </div>
        {canEdit ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2"><Saved row={row} field="what" label="What it is and what it does" placeholder="Nobody has said yet. Write it in plain words." area /></div>
            <Saved row={row} field="owner" label="Who uses it" placeholder="A person or team" />
            <Saved row={row} field="last_used" label="Last used" type="date" />
            {b.kind === "vendor" && <Saved row={row} field="renews" label="Renews on (yearly plans)" type="date" />}
            <div className={b.kind === "vendor" ? "" : "sm:col-span-2"}><Saved row={row} field="notes" label="Notes" placeholder="Login is with…, cheaper plan is…" /></div>
          </div>
        ) : <p className="text-[15px] text-dark-text2">{String(row.fields.what || "Nobody has said what this is yet.")}</p>}
      </div>

      {b.kind === "vendor" && (children.length > 0 || canEdit) && (
        <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
          <div className="flex flex-wrap items-center gap-2 border-b border-dark-border px-4 py-2.5 text-[13px] font-bold text-dark-text">
            What's inside this charge
            {children.length > 0 && <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${Math.abs(gap) < 0.5 ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/10 text-amber-800 dark:text-amber-200"}`}>{Math.abs(gap) < 0.5 ? `All ${money(monthly)} explained` : `${money(inside)} explained · ${money(Math.abs(gap))} ${gap > 0 ? "not explained" : "over"}`}</span>}
          </div>
          {children.length > 0 && (
            <table className="w-full text-[15px]">
              <tbody>
                {children.map((c) => (
                  <tr key={c.id} className="border-t border-dark-border align-top first:border-0">
                    <td className="px-4 py-2"><div className="font-medium text-dark-text">{c.title}</div><div className={`text-[15px] ${c.fields.what ? "text-dark-text3" : "font-semibold text-red-600 dark:text-red-300"}`}>{String(c.fields.what || "Nobody knows what this is")}</div></td>
                    <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-dark-text">{money(Number(c.fields.monthly ?? 0))}<div className="text-[13px] text-dark-text3">{c.fields.last_used ? `used ${String(c.fields.last_used)}` : ""}</div></td>
                    <td className="px-4 py-2 text-right"><DecisionCell row={c} canEdit={canEdit} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {canEdit && (
            <form className="flex flex-wrap gap-2 border-t border-dark-border px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; void create({ page: PAGE, data: { parent: row.id, name, price: Number(price) || 0 } }).unwrap().then(() => { setName(""); setPrice(""); }); }}>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add what's inside (an app, a plan, an add-on)" className="input-field h-8 min-w-[180px] flex-1 text-[15px]" />
              <input value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="$ / month" inputMode="decimal" className="input-field h-8 w-24 text-[15px]" />
              <button type="submit" disabled={isLoading} className="btn-secondary inline-flex h-8 items-center gap-1"><Plus size={13} /> Add</button>
            </form>
          )}
        </div>
      )}

      {b.kind === "vendor" && charges.length > 0 && (
        <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
          <div className="mb-2 text-[13px] font-bold text-dark-text">Charges{b.usual ? ` · usually ${money(b.usual)}` : ""}{b.cycle === "yearly" ? " · billed yearly" : ""}</div>
          <div className="flex h-24 items-end gap-1.5">
            {[...charges].reverse().map((c, i) => (
              <div key={`${c.date}${i}`} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${c.date}: ${money(c.amount)}`}>
                <div className={`w-full rounded-t ${b.usual && c.amount > b.usual * 1.15 ? "bg-amber-500" : "bg-indigo-500"}`} style={{ height: `${Math.max(4, (c.amount / max) * 100)}%` }} />
                <span className="text-[13px] text-dark-text3">{c.date.slice(5, 7)}/{c.date.slice(2, 4)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Actions({ data, canEdit }: { data: PageData | undefined; canEdit: boolean }) {
  const [create, { isLoading }] = useCreateRowsMutation();
  const file = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ b64: string; card: string; preview: { vendors: number; monthly: number; names: string[] } } | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", price: "", cycle: "monthly", what: "" });
  const [error, setError] = useState("");
  if (!canEdit) return null;
  const pick = async (f: File) => {
    setError("");
    const b64 = await fileToBase64(f);
    const card = f.name.replace(/\.csv$/i, "").slice(0, 30);
    try {
      const r = await create({ page: PAGE, data: { csv_b64: b64, card } }).unwrap();
      setPending({ b64, card, preview: r.preview as { vendors: number; monthly: number; names: string[] } });
    } catch (e) {
      setError((e as { data?: { detail?: string } })?.data?.detail || "Couldn't read that file.");
    }
  };
  const isSample = Boolean((data?.meta as { is_sample?: boolean } | undefined)?.is_sample);
  return (
    <>
      <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }} />
      <button type="button" className="btn-secondary inline-flex h-9 items-center gap-1.5" onClick={() => setAdding(true)}><Plus size={14} /> Add a charge</button>
      <button type="button" className="btn-primary inline-flex h-9 items-center gap-1.5" disabled={isLoading} onClick={() => file.current?.click()} title="A CSV export from the card or bank, with Date, Description and Amount"><FileUp size={14} /> Import statement</button>
      {(pending || adding || error) && (
        <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/30 p-4" onMouseDown={() => { setPending(null); setAdding(false); setError(""); }}>
          <div className="w-[min(480px,96vw)] rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()} role="dialog">
            {error && <p className="text-[15px] text-red-600 dark:text-red-300">{error}</p>}
            {pending && (
              <>
                <h2 className="text-[17px] font-semibold text-dark-text">Import “{pending.card}”</h2>
                <p className="mt-1 text-[15px] text-dark-text2">Found <b>{pending.preview.vendors}</b> repeating or large charges, about <b>{money(pending.preview.monthly)}</b> a month. One-off small purchases are left out.</p>
                <p className="mt-2 text-[15px] text-dark-text3">{pending.preview.names.join(" · ")}{pending.preview.vendors > pending.preview.names.length ? " …" : ""}</p>
                {isSample && <p className="mt-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[15px] text-amber-800 dark:text-amber-200">This replaces the sample charges with your real ones.</p>}
                <div className="mt-4 flex justify-end gap-2">
                  <button type="button" className="btn-secondary h-9" onClick={() => setPending(null)}>Cancel</button>
                  <button type="button" className="btn-primary h-9" disabled={isLoading} onClick={() => void create({ page: PAGE, data: { csv_b64: pending.b64, card: pending.card, commit: true } }).unwrap().then(() => setPending(null))}>Import</button>
                </div>
              </>
            )}
            {adding && (
              <form onSubmit={(e) => { e.preventDefault(); if (!form.name.trim()) return; void create({ page: PAGE, data: { ...form, price: Number(form.price) || 0 } }).unwrap().then(() => { setAdding(false); setForm({ name: "", price: "", cycle: "monthly", what: "" }); }); }} className="space-y-2">
                <h2 className="text-[17px] font-semibold text-dark-text">Add a charge</h2>
                <input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Who is paid (e.g. Adobe)" className="input-field h-9 w-full" />
                <div className="flex gap-2">
                  <input value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="Amount" inputMode="decimal" className="input-field h-9 flex-1" />
                  <select value={form.cycle} onChange={(e) => setForm({ ...form, cycle: e.target.value })} className="input-field h-9"><option value="monthly">a month</option><option value="yearly">a year</option></select>
                </div>
                <input value={form.what} onChange={(e) => setForm({ ...form, what: e.target.value })} placeholder="What it is (optional)" className="input-field h-9 w-full" />
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" className="btn-secondary h-9" onClick={() => setAdding(false)}>Cancel</button>
                  <button type="submit" className="btn-primary h-9" disabled={isLoading}>Add</button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Where the money goes: one bar, a slice per category. */
function MoneyBar({ data }: { data: PageData | undefined }) {
  const cats = ((data?.meta as { by_category?: { category: string; monthly: number }[] } | undefined)?.by_category ?? []).filter((c) => c.monthly > 0).sort((a, b) => b.monthly - a.monthly);
  const total = cats.reduce((a, c) => a + c.monthly, 0);
  if (!total) return null;
  const COLORS = ["#4f46e5", "#0d9488", "#d97706", "#db2777", "#2563eb", "#65a30d", "#9333ea", "#ea580c", "#475569", "#dc2626"];
  return (
    <div className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
      <div className="mb-2 text-[13px] font-bold uppercase tracking-wide text-dark-text3">Where the money goes each month</div>
      <div className="flex h-3 overflow-hidden rounded-full">{cats.map((c, i) => <span key={c.category} style={{ width: `${(c.monthly / total) * 100}%`, background: COLORS[i % COLORS.length] }} title={`${c.category}: ${money(c.monthly)}`} />)}</div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[15px] text-dark-text2">
        {cats.map((c, i) => <span key={c.category} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />{c.category} <b className="tabular-nums text-dark-text">{money(c.monthly)}</b> <span className="text-dark-text3">{Math.round((c.monthly / total) * 100)}%</span></span>)}
      </div>
    </div>
  );
}

const configs = new Map<boolean, MasterConfig>();
export function bookkeepingConfig(canEdit: boolean): MasterConfig {
  if (!configs.has(canEdit)) configs.set(canEdit, build(canEdit));
  return configs.get(canEdit)!;
}

function build(canEdit: boolean): MasterConfig {
  return {
    key: PAGE,
    bot: "bookkeeping-bot",
    title: "Bookkeeping",
    description: "Everything the company pays for: what it is, who uses it, what it costs, and whether to keep it.",
    nameLabel: "Paid to",
    searchPlaceholder: "Search a vendor, an app, a person, a statement line…",
    noun: ["charge", "charges"],
    pageSize: 200,
    checks: [],
    isIdle: (r) => r.fields.decision === "Cancelled",
    idleLabel: "Cancelled",
    stats: [
      { label: "Paid each month", key: "monthly", type: "currency", hint: "Repeating charges; yearly plans divided by 12" },
      { label: "Paid each year", key: "yearly", type: "currency" },
      { label: "Could save / month", key: "saving", type: "currency", hint: "If every open finding is fixed" },
      { label: "Could save / year", key: "saving_year", type: "currency" },
      { label: "Nobody knows what it is", key: "unknown", type: "number" },
      { label: "Decided", key: "decided", type: "percent", hint: "Charges marked Keep, Downgrade or Cancel" },
    ],
    storeLabel: (s) => s,
    renderers: { decision: (r) => <DecisionCell row={r} canEdit={canEdit} /> },
    hiddenColumns: ["yearly", "last_charge", "renews", "card", "charges", "notes", "change", "seats", "last_used"],
    initialSort: { id: "monthly", desc: true },
    views: [
      { key: "decide", label: "Decide", columns: ["what", "monthly", "saving", "decision", "owner"] },
      { key: "use", label: "Who uses it", columns: ["owner", "last_used", "seats", "monthly", "decision"] },
      { key: "bills", label: "Billing", columns: ["monthly", "yearly", "change", "last_charge", "renews", "card", "charges"] },
    ],
    overviewTop: (row) => <BookPanel key={row.id} row={row} canEdit={canEdit} children={row.children ?? []} />,
    headerActions: ({ data, canEdit: can }) => <Actions data={data} canEdit={can} />,
    banner: ({ data }) => <MoneyBar data={data} />,
    popup: {
      kindOf: (r) => (bookOf(r)?.kind === "item" ? `Inside ${bookOf(r)?.vendor}` : String(r.fields.category ?? "Charge")),
      highlight: ["monthly", "yearly", "saving"],
      badgeFields: ["decision", "card"],
      tabs: [],
    },
  };
}
