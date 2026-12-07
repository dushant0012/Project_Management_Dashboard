/**
 * Factory Orders · one style's whole life, the way it really runs:
 * 1 the agent sends a photo → 2 design talk, swatches, AI redesign →
 * 3 purchase order + deposit → 4 production (and wholesale pre-sell from
 * China photos) → 5 shipping China → US → 6 listing (can start during
 * production) → 7 selling, and reorder when it sells.
 * Levels 1–2 belong to the style; 3–7 repeat for every order and reorder.
 * Saved in the page workspace; bot proposals become real tasks on Approve.
 */
import { Bot, Check, ChevronLeft, ChevronRight, CircleDot, Factory, Image as ImageIcon, Lightbulb, MessageSquare, Package, PenLine, Plus, ShoppingBag, Ship, Sparkles, Store, Wallet, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useGetLookQuery, useGetPageQuery, useGetWorkspaceQuery, useSaveWorkspaceMutation } from "../api/v2Api";
import { workLogTab } from "../popup/sharedTabs";
import { PageTaskViews } from "../tasks/PageTaskViews";
import { canSeeTab, PeopleList, useAddedColumns } from "../ui/addedColumns";
import { PageCustomize } from "../ui/PageTools";
import { useV2Access } from "../access/useV2Access";
import { assigneeChoices } from "../../components/task_management/model";
import type { TreeRow, Workspace } from "../types";
import { PageHeader } from "../ui/PageHeader";
import { CreateTaskForm, type TaskDraft } from "../tasks/CreateTaskForm";
import { ProposalCard } from "../tasks/ProposalCard";
import { FIX_LABEL, taskStyleFor, usePageTasks, whoseTurn } from "../tasks/recordTasks";

const PAGE = "factory-orders";
const BOT = "factory-bot";
const pic = (p: string) => `/factory-ref/img/${p}`;

/* ── data shapes (the workspace JSON) ─────────────────────────────────── */
type Line = [string, number[]];
interface Order {
  id: string;
  label: string;
  kind: "first" | "reorder";
  po: string;
  date: string;
  sizes: string[];
  lines: Line[];
  deposit: { pct: number; paid: string };
  balance: { paid: string };
  production: { deadline: string; finished: string; china_photos: string };
  presell: { buyer: string; qty: number; status: string }[];
  shipping: { method: string; boxes: number; shipped: string; eta: string; arrived: string };
  listing: { presale: string; stores: [string, string][] };
  selling: { received: number; wholesale: number; sold: number; stock: number; days: number };
  hold?: string;
}
interface DevItem { id: string; kind: "swatch" | "change" | "sample" | "ai"; title: string; who: string; date: string; done: boolean; photo?: string }
interface Todo { id: string; text: string; who: string; level: string; done: boolean }
interface Note { who: string; date: string; text: string; zh?: string; level: string; photo?: string }
interface StyleRec {
  style: string;
  name: string;
  category: string;
  factory: string;
  agent: string;
  sister?: string;
  cost: string;
  wholesale: string;
  retail: string;
  lead_weeks: number;
  sea_weeks: number;
  offer: { date: string; photo: string; note: string; zh?: string; decision: "new" | "discuss" | "go" | "pass" };
  colors: { c: string; photo?: string; state: string; note?: string }[];
  photos: { p: string; c: string; kind: "factory" | "ai" | "store" }[];
  develop: DevItem[];
  orders: Order[];
  todos: Todo[];
  notes: Note[];
}
interface FactoryWs { sample_note?: string; styles?: Record<string, StyleRec> }

/* ── levels ───────────────────────────────────────────────────────────── */
type LevelKey = "offer" | "develop" | "order" | "production" | "shipping" | "listing" | "selling";
const LEVELS: { key: LevelKey; n: number; label: string; hint: string; icon: ReactNode }[] = [
  { key: "offer", n: 1, label: "Agent's offer", hint: "Agent sends a photo: the factory has this", icon: <ImageIcon size={15} /> },
  { key: "develop", n: 2, label: "Design & swatches", hint: "Changes, color swatches, samples, AI redesign", icon: <PenLine size={15} /> },
  { key: "order", n: 3, label: "PO & deposit", hint: "Purchase order in, deposit paid", icon: <Wallet size={15} /> },
  { key: "production", n: 4, label: "Production", hint: "Factory deadline, China photos, wholesale pre-sell", icon: <Factory size={15} /> },
  { key: "shipping", n: 5, label: "China → US", hint: "Shipped, on the way, arrived", icon: <Ship size={15} /> },
  { key: "listing", n: 6, label: "Listing", hint: "Can go up during production as a pre-sale", icon: <Store size={15} /> },
  { key: "selling", n: 7, label: "Selling & reorder", hint: "How fast it sells; reorder the good sellers", icon: <ShoppingBag size={15} /> },
];
type LevelState = "done" | "now" | "waiting" | "later";

const total = (o: Order) => o.lines.reduce((a, [, q]) => a + q.reduce((x, y) => x + y, 0), 0);
const presold = (o: Order) => o.presell.reduce((a, p) => a + p.qty, 0);
const live = (o: Order) => o.listing.stores.some(([, s]) => s === "Live");
const fmt = (d: string) => (d ? new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
const today = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000);

