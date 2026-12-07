/**
 * Orders — the daily Orders sheet as one page: Pickups (order from vendors),
 * Pick list by station (Warehouse, Sale items, Wholesale) and RF holds.
 * Data: backend/v2/sources/orders_desk.py (the Dispatch Board tables).
 * Template: Master. From Frank's walkthrough of the Orders sheet.
 */
import { useRef, useState, type ReactNode } from "react";
import { FileUp, Plus, Printer, X } from "lucide-react";
import type { PopupTab } from "../popup/Popup";
import type { PageData, TreeRow } from "../types";
import { formatValue } from "../ui/format";
import { useCreateRowsMutation, useUpdateRowMutation } from "../api/v2Api";
import type { MasterConfig } from "../templates/master/MasterTemplate";

interface OrderLine {
  id: string;
  sku: string;
  station: string;
  step: string;
  vendor: string;
  qty: number | null;
  value: number | null;
}
interface OrderDetail {
  kind: "line" | "rf";
  station: string;
  steps: string[];
  step: string;
  style: string;
  colour: string;
  size: string;
  channel: string;
  item: string;
  reason: string;
  signs: string;
  review_action: string;
  call: string;
  follow_up: string;
  updated: string;
  lines: OrderLine[];
}
const orderOf = (r: TreeRow) => (r.detail as { order?: OrderDetail } | undefined)?.order;

const DONE = new Set(["Picked up", "Picked", "Cleared to ship", "Resolved"]);
const BAD = new Set(["Vendor OOS", "Out of stock", "Cancelled"]);
const START = new Set(["Call vendor", "To pick", "To check", "Pending review"]);

function stepTone(step: string) {
  if (DONE.has(step)) return "bg-emerald-500/12 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300";
  if (BAD.has(step)) return step === "Cancelled" ? "bg-slate-500/10 text-slate-600 ring-slate-400/30 dark:text-slate-300" : "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300";
  if (START.has(step)) return "bg-amber-500/12 text-amber-800 ring-amber-500/30 dark:text-amber-300";
  return "bg-sky-500/12 text-sky-700 ring-sky-500/30 dark:text-sky-300";
}

const STATION_TONE: Record<string, string> = {
  Pickups: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  Warehouse: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  "Sale items": "bg-pink-500/10 text-pink-700 dark:text-pink-300",
  Wholesale: "bg-teal-500/10 text-teal-700 dark:text-teal-300",
  "RF holds": "bg-orange-500/10 text-orange-700 dark:text-orange-300",
  "Needs a look": "bg-red-500/10 text-red-700 dark:text-red-300",
};

/** The step as a coloured pill you can change right in the table. */
function StepCell({ row, canEdit }: { row: TreeRow; canEdit: boolean }) {
  const [save, { isLoading }] = useUpdateRowMutation();
  const o = orderOf(row);
  const step = String(row.fields.step ?? "");
  const pill = `inline-flex h-7 items-center rounded-full px-2.5 text-[15px] font-semibold ring-1 ring-inset ${stepTone(step)}`;
  if (!o || !canEdit) return <span className={pill}>{step}</span>;
  return (
    <select
      value={step}
      disabled={isLoading}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => void save({ page: "orders", row: row.id, changes: { step: e.target.value } })}
      className={`${pill} cursor-pointer appearance-none border-0 pr-2.5 outline-none disabled:opacity-60`}
      title="Change the step"
    >
      {o.steps.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </select>
  );
}

function Station({ row }: { row: TreeRow }) {
  const s = String(row.fields.station ?? "");
  return <span className={`rounded-md px-2 py-0.5 text-[15px] font-semibold ${STATION_TONE[s] ?? "bg-dark-bg3 text-dark-text2"}`}>{s}</span>;
}

