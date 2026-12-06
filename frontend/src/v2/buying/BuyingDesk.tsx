/**
 * Buying — pick what to order from a vendor's available-stock sheet.
 * Big pictures instead of a grid of tiny ones; what's new on the sheet; how
 * the style (and the vendor) already sells for us; the open sizes; and an
 * order you build by clicking sizes, saved and copied as text instead of a
 * voice note. Data: backend/v2/sources/buying.py.
 */
import { Bot, Check, ClipboardCopy, ExternalLink, FileUp, Minus, Search, ShoppingCart, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { fileToBase64 } from "../../lib/pickDeskApi";
import { useCreateRowsMutation, useGetPageQuery } from "../api/v2Api";
import { pageBot, useCreateFixTask } from "../tasks/fixTask";
import { taskStyleFor, usePageTasks } from "../tasks/recordTasks";
import type { Row } from "../types";
import { PageHeader } from "../ui/PageHeader";

const PAGE = "buying";
type Order = Record<string, Record<string, number>>;
interface Line { sizes: Record<string, number>; images: string[]; label: string; first_seen: string }
interface Meta {
  sheet: string; sheet_name: string; vendor: string; sizes: string[]; imported_at: string; first_import: boolean; sample_note?: string;
  sheets: { key: string; name: string; lines: number; imported_at: string }[]; order: Order;
  ours_top: { style: string; image: string; sold_365: number; sold_30: number; stock: number; speed: string; on_sheet: boolean }[]; ours_count: number;
}
const lineOf = (r: Row) => (r.detail as { buying?: Line } | undefined)?.buying ?? { sizes: {}, images: [], label: "", first_seen: "" };
const img = (p: string) => (p.startsWith("/uploads") ? `/api${p}` : p);
const sum = (o: Record<string, number> | undefined) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

type Filter = "all" | "new" | "ours" | "not_ours" | "run" | "picked";

export function BuyingDesk({ canEdit }: { canEdit: boolean }) {
  const [sheet, setSheet] = useState("");
  const { data, isLoading } = useGetPageQuery({ page: PAGE, params: { store_key: sheet || undefined } });
  const [create, { isLoading: saving }] = useCreateRowsMutation();
  const meta = data?.meta as unknown as Meta | undefined;
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const [order, setOrder] = useState<Order>({});
  const [dirty, setDirty] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<"sheet" | "most" | "ours">("sheet");
  const [q, setQ] = useState("");
  const [zoom, setZoom] = useState<{ row: Row; i: number } | null>(null);
  const [notice, setNotice] = useState("");
  const tasks = usePageTasks(PAGE);
  const createTask = useCreateFixTask();

  // The saved order loads when the sheet does; local picks aren't overwritten by a background refresh.
  const loadedFor = useRef("");
  useEffect(() => {
    if (meta && loadedFor.current !== meta.sheet) {
      loadedFor.current = meta.sheet;
      setOrder(meta.order ?? {});
      setDirty(false);
    }
  }, [meta]);

  const bump = (key: string, size: string, by: number, max: number) => {
    if (!canEdit) return;
    setOrder((o) => {
      const cur = o[key]?.[size] ?? 0;
      const next = Math.max(0, Math.min(max, cur + by));
      const line = { ...(o[key] ?? {}), [size]: next };
      if (!next) delete line[size];
      const out = { ...o, [key]: line };
      if (!Object.keys(line).length) delete out[key];
      return out;
    });
    setDirty(true);
  };

  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (ql && !`${r.title} ${r.subtitle}`.toLowerCase().includes(ql)) return false;
      if (filter === "new") return Boolean(r.fields.is_new);
      if (filter === "ours") return Boolean(r.fields.we_sell);
      if (filter === "not_ours") return !r.fields.we_sell;
      if (filter === "run") return Number(r.fields.sizes_open ?? 0) >= 4;
      if (filter === "picked") return Boolean(order[r.id]);
      return true;
    });
    if (sort === "most") return [...list].sort((a, b) => Number(b.fields.total ?? 0) - Number(a.fields.total ?? 0));
    if (sort === "ours") return [...list].sort((a, b) => Number(b.fields.our_sold_365 ?? -1) - Number(a.fields.our_sold_365 ?? -1));
    return list;
  }, [rows, q, filter, sort, order]);

  const picked = rows.filter((r) => order[r.id]);
  const units = picked.reduce((a, r) => a + sum(order[r.id]), 0);
  const orderText = () =>
    [`Order · ${meta?.vendor ?? ""} · ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`,
      ...picked.map((r) => `${r.title}  ${r.subtitle}  —  ${(meta?.sizes ?? []).filter((s) => order[r.id][s]).map((s) => `${s}: ${order[r.id][s]}`).join(", ")}  (${sum(order[r.id])})`),
      `Total: ${picked.length} line${picked.length === 1 ? "" : "s"}, ${units} units`].join("\n");

  const saveOrder = async () => {
    if (!meta) return;
    await create({ page: PAGE, data: { save_order: order, sheet: meta.sheet } }).unwrap();
    setDirty(false);
    setNotice("Order saved.");
  };
  const copy = () => void navigator.clipboard.writeText(orderText()).then(() => setNotice("Order copied. Paste it to the vendor."), () => setNotice("Couldn't copy; select the text in the order box."));
  const bot = pageBot(tasks.board, "buying-bot");
  const research = async () => {
    if (!tasks.board || !meta) return;
    const list = (picked.length ? picked : shown.slice(0, 12)).map((r) => `${r.title} ${r.subtitle}`);
    await createTask({
      board: tasks.board, connectionKey: tasks.connectionKey, style: taskStyleFor(PAGE, meta.sheet), owner: bot ? `bot:${bot.id}` : "", approved: true,
      draft: { title: `Check ${list.length} ${meta.vendor} styles on other stores before ordering`, problem: list.join("\n"), priority: "Medium",
        steps: ["Search each style number and picture on Nordstrom, Macy's, Dillard's and Google", "Note the price, reviews, and best-seller or sale marks on each", "Write one line per style here: buy, skip, or small test, with the reason"],
        human: "You decide the final order." },
    });
    setNotice(`${bot ? bot.name : "A task"} will check ${list.length} styles on other stores. See Tasks.`);
  };

  if (isLoading || !meta) return <div className="p-6 text-[15px] text-dark-text3">Loading…</div>;
  const chips: [Filter, string, number][] = [
    ["all", "All", rows.length],
    ["new", "New on this sheet", rows.filter((r) => r.fields.is_new).length],
    ["not_ours", "Not in our store yet", rows.filter((r) => !r.fields.we_sell).length],
    ["ours", "We sell it", rows.filter((r) => r.fields.we_sell).length],
    ["run", "4+ sizes open", rows.filter((r) => Number(r.fields.sizes_open ?? 0) >= 4).length],
    ["picked", "In my order", picked.length],
  ];

  return (
    <div className="space-y-4 p-6 pb-0">
      <PageHeader
        title="Buying"
        description="Pick what to order from a vendor's open stock: big pictures, what's new, how it sells for us, and the order built by clicking sizes."
        actions={<ImportSheet canEdit={canEdit} current={meta.sheet_name} onDone={(sid, text) => { setSheet(sid); loadedFor.current = ""; setNotice(text); }} />}
      />
      {meta.sample_note && <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-[15px] text-amber-800 dark:text-amber-200">{meta.sample_note}</p>}
      {notice && <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-2 text-[15px] text-dark-text"><span>{notice}</span><button type="button" onClick={() => setNotice("")} aria-label="Dismiss">×</button></div>}

      <div className="flex flex-wrap items-center gap-2">
        {meta.sheets.map((s) => (
          <button key={s.key} type="button" onClick={() => setSheet(s.key)} className={`rounded-xl border px-3 py-1.5 text-left text-[15px] ${s.key === meta.sheet ? "border-dark-accent bg-dark-accent/10 font-semibold text-dark-text" : "border-dark-border text-dark-text2"}`}>
            {s.name}<span className="ml-2 text-[13px] font-normal text-dark-text3">{s.lines} lines · read {s.imported_at}</span>
          </button>
        ))}
      </div>

      {meta.ours_top.length > 0 && (
        <section className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
          <div className="mb-2 text-[13px] font-bold uppercase tracking-wide text-dark-text3">What already sells for us from {meta.vendor} · {meta.ours_count} styles in our store</div>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {meta.ours_top.map((o) => (
              <div key={o.style} className="w-28 shrink-0">
                {o.image ? <img src={o.image} alt="" className="h-36 w-28 rounded-lg object-cover" loading="lazy" /> : <div className="h-36 w-28 rounded-lg bg-dark-bg3" />}
                <div className="mt-1 text-[15px] font-semibold text-dark-text">{o.style}</div>
                <div className="text-[13px] text-dark-text3">{o.sold_365} sold in a year · {o.stock} left</div>
                {o.on_sheet && <div className="text-[13px] font-semibold text-emerald-600 dark:text-emerald-300">On this sheet</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Style or colour" className="input-field h-9 w-48 pl-8" />
        </label>
        {chips.map(([k, label, n]) => (
          <button key={k} type="button" onClick={() => setFilter(k)} className={`h-9 rounded-lg border px-3 text-[15px] ${filter === k ? "border-dark-accent bg-dark-accent text-white" : "border-dark-border text-dark-text2"}`}>
            {label} <span className={filter === k ? "opacity-80" : "text-dark-text3"}>{n}</span>
          </button>
        ))}
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="input-field ml-auto h-9" aria-label="Sort">
          <option value="sheet">Sheet order</option>
          <option value="most">Most available</option>
          <option value="ours">Our best sellers first</option>
        </select>
      </div>
      {meta.first_import && filter === "new" && <p className="text-[15px] text-dark-text3">"New" shows from the second import on: it's what wasn't on the sheet last time.</p>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {shown.map((r) => {
          const l = lineOf(r);
          const mine = order[r.id];
          return (
            <article key={r.id} className={`flex flex-col overflow-hidden rounded-2xl border bg-dark-bg2 shadow-sm ${mine ? "border-dark-accent" : "border-dark-border"}`}>
              <button type="button" onClick={() => l.images.length && setZoom({ row: r, i: 0 })} className="relative block bg-dark-bg3">
                {l.images[0] ? <img src={img(l.images[0])} alt={`${r.title} ${r.subtitle}`} className="aspect-[3/4] w-full object-cover" loading="lazy" /> : <div className="grid h-24 w-full place-items-center text-[15px] text-dark-text3">No picture yet</div>}
                <span className="absolute left-2 top-2 flex flex-col items-start gap-1">
                  {Boolean(r.fields.is_new) && <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[13px] font-bold text-white">NEW</span>}
                  {mine && <span className="rounded-full bg-dark-accent px-2 py-0.5 text-[13px] font-bold text-white">{sum(mine)} in order</span>}
                </span>
                {l.images.length > 1 && <span className="absolute bottom-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[13px] text-white">{l.images.length} photos</span>}
              </button>
              <div className="flex flex-1 flex-col gap-2 p-3">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[17px] font-semibold text-dark-text">{r.title}</span>
                  <span className="min-w-0 flex-1 truncate text-[15px] text-dark-text2">{r.subtitle}</span>
                  <span className="text-[15px] tabular-nums text-dark-text3">{String(r.fields.total)} open</span>
                </div>
                <div className="text-[15px]">
                  {r.fields.we_sell ? (
                    <span className="text-dark-text2">We sell it: <b className="text-dark-text">{String(r.fields.our_sold_365)}</b> in a year, {String(r.fields.our_sold_30)} in 30 days, {String(r.fields.our_stock)} left{r.fields.our_speed ? <b className="ml-1 text-emerald-600 dark:text-emerald-300">· {String(r.fields.our_speed)}</b> : null}</span>
                  ) : <span className="text-dark-text3">Not in our store yet</span>}
                </div>
                <div className="flex flex-wrap gap-1">
                  {meta.sizes.filter((s) => l.sizes[s]).map((s) => {
                    const n = mine?.[s] ?? 0;
                    return (
                      <span key={s} className={`inline-flex items-stretch overflow-hidden rounded-lg border text-[15px] ${n ? "border-dark-accent" : "border-dark-border"}`}>
                        {n > 0 && <button type="button" onClick={() => bump(r.id, s, -1, l.sizes[s])} className="px-1 text-dark-text3 hover:bg-dark-bg3" aria-label={`One less ${s}`}><Minus size={11} /></button>}
                        <button type="button" disabled={!canEdit} onClick={() => bump(r.id, s, 1, l.sizes[s])} title={`${l.sizes[s]} available. Click to add one.`} className={`px-2 py-1 tabular-nums ${n ? "bg-dark-accent font-semibold text-white" : "text-dark-text hover:bg-dark-bg3"}`}>
                          <b>{s}</b> <span className={n ? "opacity-90" : "text-dark-text3"}>{n ? `${n}/${l.sizes[s]}` : l.sizes[s]}</span>
                        </button>
                      </span>
                    );
                  })}
                  {Object.keys(l.sizes).length === 0 && <span className="text-[15px] text-dark-text3">No sizes open right now</span>}
                </div>
                <div className="mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[15px]">
                  <a className="inline-flex items-center gap-1 text-dark-accent" target="_blank" rel="noreferrer" href={`https://www.google.com/search?q=${encodeURIComponent(`${meta.vendor} ${r.title}`)}`}>Google <ExternalLink size={10} /></a>
                  <a className="inline-flex items-center gap-1 text-dark-accent" target="_blank" rel="noreferrer" href={`https://www.nordstrom.com/sr?keyword=${encodeURIComponent(`${meta.vendor} ${r.title}`)}`}>Nordstrom <ExternalLink size={10} /></a>
                  <a className="inline-flex items-center gap-1 text-dark-accent" target="_blank" rel="noreferrer" href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(`${meta.vendor} ${r.title} ${r.subtitle}`)}`}>Pictures <ExternalLink size={10} /></a>
                </div>
              </div>
            </article>
          );
        })}
      </div>
      {shown.length === 0 && <p className="rounded-xl bg-dark-bg2 px-4 py-10 text-center text-[15px] text-dark-text3">Nothing matches.</p>}

      {/* The order, always in reach */}
      <div className="sticky bottom-0 z-30 -mx-6 border-t border-dark-border bg-dark-bg2/95 px-6 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3">
          <ShoppingCart size={18} className="text-dark-text3" />
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-dark-text">{picked.length ? `${picked.length} line${picked.length === 1 ? "" : "s"} · ${units} units for ${meta.vendor}` : "Click a size on a card to start the order"}</div>
            {picked.length > 0 && <div className="truncate text-[15px] text-dark-text3">{picked.slice(0, 6).map((r) => `${r.title} ${r.subtitle} (${sum(order[r.id])})`).join(" · ")}{picked.length > 6 ? " …" : ""}</div>}
          </div>
          {tasks.board && <button type="button" onClick={() => void research()} className="btn-secondary inline-flex h-9 items-center gap-1.5" title="Looks each style up on Nordstrom, Macy's, Dillard's and Google"><Bot size={14} /> {picked.length ? "Check these elsewhere" : "Check the first 12 elsewhere"}</button>}
          <button type="button" disabled={!picked.length} onClick={copy} className="btn-secondary inline-flex h-9 items-center gap-1.5 disabled:opacity-40"><ClipboardCopy size={14} /> Copy order</button>
          <button type="button" disabled={!dirty || saving || !canEdit} onClick={() => void saveOrder()} className="btn-primary inline-flex h-9 items-center gap-1.5 disabled:opacity-40"><Check size={14} /> {dirty ? "Save order" : "Saved"}</button>
          {picked.length > 0 && canEdit && <button type="button" onClick={() => { setOrder({}); setDirty(true); }} className="text-[15px] text-dark-text3 underline">Clear</button>}
        </div>
      </div>

      {zoom && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/90 p-4" role="dialog" aria-label="Photo" onClick={() => setZoom(null)}>
          <div className="flex items-center gap-2 text-[15px] text-white">
            <span className="flex-1">{zoom.row.title} · {zoom.row.subtitle} · {zoom.i + 1} of {lineOf(zoom.row).images.length}</span>
            <button type="button" className="rounded-lg bg-white px-3 py-1.5 text-black" aria-label="Close"><X size={14} /></button>
          </div>
          <div className="mt-3 grid flex-1 place-items-center overflow-auto" onClick={(e) => { e.stopPropagation(); setZoom({ row: zoom.row, i: (zoom.i + 1) % lineOf(zoom.row).images.length }); }}>
            <img src={img(lineOf(zoom.row).images[zoom.i])} alt="" className="max-h-full max-w-full cursor-pointer object-contain" />
          </div>
        </div>
      )}
    </div>
  );
}

function ImportSheet({ canEdit, current, onDone }: { canEdit: boolean; current: string; onDone: (sheet: string, text: string) => void }) {
  const [create, { isLoading }] = useCreateRowsMutation();
  const file = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ b64: string; name: string; preview: { lines: number; units: number; sizes: string[]; pictures: number; new: number | null; gone: number | null } } | null>(null);
  const [error, setError] = useState("");
  if (!canEdit) return null;
  const pick = async (f: File) => {
    setError("");
    const b64 = await fileToBase64(f);
    const name = f.name.replace(/\.csv$/i, "").replace(/-?\s*Grid view$/i, "").trim() || current;
    try {
      const r = await create({ page: PAGE, data: { csv_b64: b64, name } }).unwrap();
      setPending({ b64, name, preview: r.preview as never });
    } catch (e) {
      setError((e as { data?: { detail?: string } })?.data?.detail || "Couldn't read that file.");
    }
  };
  const p = pending?.preview;
  return (
    <>
      <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }} />
      <button type="button" className="btn-primary inline-flex h-9 items-center gap-1.5" onClick={() => file.current?.click()} title="In the vendor's Airtable: ⋯ → Download CSV, then choose that file here"><FileUp size={14} /> Import a vendor sheet</button>
      {(pending || error) && (
        <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/30 p-4" onMouseDown={() => { setPending(null); setError(""); }}>
          <div className="w-[min(480px,96vw)] rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()} role="dialog">
            {error && <p className="text-[15px] text-red-600 dark:text-red-300">{error}</p>}
            {pending && p && (
              <>
                <h2 className="flex items-center gap-2 text-[17px] font-semibold text-dark-text"><Sparkles size={16} /> Import a vendor sheet</h2>
                <label className="mt-3 block text-[13px] font-bold uppercase tracking-wide text-dark-text3">Vendor / sheet name
                  <input value={pending.name} onChange={(e) => setPending({ ...pending, name: e.target.value })} className="input-field mt-1 block h-9 w-full text-[15px] normal-case" />
                </label>
                <p className="mt-3 text-[15px] text-dark-text2"><b>{p.lines}</b> lines, <b>{p.units.toLocaleString()}</b> units open, <b>{p.pictures}</b> with pictures. Sizes: {p.sizes.join(", ")}.</p>
                {p.new !== null && <p className="mt-1 text-[15px] text-dark-text2"><b>{p.new}</b> new since the last import, <b>{p.gone}</b> gone.</p>}
                <p className="mt-2 text-[15px] text-dark-text3">Pictures are copied in now, because Airtable's picture links stop working after a few hours. A big sheet takes a minute.</p>
                <div className="mt-4 flex justify-end gap-2">
                  <button type="button" className="btn-secondary h-9" onClick={() => setPending(null)}>Cancel</button>
                  <button type="button" className="btn-primary h-9" disabled={isLoading || !pending.name.trim()} onClick={() => void create({ page: PAGE, data: { csv_b64: pending.b64, name: pending.name.trim(), commit: true } }).unwrap().then((r) => { const x = r as { sheet?: string; added?: number; pictures?: number }; setPending(null); onDone(x.sheet ?? "", `Imported ${x.added} lines and ${x.pictures ?? 0} pictures.`); }, (e) => setError((e as { data?: { detail?: string } })?.data?.detail || "Import failed."))}>{isLoading ? "Importing…" : "Import"}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