function levelStates(s: StyleRec, o: Order): Record<LevelKey, LevelState> {
  const devOpen = s.develop.some((d) => !d.done);
  const st: Record<LevelKey, LevelState> = {
    offer: s.offer.decision === "go" ? "done" : "now",
    develop: devOpen ? "now" : "done",
    order: o.deposit.paid ? "done" : o.po ? "now" : "later",
    production: o.production.finished ? "done" : o.deposit.paid ? "now" : "later",
    shipping: o.shipping.arrived ? "done" : o.shipping.shipped ? "now" : o.production.finished ? "now" : "later",
    listing: live(o) ? "done" : o.production.china_photos || o.shipping.arrived ? "now" : "later",
    selling: o.shipping.arrived ? "now" : "later",
  };
  // A level that can't move until someone else answers is "waiting".
  if (st.order === "now" && o.hold) st.order = "waiting";
  return st;
}

function currentLevel(st: Record<LevelKey, LevelState>): LevelKey {
  for (const k of ["order", "production", "shipping", "selling"] as LevelKey[]) if (st[k] === "now" || st[k] === "waiting") return k;
  return "selling";
}

/* ── small pieces ─────────────────────────────────────────────────────── */
const WHO_TONE: Record<string, string> = {
  You: "bg-teal-600",
  "China agent": "bg-rose-600",
  Factory: "bg-amber-600",
  AI: "bg-indigo-600",
  Wholesale: "bg-violet-600",
  Listing: "bg-sky-600",
};
const WHO = Object.keys(WHO_TONE);
const Who = ({ name }: { name: string }) => <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold text-white ${WHO_TONE[name] ?? "bg-slate-500"}`}>{name}</span>;

function Card({ title, icon, right, children, className = "" }: { title?: string; icon?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-dark-border bg-dark-bg2 p-4 ${className}`}>
      {title && (
        <div className="mb-3 flex items-center gap-2">
          {icon && <span className="text-dark-text3">{icon}</span>}
          <h3 className="text-[15px] font-bold uppercase tracking-wide text-dark-text3">{title}</h3>
          <div className="ml-auto flex items-center gap-2">{right}</div>
        </div>
      )}
      {children}
    </section>
  );
}

function Fact({ k, v, tone }: { k: string; v: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] uppercase tracking-wide text-dark-text3">{k}</div>
      <div className={`text-[17px] font-semibold tabular-nums ${tone ?? "text-dark-text"}`}>{v || <span className="text-dark-text3">–</span>}</div>
    </div>
  );
}

function DateSet({ label, value, onSet }: { label: string; value: string; onSet: (d: string) => void }) {
  return value ? (
    <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2.5 py-1 text-[15px] font-semibold text-emerald-700 dark:text-emerald-300">
      <Check size={12} /> {label} {fmt(value)}
    </span>
  ) : (
    <button type="button" onClick={() => onSet(today())} className="btn-secondary inline-flex h-8 items-center gap-1.5 text-[15px]">
      <CircleDot size={12} /> Mark {label.toLowerCase()} today
    </button>
  );
}