function Waiting({ row }: { row: TreeRow }) {
  const d = row.fields.age;
  const step = String(row.fields.step ?? "");
  if (typeof d !== "number") return <span className="text-dark-text3">–</span>;
  if (DONE.has(step) || step === "Cancelled") return <span className="text-dark-text3 tabular-nums">{d}d</span>;
  const tone = d >= 2 ? "bg-red-500/10 text-red-600 dark:text-red-300" : d >= 1 ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  return <span className={`rounded-md px-1.5 py-0.5 font-semibold tabular-nums ${tone}`}>{d === 0 ? "Today" : `${d}d`}</span>;
}

/** Top of the pop-up: where this line is, one click to move it on, conf # and notes. */
function WorkPanel({ row, canEdit }: { row: TreeRow; canEdit: boolean }) {
  const o = orderOf(row);
  const [save, { isLoading }] = useUpdateRowMutation();
  const [conf, setConf] = useState(String(row.fields.conf ?? ""));
  const [notes, setNotes] = useState(String(row.fields.notes ?? ""));
  const [saved, setSaved] = useState("");
  if (!o) return null;
  const step = String(row.fields.step ?? "");
  const go = async (changes: Record<string, unknown>, msg: string) => {
    await save({ page: "orders", row: row.id, changes }).unwrap();
    setSaved(msg);
    window.setTimeout(() => setSaved(""), 2500);
  };
  const facts: [string, ReactNode][] = o.kind === "rf"
    ? [["Customer", row.fields.customer], ["Order value", formatValue("currency", row.fields.value as number)], ["Risk", row.fields.risk], ["Call", o.call || "–"], ["Follow-up", o.follow_up || "–"]]
    : [["Style", o.style], ["Colour", o.colour || "–"], ["Size", o.size || "–"], ["Qty", row.fields.qty], ["Vendor", row.fields.vendor || "–"], ["Rack", row.fields.rack || "–"], ["Store", `${row.fields.store}${o.channel ? ` · ${o.channel}` : ""}`], ["Price", formatValue("currency", row.fields.value as number)]];
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[13px] font-bold uppercase tracking-wider text-dark-text3">Where it is</div>
          {saved && <span className="text-[15px] font-medium text-emerald-600 dark:text-emerald-300">{saved}</span>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {o.steps.map((s, i) => {
            const on = s === step;
            return (
              <button
                key={s}
                type="button"
                disabled={!canEdit || isLoading || on}
                onClick={() => void go({ step: s }, `Moved to ${s}`)}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[15px] font-semibold ring-1 ring-inset transition ${on ? stepTone(s) : "bg-dark-bg text-dark-text2 ring-dark-border hover:ring-dark-border2 hover:text-dark-text disabled:hover:ring-dark-border"}`}
              >
                <span className={`grid h-5 w-5 place-items-center rounded-full text-[13px] ${on ? "bg-white/60 dark:bg-black/20" : "bg-dark-bg3"}`}>{i + 1}</span>
                {s}
              </button>
            );
          })}
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-[15px] sm:grid-cols-4">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt className="text-[13px] text-dark-text3">{k}</dt>
              <dd className="font-medium text-dark-text">{v || "–"}</dd>
            </div>
          ))}
        </dl>
      </div>

      {o.kind === "rf" && (
        <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-4 text-[15px] text-dark-text">
          <div className="mb-1 text-[13px] font-bold uppercase tracking-wider text-orange-700 dark:text-orange-300">Why it was held</div>
          <p>{o.reason}</p>
          {o.signs && <p className="mt-1 text-dark-text2">{o.signs}</p>}
          {o.review_action && (
            <p className="mt-2">
              <b>Check:</b> {o.review_action}
            </p>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-[220px_1fr]">
        {o.kind === "line" && o.station === "pickup" ? (
          <label className="block">
            <span className="text-[13px] font-bold uppercase tracking-wider text-dark-text3">Vendor conf #</span>
            <div className="mt-1 flex gap-1.5">
              <input value={conf} disabled={!canEdit} onChange={(e) => setConf(e.target.value)} placeholder="e.g. 100455748" className="h-9 min-w-0 flex-1 rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60" />
              <button type="button" disabled={!canEdit || isLoading || conf === String(row.fields.conf ?? "")} onClick={() => void go({ conf }, conf ? "Confirmed" : "Saved")} className="btn-primary h-9 disabled:opacity-40">
                Save
              </button>
            </div>
          </label>
        ) : (
          <span className="hidden sm:block" />
        )}
        <label className="block">
          <span className="text-[13px] font-bold uppercase tracking-wider text-dark-text3">{o.kind === "rf" ? "Reviewer notes" : "Notes"}</span>
          <div className="mt-1 flex gap-1.5">
            <input value={notes} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} placeholder="What was done or agreed" className="h-9 min-w-0 flex-1 rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60" />
            <button type="button" disabled={!canEdit || isLoading || notes === String(row.fields.notes ?? "")} onClick={() => void go({ notes }, "Notes saved")} className="btn-secondary h-9 disabled:opacity-40">
              Save
            </button>
          </div>
        </label>
      </div>
    </div>
  );
}

const orderTab: PopupTab = {
  key: "order",
  label: "Whole order",
  badge: ({ row }) => orderOf(row)?.lines.length,
  render: ({ row }) => {
    const o = orderOf(row);
    if (!o) return null;
    return (
      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
        <div className="border-b border-dark-border px-4 py-2.5 text-[13px] font-bold text-dark-text">
          Order #{String(row.fields.order)} · {o.lines.length} line{o.lines.length === 1 ? "" : "s"}
        </div>
        <table className="w-full text-[15px]">
          <thead className="text-left text-[13px] uppercase tracking-wide text-dark-text3">
            <tr>
              <th className="px-4 py-2 font-semibold">Item</th>
              <th className="px-2 py-2 font-semibold">Station</th>
              <th className="px-2 py-2 font-semibold">Step</th>
              <th className="px-2 py-2 font-semibold">Vendor</th>
              <th className="px-4 py-2 text-right font-semibold">Value</th>
            </tr>
          </thead>
          <tbody>
            {o.lines.map((l) => (
              <tr key={l.id} className={`border-t border-dark-border ${l.id === row.id ? "bg-dark-accent/5" : ""}`}>
                <td className="px-4 py-2 font-medium text-dark-text">
                  {l.sku}
                  {l.qty && l.qty > 1 ? <span className="text-dark-text3"> × {l.qty}</span> : null}
                </td>
                <td className="px-2 py-2">
                  <span className={`rounded-md px-1.5 py-0.5 text-[13px] font-semibold ${STATION_TONE[l.station] ?? ""}`}>{l.station}</span>
                </td>
                <td className="px-2 py-2">
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-[13px] font-semibold ring-1 ring-inset ${stepTone(l.step)}`}>{l.step}</span>
                </td>
                <td className="px-2 py-2 text-dark-text2">{l.vendor || "–"}</td>
                <td className="px-4 py-2 text-right tabular-nums text-dark-text2">{formatValue("currency", l.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="border-t border-dark-border px-4 py-2 text-[15px] text-dark-text3">The order ships when every line is picked, picked up or cleared.</p>
      </div>
    );
  },
};

// ── Page buttons: Add line · Import CSV · Print pick list ──────────────

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-lg rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[17px] font-bold text-dark-text">{title}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const input = "h-9 w-full rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60";

function AddLine({ onClose }: { onClose: () => void }) {
  const [create, { isLoading }] = useCreateRowsMutation();
  const [f, setF] = useState({ order: "", sku: "", vendor: "", station: "pickup", store: "TDO", qty: "1", price: "", rack: "", customer: "", notes: "" });
  const [error, setError] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const field = (label: string, el: ReactNode) => (
    <label className="block text-[15px] font-medium text-dark-text2">
      {label}
      <div className="mt-1">{el}</div>
    </label>
  );
  return (
    <Modal title="Add a line" onClose={onClose}>
      <div className="grid grid-cols-2 gap-3">
        {field("Order #", <input className={input} value={f.order} onChange={set("order")} autoFocus />)}
        {field("SKU", <input className={input} value={f.sku} onChange={set("sku")} placeholder="STYLE-Colour-Size" />)}
        {field(
          "Station",
          <select className={input} value={f.station} onChange={set("station")}>
            <option value="pickup">Pickups (order from vendor)</option>
            <option value="warehouse">Warehouse</option>
            <option value="sale">Sale items</option>
            <option value="wholesale">Wholesale</option>
          </select>,
        )}
        {field("Vendor", <input className={input} value={f.vendor} onChange={set("vendor")} />)}
        {field(
          "Store",
          <select className={input} value={f.store} onChange={set("store")}>
            {["TDO", "WDO", "KOS", "IA"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>,
        )}
        {field("Qty", <input className={input} type="number" min={1} max={99} value={f.qty} onChange={set("qty")} />)}
        {field("Price", <input className={input} type="number" min={0} step="0.01" value={f.price} onChange={set("price")} />)}
        {field("Rack", <input className={input} value={f.rack} onChange={set("rack")} />)}
        <div className="col-span-2">{field("Customer", <input className={input} value={f.customer} onChange={set("customer")} />)}</div>
        <div className="col-span-2">{field("Notes", <input className={input} value={f.notes} onChange={set("notes")} />)}</div>
      </div>
      {error && <p className="mt-3 text-[15px] text-red-600 dark:text-red-300">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="btn-secondary h-9">
          Cancel
        </button>
        <button
          type="button"
          disabled={isLoading || !f.order.trim() || !f.sku.trim()}
          onClick={async () => {
            try {
              await create({ page: "orders", data: { ...f, qty: Number(f.qty) || 1, price: Number(f.price) || 0 } }).unwrap();
              onClose();
            } catch (e) {
              setError((e as { data?: { detail?: string } }).data?.detail ?? "Couldn't add the line.");
            }
          }}
          className="btn-primary h-9 disabled:opacity-40"
        >
          Add line
        </button>
      </div>
    </Modal>
  );
}

function ImportCsv({ onClose }: { onClose: () => void }) {
  const [create, { isLoading }] = useCreateRowsMutation();
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const read = (f: File) => {
    const r = new FileReader();
    r.onload = async () => {
      const b64 = String(r.result).split(",")[1] ?? "";
      setFile({ name: f.name, b64 });
      setError("");
      try {
        const res = await create({ page: "orders", data: { csv_b64: b64, filename: f.name } }).unwrap();
        setPreview(res.preview ?? null);
      } catch (e) {
        setError((e as { data?: { detail?: string } }).data?.detail ?? "Couldn't read that file.");
      }
    };
    r.readAsDataURL(f);
  };
  const p = (preview ?? {}) as { total?: number; pickup?: number; picklist?: number; review?: number; orders?: number };
  const queues: Record<string, number> = { pickup: p.pickup ?? 0, picklist: p.picklist ?? 0, review: p.review ?? 0 };
  return (
    <Modal title="Import yesterday's orders" onClose={onClose}>
      <p className="text-[15px] text-dark-text2">
        Drop the orders export from Shopify or ShipStation (CSV). Each line goes to Pickups or the Pick list by vendor, sale items (#) and wholesale stores, the same rules as the sheet. The same file twice is skipped.
      </p>
      <button
        type="button"
        onClick={() => ref.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files[0];
          if (f) read(f);
        }}
        className="mt-3 flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed border-dark-border px-4 py-8 text-[15px] text-dark-text2 hover:border-dark-accent/50"
      >
        <FileUp size={22} className="text-dark-text3" />
        {file ? file.name : "Choose or drop a CSV"}
      </button>
      <input ref={ref} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
      {preview && (
        <div className="mt-3 rounded-lg bg-dark-bg3 px-3 py-2 text-[15px] text-dark-text">
          <b>{(p.total ?? 0).toLocaleString()} lines</b>
          {p.orders ? <span className="text-dark-text2"> in {p.orders} orders</span> : null}
          {Object.entries(queues).map(([k, n]) => (
            <span key={k} className="ml-3 text-dark-text2">
              {k === "pickup" ? "Pickups" : k === "picklist" ? "Pick list" : "Needs a look"}: <b>{n}</b>
            </span>
          ))}
        </div>
      )}
      {done && <p className="mt-3 text-[15px] text-emerald-700 dark:text-emerald-300">{done}</p>}
      {error && <p className="mt-3 text-[15px] text-red-600 dark:text-red-300">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="btn-secondary h-9">
          {done ? "Close" : "Cancel"}
        </button>
        {!done && (
          <button
            type="button"
            disabled={!file || !preview || isLoading}
            onClick={async () => {
              try {
                const res = await create({ page: "orders", data: { csv_b64: file!.b64, filename: file!.name, commit: true } }).unwrap();
                setDone(res.duplicate ? "This file was already imported; nothing added." : `Added ${res.added ?? 0} lines${res.skipped ? `, skipped ${res.skipped} already on the page` : ""}.`);
              } catch (e) {
                setError((e as { data?: { detail?: string } }).data?.detail ?? "Import failed.");
              }
            }}
            className="btn-primary h-9 disabled:opacity-40"
          >
            Import
          </button>
        )}
      </div>
    </Modal>
  );
}

type SheetLine = { sku: string; rack: string; qty: number; order: string; store: string; notes: string };
type PickupLine = { vendor: string; sku: string; qty: number; order: string; step: string; conf: string };

function printSheets(data: PageData | undefined) {
  const pick = (data?.meta.pick_sheet ?? []) as { station: string; lines: SheetLine[] }[];
  const pickups = (data?.meta.pickup_sheet ?? []) as PickupLine[];
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const day = new Date().toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
  const table = (head: string[], rows: string[][]) =>
    `<table><thead><tr><th class="box"></th>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr><td class="box">☐</td>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Pick list ${esc(day)}</title><style>
    body{font:13px -apple-system,Segoe UI,sans-serif;color:#111;margin:24px}
    h1{font-size:20px;margin:0 0 4px} .sub{color:#666;margin-bottom:18px}
    h2{font-size:15px;margin:22px 0 6px;padding-bottom:4px;border-bottom:2px solid #111;page-break-after:avoid}
    table{width:100%;border-collapse:collapse} th{text-align:left;font-size:11px;text-transform:uppercase;color:#555;padding:4px 6px;border-bottom:1px solid #999}
    td{padding:6px;border-bottom:1px solid #ddd} td.box,th.box{width:22px;font-size:16px} .station{page-break-before:auto}
    @media print{h2{page-break-before:auto}}
  </style></head><body>
  <h1>Pick list</h1><div class="sub">${esc(day)} · ${pick.reduce((n, s) => n + s.lines.length, 0)} to pick · ${pickups.length} pickups</div>
  ${pick.map((s) => `<div class="station"><h2>${esc(s.station)} (${s.lines.length})</h2>${table(["Rack", "SKU", "Qty", "Order", "Store", "Notes"], s.lines.map((l) => [esc(l.rack || "–"), `<b>${esc(l.sku)}</b>`, esc(l.qty), esc(l.order), esc(l.store), esc(l.notes)]))}</div>`).join("")}
  ${pickups.length ? `<div class="station"><h2>Vendor pickups (${pickups.length})</h2>${table(["Vendor", "SKU", "Qty", "Order", "Step", "Conf #"], pickups.map((l) => [`<b>${esc(l.vendor)}</b>`, esc(l.sku), esc(l.qty), esc(l.order), esc(l.step), esc(l.conf)]))}</div>` : ""}
  <script>window.onload=()=>window.print()</script></body></html>`;
  const w = window.open("", "_blank");
  if (w) {
    w.document.write(html);
    w.document.close();
  }
}

function OrderActions({ data, canEdit }: { data: PageData | undefined; canEdit: boolean }) {
  const [open, setOpen] = useState<"" | "add" | "import">("");
  const btn = "inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2";
  return (
    <>
      <button type="button" onClick={() => printSheets(data)} className={btn} title="Today's pick list by station and rack, plus vendor pickups">
        <Printer size={15} className="text-dark-text3" />
        Print pick list
      </button>
      {canEdit && (
        <>
          <button type="button" onClick={() => setOpen("import")} className={btn}>
            <FileUp size={15} className="text-dark-text3" />
            Import CSV
          </button>
          <button type="button" onClick={() => setOpen("add")} className="btn-primary inline-flex h-9 items-center gap-2">
            <Plus size={15} />
            Add line
          </button>
        </>
      )}
      {open === "add" && <AddLine onClose={() => setOpen("")} />}
      {open === "import" && <ImportCsv onClose={() => setOpen("")} />}
    </>
  );
}

const configs = new Map<boolean, MasterConfig>();

/** One config per edit right, so the table isn't rebuilt on every render. */
export function ordersConfig(canEdit: boolean): MasterConfig {
  if (!configs.has(canEdit)) configs.set(canEdit, buildConfig(canEdit));
  return configs.get(canEdit)!;
}

function buildConfig(canEdit: boolean): MasterConfig {
  return {
    key: "orders",
    bot: "orders-bot",
    title: "Orders",
    description: "Yesterday's orders split into vendor pickups, today's pick list by station, and RF holds, worked to done in one place.",
    nameLabel: "Item",
    searchPlaceholder: "Search order, SKU, vendor, customer or conf #…",
    noun: ["line", "lines"],
    pageSize: 100,
    checks: [],
    isIdle: (r) => r.fields.step === "Cancelled",
    idleLabel: "Cancelled",
    stats: [
      { label: "Open lines", key: "open", type: "number", hint: "Not picked, picked up or cleared yet" },
      { label: "Orders waiting", key: "orders", type: "number" },
      { label: "Pickups open", key: "pickups", type: "number" },
      { label: "To pick", key: "to_pick", type: "number" },
      { label: "RF holds open", key: "rf", type: "number" },
      { label: "Value waiting", key: "value", type: "currency", hint: "Price of the open lines" },
    ],
    storeLabel: (s) => (s === "Other" ? "Other channels" : s),
    renderers: { step: (r) => <StepCell row={r} canEdit={canEdit} />, station: (r) => <Station row={r} />, age: (r) => <Waiting row={r} /> },
    hiddenColumns: ["customer", "risk", "notes", "ordered", "conf"],
    initialSort: { id: "age", desc: true },
    views: [
      { key: "pickups", label: "Pickups", columns: ["vendor", "order", "qty", "step", "conf", "value", "age", "notes"] },
      { key: "picking", label: "Pick list", columns: ["station", "rack", "order", "store", "qty", "step", "age", "notes"] },
      { key: "rf", label: "RF holds", columns: ["customer", "order", "risk", "value", "step", "notes", "age"] },
    ],
    overviewTop: (row) => <WorkPanel key={row.id} row={row} canEdit={canEdit} />,
    headerActions: ({ data, canEdit: can }) => <OrderActions data={data} canEdit={can} />,
    popup: {
      kindOf: (r) => (orderOf(r)?.kind === "rf" ? "RF hold" : `Order line · ${String(r.fields.station ?? "")}`),
      highlight: ["qty", "value", "age"],
      badgeFields: ["station", "store"],
      tabs: [orderTab],
    },
  };
}