/* ── page ─────────────────────────────────────────────────────────────── */
export function FactoryOrders({ canEdit }: { canEdit: boolean }) {
  const { data: raw, isLoading } = useGetWorkspaceQuery(PAGE);
  const [save, { isLoading: saving }] = useSaveWorkspaceMutation();
  const tasks = usePageTasks(PAGE);
  // Shared v2 tools: the team's own fields, who sees which step, work log, tasks.
  const { data: look = {} } = useGetLookQuery(PAGE);
  const { data: pageData } = useGetPageQuery({ page: PAGE });
  const added = useAddedColumns(PAGE, look, canEdit);
  const [customizing, setCustomizing] = useState(false);
  const lockedLevels = useV2Access().hiddenTabs(PAGE);
  const shownLevels = LEVELS.filter((l) => canSeeTab(look, l.key, tasks.board?.me, lockedLevels));
  const ws = raw as unknown as FactoryWs | undefined;
  const styleIds = Object.keys(ws?.styles ?? {});
  const [styleId, setStyleId] = useState<string>("");
  const sid = styleId || styleIds[0] || "";
  const s = ws?.styles?.[sid];

  const [orderId, setOrderId] = useState<string>("");
  const order = s ? s.orders.find((o) => o.id === orderId) ?? s.orders[s.orders.length - 1] : undefined;
  const states = useMemo(() => (s && order ? levelStates(s, order) : null), [s, order]);
  const [levelPick, setLevelPick] = useState<LevelKey | null>(null);
  const wanted: LevelKey = levelPick ?? (states ? currentLevel(states) : "offer");
  const level: LevelKey = shownLevels.some((l) => l.key === wanted) ? wanted : shownLevels[0]?.key ?? wanted;
  const [photo, setPhoto] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);

  const update = (fn: (st: StyleRec) => void) => {
    if (!ws || !s || !canEdit) return;
    const next = structuredClone(ws) as FactoryWs;
    fn(next.styles![sid]);
    void save({ page: PAGE, data: next as unknown as Workspace });
  };
  const updateOrder = (fn: (o: Order) => void) => update((st) => fn(st.orders.find((o) => o.id === order!.id)!));

  if (isLoading) return <div className="p-6 text-[15px] text-dark-text3">Loading…</div>;
  if (!s || !order || !states) return <div className="p-6 text-[15px] text-dark-text3">No factory styles yet.</div>;

  const photos = s.photos;
  const styleRow = (pageData?.rows.find((r) => r.id === sid) ?? { id: sid, parent_id: null, group: null, title: sid, subtitle: "", fields: {} }) as TreeRow;
  const cur = photos.find((p) => p.p === photo) ?? photos[0];

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <PageHeader
        title="Factory Orders"
        description="One style from the agent's first photo to the reorder."
        actions={
          <div className="flex items-center gap-2">
            {saving && <span className="text-[15px] text-dark-text3">Saving…</span>}
            {canEdit && <button type="button" onClick={() => setCustomizing(true)} className="btn-secondary inline-flex h-9 items-center gap-1.5"><PenLine size={14} /> Customize</button>}
            {styleIds.length > 1 && (
              <select value={sid} onChange={(e) => { setStyleId(e.target.value); setOrderId(""); setLevelPick(null); }} className="input-field h-9">
                {styleIds.map((k) => <option key={k}>{k}</option>)}
              </select>
            )}
          </div>
        }
      />
      {customizing && <PageCustomize page={PAGE} title="Factory Orders" description="One style from the agent's first photo to the reorder." sections={LEVELS.map((l) => ({ key: l.key, label: `${l.n} · ${l.label}` }))} onClose={() => setCustomizing(false)} />}
      <PeopleList people={tasks.board ? assigneeChoices(tasks.board) : []} />
      {ws?.sample_note && <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-[15px] text-amber-800 dark:text-amber-200">{ws.sample_note}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* Photos */}
        <Card className="self-start lg:sticky lg:top-4">
          <button type="button" onClick={() => setZoom(photos.indexOf(cur))} className="relative block w-full overflow-hidden rounded-xl bg-dark-bg3">
            <img src={pic(cur.p)} alt={cur.c} className="aspect-[3/4] w-full object-contain" />
            <span className="absolute left-2 top-2 rounded-full bg-dark-bg2 px-2 py-0.5 text-[13px] font-semibold text-dark-text">{cur.kind === "factory" ? "Factory photo" : cur.kind === "ai" ? "AI redesign" : "Store photo"}</span>
            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-3 pb-2 pt-6 text-left text-[15px] text-white">{cur.c}</span>
          </button>
          {(["factory", "ai", "store"] as const).map((kind) => {
            const list = photos.filter((p) => p.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind} className="mt-3">
                <div className="mb-1 text-[13px] font-bold uppercase tracking-wide text-dark-text3">{kind === "factory" ? "From China" : kind === "ai" ? "AI redesign" : "Store (AI photos)"}</div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {list.map((p) => (
                    <button key={p.p} type="button" onClick={() => setPhoto(p.p)} className={`shrink-0 overflow-hidden rounded-lg border-2 ${p.p === cur.p ? "border-dark-accent" : "border-transparent"}`}>
                      <img src={pic(p.p)} alt="" className="h-20 w-[60px] object-cover" loading="lazy" />
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </Card>

        <div className="min-w-0 space-y-4">
          {/* Style facts */}
          <Card>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <div>
                <div className="font-mono text-4xl font-semibold leading-none text-dark-text">{s.style}</div>
                <div className="mt-1 text-[15px] text-dark-text2">{s.name}</div>
              </div>
              <Fact k="Factory" v={s.factory} />
              <Fact k="Agent" v={s.agent} />
              <Fact k="Cost" v={s.cost} />
              <Fact k="Wholesale" v={s.wholesale} />
              <Fact k="Retail" v={s.retail} />
              {s.sister && <Fact k="Sister style" v={s.sister} />}
              {added.map((c) => <Fact key={c.id} k={c.header} v={c.render(styleRow)} />)}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {s.colors.map((c) => (
                <button key={c.c} type="button" onClick={() => c.photo && setPhoto(c.photo)} className="flex items-center gap-2 rounded-xl border border-dark-border bg-dark-bg px-1.5 py-1 pr-3 text-left">
                  {c.photo ? <img src={pic(c.photo)} alt="" className="h-10 w-8 rounded-md object-cover" /> : <span className="h-10 w-8 rounded-md bg-dark-bg3" />}
                  <span className="text-[15px] leading-tight">
                    <b className="text-dark-text">{c.c}</b>
                    <br />
                    <span className={c.state === "selling" ? "text-emerald-600 dark:text-emerald-300" : c.state === "idea" ? "text-dark-text3" : "text-sky-600 dark:text-sky-300"}>
                      {c.state === "selling" ? "Selling" : c.state === "idea" ? "Idea / sample" : "On reorder"}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </Card>

          {/* Journey */}
          <Card title="Journey" icon={<Package size={14} />}
            right={
              <div className="flex flex-wrap gap-1">
                {s.orders.map((o) => (
                  <button key={o.id} type="button" onClick={() => { setOrderId(o.id); setLevelPick(null); }}
                    className={`rounded-lg px-2.5 py-1 text-[15px] font-semibold ${o.id === order.id ? "bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text2"}`}>
                    {o.label} · {total(o)} pcs
                  </button>
                ))}
              </div>
            }>
            <NextUp s={s} order={order} states={states} />
            <ol className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
              {shownLevels.map((l) => {
                const st = states[l.key];
                const shared = l.n <= 2;
                return (
                  <li key={l.key}>
                    <button type="button" onClick={() => setLevelPick(l.key)}
                      className={`flex h-full w-full flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition ${level === l.key ? "border-dark-accent bg-dark-accent/10" : "border-dark-border bg-dark-bg hover:border-dark-border2"}`}>
                      <span className="flex w-full items-center gap-1.5">
                        <span className={`grid h-5 w-5 place-items-center rounded-full text-[13px] font-bold ${st === "done" ? "bg-emerald-500 text-white" : st === "now" ? "bg-dark-accent text-white" : st === "waiting" ? "bg-amber-500 text-white" : "bg-dark-bg3 text-dark-text3"}`}>
                          {st === "done" ? <Check size={11} /> : l.n}
                        </span>
                        <span className="text-dark-text3">{l.icon}</span>
                      </span>
                      <span className="text-[15px] font-semibold leading-tight text-dark-text">{l.label}</span>
                      <span className="text-[13px] text-dark-text3">{st === "done" ? "Done" : st === "now" ? "Now" : st === "waiting" ? "Waiting" : "Later"}{shared ? " · style" : ""}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </Card>

          {/* The chosen level */}
          <LevelPanel s={s} order={order} level={level} canEdit={canEdit} update={update} updateOrder={updateOrder} tasks={tasks} onPhoto={setPhoto} />

          <OrderGrid s={s} order={order} onPhoto={setPhoto} />

          <Notes s={s} level={level} canEdit={canEdit} update={update} />

          {/* Work log: who did what on this style, when, how, how many. Feeds Work done. */}
          <Card title="Work log" icon={<PenLine size={14} />}>
            {workLogTab.render({ page: PAGE, row: styleRow, fields: [], range: { start: "", end: "" }, openRow: () => undefined, openTab: () => undefined, extras: {} })}
          </Card>

          {tasks.board && (
            <Card title="Tasks" icon={<Package size={14} />}>
              <PageTaskViews board={tasks.board} connectionKey={tasks.connectionKey} tasks={tasks.tasks} newTaskStyle={taskStyleFor(PAGE, `${sid}:general`)} storageKey={`v2:${PAGE}:tasks`} page={PAGE} emptyText="No tasks yet. Approve a Factory bot proposal above, or add one." />
            </Card>
          )}
        </div>
      </div>

      {zoom !== null && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/90 p-4" role="dialog" aria-label="Photo">
          <div className="flex items-center gap-2 text-[15px] text-white">
            <span className="flex-1">{photos[zoom].c} · {zoom + 1} of {photos.length}</span>
            <button type="button" className="rounded-lg bg-white px-3 py-1.5 font-semibold text-black" onClick={() => setZoom(null)}><X size={14} /></button>
          </div>
          <div className="mt-3 grid flex-1 place-items-center overflow-auto">
            <img src={pic(photos[zoom].p)} alt={photos[zoom].c} className="max-h-full max-w-full object-contain" />
          </div>
          <div className="mt-3 flex justify-center gap-2">
            <button type="button" className="rounded-lg bg-white px-3 py-1.5 font-semibold text-black" onClick={() => setZoom((zoom - 1 + photos.length) % photos.length)}><ChevronLeft size={14} /></button>
            <button type="button" className="rounded-lg bg-white px-3 py-1.5 font-semibold text-black" onClick={() => setZoom((zoom + 1) % photos.length)}><ChevronRight size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── what's next, in one line ─────────────────────────────────────────── */
function NextUp({ s, order, states }: { s: StyleRec; order: Order; states: Record<LevelKey, LevelState> }) {
  const lvl = currentLevel(states);
  let who = "You";
  let text = "";
  if (lvl === "order") {
    if (order.hold) {
      const open = s.develop.find((d) => !d.done && d.kind === "swatch");
      who = open?.who ?? "Factory";
      text = `${open ? open.title : order.hold} Then you pay the ${order.deposit.pct}% deposit and production starts.`;
    } else text = `Pay the ${order.deposit.pct}% deposit on ${order.po} so the factory can start.`;
  } else if (lvl === "production") {
    who = "Factory";
    text = order.production.deadline ? `Factory deadline ${fmt(order.production.deadline)}. Meanwhile: China photos, pre-sell to wholesale, pre-sale listing.` : "Ask the factory for a ready date.";
  } else if (lvl === "shipping") {
    who = "Factory";
    text = order.shipping.shipped ? `On the way by ${order.shipping.method.toLowerCase()}, due ${fmt(order.shipping.eta)}.` : "Finished: book the shipment to the US.";
  } else {
    const sl = order.selling;
    const perDay = sl.days ? (sl.sold + sl.wholesale) / sl.days : 0;
    const left = perDay ? Math.round(sl.stock / perDay) : 0;
    who = "AI";
    text = `${sl.sold + sl.wholesale} of ${sl.received} sold in ${sl.days} days. ${sl.stock} left ≈ ${left} days. A reorder takes ~${s.lead_weeks + s.sea_weeks} weeks.`;
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-dark-bg px-3 py-2 text-[15px]">
      <span className="font-semibold text-dark-text">Next:</span>
      <Who name={who} />
      <span className="text-dark-text2">{text}</span>
    </div>
  );
}

/* ── one level's workspace ────────────────────────────────────────────── */
type Tasks = ReturnType<typeof usePageTasks>;

function LevelPanel({ s, order, level, canEdit, update, updateOrder, tasks, onPhoto }: {
  s: StyleRec; order: Order; level: LevelKey; canEdit: boolean;
  update: (fn: (st: StyleRec) => void) => void; updateOrder: (fn: (o: Order) => void) => void;
  tasks: Tasks; onPhoto: (p: string) => void;
}) {
  const meta = LEVELS.find((l) => l.key === level)!;
  const todos = s.todos.filter((t) => t.level === level);
  const proposal = proposalFor(s, order, level);
  const [newTodo, setNewTodo] = useState("");
  const [todoWho, setTodoWho] = useState("You");

  return (
    <Card title={`${meta.n} · ${meta.label}${meta.n > 2 ? ` · ${order.label}` : ""}`} icon={meta.icon}>
      <p className="-mt-1 mb-3 text-[15px] text-dark-text3">{meta.hint}</p>

      {level === "offer" && (
        <div className="grid gap-3 sm:grid-cols-[120px_minmax(0,1fr)]">
          <button type="button" onClick={() => onPhoto(s.offer.photo)}><img src={pic(s.offer.photo)} alt="" className="h-40 w-full rounded-lg object-cover" /></button>
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-[15px] text-dark-text3"><Who name="China agent" /> {fmt(s.offer.date)}</div>
            <p className="text-[15px] text-dark-text">{s.offer.note}</p>
            {s.offer.zh && <p className="text-[15px] text-dark-text3">{s.offer.zh}</p>}
            <div className="flex flex-wrap gap-2 pt-1">
              {(["pass", "discuss", "go"] as const).map((d) => (
                <button key={d} type="button" disabled={!canEdit} onClick={() => update((st) => { st.offer.decision = d; })}
                  className={`h-8 rounded-lg px-3 text-[15px] font-semibold ${s.offer.decision === d ? "bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text2"}`}>
                  {d === "pass" ? "Pass" : d === "discuss" ? "Talk about it" : "Yes, develop it"}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {level === "develop" && (
        <ul className="divide-y divide-dark-border">
          {s.develop.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-2">
              <input type="checkbox" checked={d.done} disabled={!canEdit} onChange={(e) => update((st) => { st.develop.find((x) => x.id === d.id)!.done = e.target.checked; })} className="h-4 w-4 accent-teal-600" />
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-dark-bg3 text-dark-text3">
                {d.kind === "ai" ? <Sparkles size={14} /> : d.kind === "swatch" ? <CircleDot size={14} /> : d.kind === "sample" ? <Package size={14} /> : <PenLine size={14} />}
              </span>
              <span className={`min-w-0 flex-1 text-[15px] ${d.done ? "text-dark-text3 line-through" : "text-dark-text"}`}>{d.title}<span className="block text-[13px] text-dark-text3 no-underline">{fmt(d.date)}</span></span>
              {d.photo && <button type="button" onClick={() => onPhoto(d.photo!)}><img src={pic(d.photo)} alt="" className="h-10 w-8 rounded object-cover" /></button>}
              <Who name={d.who} />
            </li>
          ))}
        </ul>
      )}

      {level === "order" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact k="PO" v={order.po} />
            <Fact k="PO date" v={fmt(order.date)} />
            <Fact k="Pieces" v={total(order)} />
            <Fact k="Deposit" v={`${order.deposit.pct}%`} />
          </div>
          {order.hold && !order.deposit.paid && <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[15px] text-amber-800 dark:text-amber-200">On hold: {order.hold}</p>}
          <div className="flex flex-wrap gap-2">
            <DateSet label="Deposit paid" value={order.deposit.paid} onSet={(d) => updateOrder((o) => { o.deposit.paid = d; })} />
            <DateSet label="Balance paid" value={order.balance.paid} onSet={(d) => updateOrder((o) => { o.balance.paid = d; })} />
          </div>
        </div>
      )}

      {level === "production" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-4">
            <label className="text-[13px] uppercase tracking-wide text-dark-text3">Factory deadline
              <input type="date" value={order.production.deadline} disabled={!canEdit} onChange={(e) => updateOrder((o) => { o.production.deadline = e.target.value; })} className="input-field mt-1 block h-9" />
            </label>
            <DateSet label="China photos" value={order.production.china_photos} onSet={(d) => updateOrder((o) => { o.production.china_photos = d; })} />
            <DateSet label="Finished" value={order.production.finished} onSet={(d) => updateOrder((o) => { o.production.finished = d; })} />
          </div>
          <div>
            <div className="mb-1 flex items-center gap-2 text-[15px] font-bold uppercase tracking-wide text-dark-text3">
              Wholesale pre-sell <span className="rounded-full bg-dark-bg3 px-2 font-mono text-[13px] text-dark-text">{presold(order)} of {total(order)} pcs</span>
            </div>
            {order.presell.length ? (
              <ul className="divide-y divide-dark-border text-[15px]">
                {order.presell.map((p) => (
                  <li key={p.buyer} className="flex items-center gap-2 py-1.5"><span className="flex-1 text-dark-text">{p.buyer}</span><span className="tabular-nums text-dark-text2">{p.qty} pcs</span><span className="rounded-full bg-dark-bg3 px-2 text-[13px] text-dark-text2">{p.status}</span></li>
                ))}
              </ul>
            ) : <p className="text-[15px] text-dark-text3">No wholesale pre-orders yet. Pre-sell starts once the China photos are in.</p>}
          </div>
        </div>
      )}

      {level === "shipping" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact k="How" v={order.shipping.method} />
            <Fact k="Boxes" v={order.shipping.boxes || ""} />
            <Fact k="ETA" v={fmt(order.shipping.eta)} />
            <Fact k="Days on the way" v={order.shipping.shipped && order.shipping.arrived ? daysBetween(order.shipping.shipped, order.shipping.arrived) : ""} />
          </div>
          <div className="flex flex-wrap gap-2">
            <DateSet label="Shipped" value={order.shipping.shipped} onSet={(d) => updateOrder((o) => { o.shipping.shipped = d; })} />
            <DateSet label="Arrived" value={order.shipping.arrived} onSet={(d) => updateOrder((o) => { o.shipping.arrived = d; })} />
          </div>
        </div>
      )}

      {level === "listing" && (
        <div className="space-y-3">
          <p className="text-[15px] text-dark-text2">{order.listing.presale ? `Pre-sale listing went up ${fmt(order.listing.presale)}, before the dresses arrived.` : "No pre-sale listing yet. It can go up as soon as the China photos are in."}</p>
          <div className="flex flex-wrap gap-2">
            {order.listing.stores.map(([store, st], i) => (
              <button key={store} type="button" disabled={!canEdit}
                onClick={() => updateOrder((o) => { o.listing.stores[i][1] = st === "Live" ? "Not listed" : st === "Pre-sale" ? "Live" : "Pre-sale"; if (!o.listing.presale && st !== "Live") o.listing.presale = today(); })}
                className={`rounded-xl border px-3 py-1.5 text-left text-[15px] ${st === "Live" ? "border-emerald-500/40 bg-emerald-500/10" : st === "Pre-sale" ? "border-sky-500/40 bg-sky-500/10" : "border-dark-border bg-dark-bg"}`}>
                <b className="text-dark-text">{store}</b><br /><span className="text-dark-text3">{st}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {level === "selling" && <Selling s={s} order={order} />}

      {/* To-dos for this level */}
      <div className="mt-4">
        <div className="mb-1 text-[15px] font-bold uppercase tracking-wide text-dark-text3">To-do</div>
        {todos.length ? (
          <ul className="divide-y divide-dark-border">
            {todos.map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-1.5">
                <input type="checkbox" checked={t.done} disabled={!canEdit} onChange={(e) => update((st) => { st.todos.find((x) => x.id === t.id)!.done = e.target.checked; })} className="h-4 w-4 accent-teal-600" />
                <span className={`flex-1 text-[15px] ${t.done ? "text-dark-text3 line-through" : "text-dark-text"}`}>{t.text}</span>
                <Who name={t.who} />
              </li>
            ))}
          </ul>
        ) : <p className="text-[15px] text-dark-text3">Nothing open here.</p>}
        {canEdit && (
          <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); const text = newTodo.trim(); if (!text) return; update((st) => { st.todos.unshift({ id: `t${Date.now()}`, text, who: todoWho, level, done: false }); }); setNewTodo(""); }}>
            <input value={newTodo} onChange={(e) => setNewTodo(e.target.value)} placeholder="Add a to-do…" className="input-field h-8 min-w-[160px] flex-1" />
            <select value={todoWho} onChange={(e) => setTodoWho(e.target.value)} className="input-field h-8">{WHO.map((w) => <option key={w}>{w}</option>)}</select>
            <button type="submit" className="btn-secondary inline-flex h-8 items-center gap-1"><Plus size={13} /> Add</button>
          </form>
        )}
      </div>

      {proposal && <Proposal tasks={tasks} rowId={`${s.style}:${proposal.id}`} draft={proposal.draft} why={proposal.why} />}
    </Card>
  );
}

/* ── selling + reorder numbers ────────────────────────────────────────── */
function Selling({ s, order }: { s: StyleRec; order: Order }) {
  const sl = order.selling;
  if (!sl.received) return <p className="text-[15px] text-dark-text3">Not in yet. Selling starts when it arrives.</p>;
  const out = sl.sold + sl.wholesale;
  const through = Math.round((out / sl.received) * 100);
  const perWeek = sl.days ? (sl.sold / sl.days) * 7 : 0;
  const left = perWeek ? Math.round((sl.stock / perWeek) * 7) : 0;
  const lead = (s.lead_weeks + s.sea_weeks) * 7;
  const good = through >= 60;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Fact k="Received" v={sl.received} />
        <Fact k="Wholesale" v={sl.wholesale} />
        <Fact k="Sold retail" v={sl.sold} />
        <Fact k="In stock" v={sl.stock} />
        <Fact k="Sold through" v={`${through}%`} tone={good ? "text-emerald-600 dark:text-emerald-300" : undefined} />
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-dark-bg3"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${through}%` }} /></div>
      <p className="text-[15px] text-dark-text2">
        {good ? "Good seller. " : ""}About {perWeek.toFixed(1)} a week at retail, so {sl.stock} left lasts ~{left} days. A factory reorder takes ~{lead} days (production {s.lead_weeks} wk + sea {s.sea_weeks} wk)
        {left < lead ? <b className="text-dark-text">, so it will sell out before a reorder lands.</b> : "."}
      </p>
    </div>
  );
}

/* ── what the bot proposes at each level ──────────────────────────────── */
function proposalFor(s: StyleRec, order: Order, level: LevelKey): { id: string; why: string; draft: TaskDraft } | null {
  const reorder = s.orders.find((o) => o.kind === "reorder" && !o.deposit.paid);
  if (level === "develop" && s.develop.some((d) => !d.done && d.photo === "factory-burgundy.jpg")) {
    return {
      id: "redesign-burgundy",
      why: "The burgundy redesign sample is made and waiting on a yes or no. AI can test it before you spend on a PO.",
      draft: {
        title: `${s.style}: test the burgundy redesign with buyers before ordering`,
        problem: "Burgundy redesign sample (this top + draped tea-length skirt) is done at the same price. No decision yet.",
        steps: [
          "Make 3 AI model photos of the burgundy redesign from the sample photos",
          "Send them to the wholesale buyers who bought 1396 or 1397 and ask for pre-orders",
          "If 15+ pieces are pre-ordered, draft a 30-piece PO and the message to the agent in English and Chinese",
          "Post the result here and wait for your OK before anything goes to the agent",
        ],
        priority: "Medium",
        human: "You say yes or no to the PO. The agent confirms the price with the factory.",
      },
    };
  }
  if (level === "order" && order.hold && !order.deposit.paid) {
    return {
      id: `${order.id}-swatches`,
      why: "The reorder is stuck until the beading swatches come back.",
      draft: {
        title: `${s.style}: get the beading swatches so the reorder can start`,
        problem: `${order.po} is waiting: ${order.hold}`,
        steps: [
          "Message the agent in English and Chinese asking for the 3 beading swatch photos by Friday",
          "When the photos come in, put them next to the store colors here so you can compare",
          "Remind you to approve them and pay the deposit",
        ],
        priority: "High",
        human: "You approve the swatches and pay the deposit.",
      },
    };
  }
  if (level === "production" && !order.production.finished && order.presell.length === 0) {
    return {
      id: `${order.id}-presell`,
      why: "Pre-selling from China photos pays for part of the order before it lands.",
      draft: {
        title: `${s.style}: pre-sell ${order.label.toLowerCase()} to wholesale from China photos`,
        problem: `${total(order)} pieces in production and none pre-sold yet.`,
        steps: [
          "Ask the agent for clean photos of each color in production",
          "Build a one-page line sheet with colors, sizes, wholesale price and ship date",
          "Send it to the wholesale buyers who bought this style or its sister style",
          "Add every pre-order to this page so you see what's left for retail",
        ],
        priority: "Medium",
        human: "You approve the wholesale price and the ship date we promise.",
      },
    };
  }
  if (level === "listing" && !live(order) && !order.listing.presale) {
    return {
      id: `${order.id}-presale-listing`,
      why: "A pre-sale listing can start selling while the dresses are still in production.",
      draft: {
        title: `${s.style}: pre-sale listing for ${order.lines.map(([c]) => c).join(", ")}`,
        problem: "These colors are ordered but not listed anywhere yet.",
        steps: [
          "Make store photos of the new colors with AI from the China photos",
          "Add the colors to the 1397 listing on TDO and WDO as pre-order with the ship date",
          "Add them to Faire with the wholesale price",
          "Switch them to in stock when the shipment arrives",
        ],
        priority: "Medium",
        human: "You check the AI photos before they go live.",
      },
    };
  }
  if (level === "selling" && order.selling.received && order.selling.sold + order.selling.wholesale >= order.selling.received * 0.6) {
    const top = order.lines[0]?.[0] ?? "this color";
    const add = Math.round(order.selling.received * 0.7);
    return {
      id: `${order.id}-reorder`,
      why: reorder ? `${top} is a good seller and ${reorder.po} isn't paid yet, so it can ride on that order with no extra shipping.` : `${top} is a good seller and will sell out before a new order could land.`,
      draft: {
        title: reorder ? `${s.style}: add ${add} ${top} to ${reorder.po} before the deposit` : `${s.style}: reorder ${add} ${top}`,
        problem: `${top}: ${order.selling.sold + order.selling.wholesale} of ${order.selling.received} sold in ${order.selling.days} days, ${order.selling.stock} left.`,
        steps: [
          `Split ${add} pieces by size from what sold (most in 10–12)`,
          reorder ? `Add the ${top} line to ${reorder.po} and update the deposit amount` : "Write the PO with the same factory and price",
          "Write the message to the agent in English and Chinese",
          "Wait for your OK, then send it",
        ],
        priority: "High",
        human: "You approve the quantity and pay the deposit.",
      },
    };
  }
  return null;
}

function Proposal({ tasks, rowId, draft, why }: { tasks: Tasks; rowId: string; draft: TaskDraft; why: string }) {
  const [editing, setEditing] = useState(false);
  const [made, setMade] = useState<number | null>(null);
  const style = taskStyleFor(PAGE, rowId);
  const existing = tasks.fixFor(rowId)?.lead;
  if (!tasks.board) return null;
  if (existing || made) {
    const t = existing;
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-dark-border bg-dark-bg px-3 py-2 text-[15px]">
        <Bot size={14} className="text-indigo-500" />
        <span className="text-dark-text">{t ? t.image_label || draft.title : draft.title}</span>
        {t && <span className="rounded-full bg-dark-bg3 px-2 text-[13px] font-semibold text-dark-text2">{FIX_LABEL[tasks.fixFor(rowId)!.stage]}</span>}
        {t && whoseTurn(t) && <span className="text-[15px] text-dark-text3">· {whoseTurn(t)}</span>}
        <a href="/v2/tasks" className="ml-auto text-[15px] font-semibold text-dark-accent">Open in Tasks</a>
      </div>
    );
  }
  return (
    <div className="mt-4">
      <p className="flex items-center gap-1.5 text-[15px] text-dark-text3"><Lightbulb size={13} /> {why}</p>
      {editing ? (
        <CreateTaskForm board={tasks.board} connectionKey={tasks.connectionKey} style={style} draft={draft} onCreated={(id) => { setMade(id); setEditing(false); }} onCancel={() => setEditing(false)} />
      ) : (
        <ProposalCard board={tasks.board} connectionKey={tasks.connectionKey} style={style} draft={draft} botId={BOT} onEdit={() => setEditing(true)} onCreated={setMade} />
      )}
    </div>
  );
}

/* ── the order's size grid ────────────────────────────────────────────── */
function OrderGrid({ s, order, onPhoto }: { s: StyleRec; order: Order; onPhoto: (p: string) => void }) {
  return (
    <Card title={`${order.label} · ${order.po}`} icon={<Package size={14} />} right={<span className="text-[15px] text-dark-text3">{fmt(order.date)} · {total(order)} pcs</span>}>
      <div className="overflow-x-auto">
        <table className="min-w-full text-[15px] tabular-nums">
          <thead>
            <tr className="text-[13px] text-dark-text3">
              <th className="py-1.5 pr-3 text-left font-normal">Color</th>
              {order.sizes.map((z) => <th key={z} className="px-2 py-1.5 text-center font-mono font-normal">{z}</th>)}
              <th className="border-l border-dark-border px-2 py-1.5 text-center font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map(([c, q]) => {
              const p = s.colors.find((x) => x.c === c)?.photo;
              return (
                <tr key={c} className="border-t border-dark-border">
                  <td className="py-1.5 pr-3">
                    <span className="inline-flex items-center gap-2">
                      {p ? <button type="button" onClick={() => onPhoto(p)}><img src={pic(p)} alt="" className="h-10 w-8 rounded object-cover" /></button> : <span className="h-10 w-8 rounded bg-dark-bg3" />}
                      <b className="text-dark-text">{c}</b>
                    </span>
                  </td>
                  {q.map((n, i) => <td key={i} className="px-2 text-center text-dark-text2">{n || "–"}</td>)}
                  <td className="border-l border-dark-border px-2 text-center font-semibold text-dark-text">{q.reduce((a, b) => a + b, 0)}</td>
                </tr>
              );
            })}
            <tr className="border-t border-dark-border font-semibold text-dark-text">
              <td className="py-1.5">Total</td>
              {order.sizes.map((_, j) => <td key={j} className="px-2 text-center">{order.lines.reduce((a, [, q]) => a + (q[j] || 0), 0)}</td>)}
              <td className="border-l border-dark-border px-2 text-center">{total(order)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ── notes with the agent (English + Chinese) ─────────────────────────── */
function Notes({ s, level, canEdit, update }: { s: StyleRec; level: LevelKey; canEdit: boolean; update: (fn: (st: StyleRec) => void) => void }) {
  const [all, setAll] = useState(true);
  const [text, setText] = useState("");
  const [who, setWho] = useState("You");
  const list = all ? s.notes : s.notes.filter((n) => n.level === level);
  return (
    <Card title="Notes with the agent" icon={<MessageSquare size={14} />}
      right={
        <div className="flex gap-1 text-[15px]">
          <button type="button" onClick={() => setAll(true)} className={`rounded-lg px-2 py-0.5 ${all ? "bg-dark-bg3 font-semibold text-dark-text" : "text-dark-text3"}`}>All</button>
          <button type="button" onClick={() => setAll(false)} className={`rounded-lg px-2 py-0.5 ${!all ? "bg-dark-bg3 font-semibold text-dark-text" : "text-dark-text3"}`}>This step</button>
        </div>
      }>
      <div className="max-h-[360px] space-y-2 overflow-y-auto pr-1">
        {list.length === 0 && <p className="text-[15px] text-dark-text3">No notes on this step yet.</p>}
        {list.map((n, i) => (
          <div key={i} className="rounded-xl bg-dark-bg px-3 py-2">
            <div className="flex items-center gap-2 text-[13px] text-dark-text3"><Who name={n.who} /> {fmt(n.date)} · {LEVELS.find((l) => l.key === n.level)?.label}</div>
            <p className="mt-1 text-[15px] text-dark-text">{n.text}</p>
            {n.zh && <p className="text-[15px] text-dark-text3">{n.zh}</p>}
          </div>
        ))}
      </div>
      {canEdit && (
        <form className="mt-3 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (!t) return; update((st) => { st.notes.push({ who, date: today(), text: t, level }); }); setText(""); }}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a note… (the bot adds the Chinese when it goes to the agent)" className="input-field min-h-[56px] py-2" />
          <div className="flex flex-wrap items-center gap-2">
            <select value={who} onChange={(e) => setWho(e.target.value)} className="input-field h-8">{WHO.map((w) => <option key={w}>{w}</option>)}</select>
            <button type="submit" className="btn-primary h-8">Add note</button>
          </div>
        </form>
      )}
    </Card>
  );
}
