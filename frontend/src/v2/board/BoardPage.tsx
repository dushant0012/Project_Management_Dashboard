/**
 * Board: every dashboard in one list, so nothing is skipped. Each line says
 * what Farzan asked for, who has it, what data the page really holds, and its
 * to-dos. The to-dos are Task Management tasks ("Audit: board:<line id>").
 * Data: backend/v2/sources/board.py.
 */
import { ChevronDown, ExternalLink, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChoiceMenu } from "../../components/task_management/ui";
import { useCreateRowsMutation, useGetPageQuery, useUpdateRowMutation } from "../api/v2Api";
import { PageTaskViews } from "../tasks/PageTaskViews";
import { fixStage, taskStyleFor, usePageTasks } from "../tasks/recordTasks";
import type { Row } from "../types";
import { PageHeader } from "../ui/PageHeader";

const PAGE = "board";

type State = "live" | "sample" | "empty" | "tool" | "not_built" | "blocked" | "reading" | "error";
const STATE_TONE: Record<State, string> = {
  live: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300",
  sample: "bg-amber-500/10 text-amber-800 ring-amber-500/30 dark:text-amber-200",
  empty: "bg-dark-bg3 text-dark-text2 ring-dark-border",
  tool: "bg-dark-bg3 text-dark-text2 ring-dark-border",
  reading: "bg-dark-bg3 text-dark-text2 ring-dark-border",
  not_built: "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300",
  blocked: "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300",
  error: "bg-red-500/10 text-red-700 ring-red-500/30 dark:text-red-300",
};
const FILTERS: { key: State | "all" | "todo"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "todo", label: "Has open to-dos" },
  { key: "not_built", label: "Not built" },
  { key: "sample", label: "Sample numbers" },
  { key: "blocked", label: "Blocked" },
  { key: "live", label: "Real data" },
];
const EVERYONE = "Everyone";

const text = (r: Row, k: string) => String(r.fields[k] ?? "");
const stateOf = (r: Row) => text(r, "state") as State;

function StatePill({ row }: { row: Row }) {
  return <span className={`inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold ring-1 ring-inset ${STATE_TONE[stateOf(row)] ?? STATE_TONE.empty}`}>{text(row, "state_label")}</span>;
}

function Stat({ label, value, hint, tone }: { label: string; value: number; hint: string; tone?: "red" | "amber" | "green" }) {
  const color = !value || !tone ? "text-dark-text" : tone === "red" ? "text-red-600 dark:text-red-300" : tone === "amber" ? "text-amber-600 dark:text-amber-300" : "text-emerald-600 dark:text-emerald-300";
  return (
    <div className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
      <div className="text-[11px] font-bold uppercase tracking-wide text-dark-text3">{label}</div>
      <div className={`mt-1 text-3xl font-bold tabular-nums ${color}`}>{value}</div>
      <div className="mt-1 text-[12px] text-dark-text3">{hint}</div>
    </div>
  );
}

/** A text box that saves when you leave it. */
function Saved({ row, field, label, placeholder, area }: { row: Row; field: string; label: string; placeholder: string; area?: boolean }) {
  const [save] = useUpdateRowMutation();
  const cur = text(row, field);
  const [v, setV] = useState(cur);
  useEffect(() => setV(cur), [cur]);
  const commit = () => v.trim() !== cur && void save({ page: PAGE, row: row.id, changes: { [field]: v } });
  const cls = "mt-1 w-full rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1.5 text-[13px] text-dark-text outline-none focus:border-dark-accent/60";
  return (
    <label className="block">
      <span className="text-[11px] font-bold uppercase tracking-wider text-dark-text3">{label}</span>
      {area ? <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder={placeholder} rows={2} autoComplete="off" className={cls} /> : <input value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder={placeholder} autoComplete="off" className={`${cls} h-9`} />}
    </label>
  );
}

function Fact({ label, children }: { label: string; children: string }) {
  return <div><div className="text-[11px] font-bold uppercase tracking-wider text-dark-text3">{label}</div><p className="mt-1 text-[13px] text-dark-text2">{children || "Nothing written yet."}</p></div>;
}

export function BoardPage({ canEdit }: { canEdit: boolean }) {
  // A page that is slow to read (Sales reads the live stores) fills in a few seconds later.
  const [reading, setReading] = useState(false);
  const { data, isLoading, isError } = useGetPageQuery({ page: PAGE }, { pollingInterval: reading ? 4000 : 0 });
  useEffect(() => setReading(Boolean((data?.meta as { partial?: boolean } | undefined)?.partial)), [data]);
  const { board, connectionKey, fixFor, tasks } = usePageTasks(PAGE);
  const [update] = useUpdateRowMutation();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [owner, setOwner] = useState(EVERYONE);
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState("");

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const openOf = (r: Row) => fixFor(r.id)?.openCount ?? 0;
  const owners = useMemo(() => [EVERYONE, ...Array.from(new Set(rows.map((r) => text(r, "owner")).filter(Boolean))).sort(), "Nobody yet"], [rows]);

  const shown = rows.filter((r) => {
    const ql = q.trim().toLowerCase();
    return (
      (filter === "all" || (filter === "todo" ? openOf(r) > 0 : stateOf(r) === filter)) &&
      (owner === EVERYONE || (owner === "Nobody yet" ? !text(r, "owner") : text(r, "owner") === owner)) &&
      (!ql || `${r.title} ${text(r, "asked")} ${text(r, "owner")} ${text(r, "note")}`.toLowerCase().includes(ql))
    );
  });
  const groups = Array.from(new Set(shown.map((r) => r.group ?? "")));
  const count = (s: State) => rows.filter((r) => stateOf(r) === s).length;
  const openTasks = tasks.filter((t) => fixStage(t) !== "fixed");
  const stuck = tasks.filter((t) => fixStage(t) === "stuck").length;
  const filterCount = (k: (typeof FILTERS)[number]["key"]) => (k === "all" ? rows.length : k === "todo" ? rows.filter((r) => openOf(r) > 0).length : count(k));

  return (
    <div className="min-w-0 space-y-5 p-4 sm:p-6">
      <PageHeader title="Board" description="Every dashboard in one list: what was asked, who has it, what data it holds, and what is left to do." />

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(130px,100%),1fr))] gap-3">
        <Stat label="On the list" value={rows.length} hint="Dashboards and asks" />
        <Stat label="Real data" value={count("live")} hint="Reading real records" tone="green" />
        <Stat label="Sample numbers" value={count("sample")} hint="Some numbers are made up" tone="amber" />
        <Stat label="Not built" value={count("not_built") + count("blocked")} hint={`${count("blocked")} blocked`} tone="red" />
        <Stat label="Open to-dos" value={openTasks.length} hint={stuck ? `${stuck} stuck` : "None stuck"} tone={stuck ? "red" : undefined} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-semibold transition-colors duration-150 ${filter === f.key ? "border-dark-accent bg-dark-accent text-white" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:text-dark-text"}`}>
              {f.label}<span className={`tabular-nums ${filter === f.key ? "text-white/80" : "text-dark-text3"}`}>{filterCount(f.key)}</span>
            </button>
          ))}
        </div>
        <span className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg2 px-2.5 text-[12px] font-semibold text-dark-text2">
          <ChoiceMenu value={owner} options={owners} render={(o) => <span className="text-[12px]">{o}</span>} onPick={setOwner} label="Who has it" />
        </span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a dashboard or an ask…" autoComplete="off" aria-label="Search the board" className="input-field ml-auto h-8 w-full text-[13px] sm:w-64" />
      </div>

      {isLoading && <div className="space-y-2">{Array.from({ length: 8 }, (_, i) => <div key={i} className="h-14 animate-pulse rounded-2xl bg-dark-bg3" />)}</div>}
      {isError && <p className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 text-[13px] text-red-600 dark:text-red-300">The board could not be loaded. Check that the backend is running, then refresh.</p>}
      {!isLoading && !isError && shown.length === 0 && <p className="rounded-2xl border border-dark-border bg-dark-bg2 p-6 text-center text-[13px] text-dark-text3">Nothing matches. Clear the search or pick “All”.</p>}

      {groups.map((g) => (
        <section key={g} className="overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm">
          <h2 className="border-b border-dark-border px-4 py-3 text-sm font-bold text-dark-text">{g} <span className="ml-1 text-[12px] font-normal text-dark-text3">{shown.filter((r) => (r.group ?? "") === g).length}</span></h2>
          <ul className="divide-y divide-dark-border">
            {shown.filter((r) => (r.group ?? "") === g).map((r) => {
              const fix = fixFor(r.id);
              const open = openId === r.id;
              const page = text(r, "page");
              const stuckHere = (fix?.tasks ?? []).filter((t) => fixStage(t) === "stuck").length;
              return (
                <li key={r.id}>
                  <button type="button" onClick={() => setOpenId(open ? "" : r.id)} aria-expanded={open}
                    className="grid w-full cursor-pointer items-center gap-x-3 gap-y-1.5 px-4 py-3 text-left transition-colors duration-150 hover:bg-dark-bg3/50 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,2fr)_minmax(0,0.8fr)_auto]">
                    <span className="min-w-0 truncate text-[14px] font-semibold text-dark-text">{r.title}</span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatePill row={r} />
                      {r.fields.records != null && <span className="text-[12px] tabular-nums text-dark-text3">{Number(r.fields.records).toLocaleString()} records</span>}
                    </span>
                    <span className="min-w-0 text-[12px] text-dark-text2 lg:truncate">{text(r, "asked") || <span className="text-dark-text3">No ask written</span>}</span>
                    <span className="min-w-0 truncate text-[12px] text-dark-text2">{text(r, "owner") || <span className="text-dark-text3">Nobody yet</span>}</span>
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold">
                      <span className={`rounded-full px-2 py-0.5 ${fix?.openCount ? "bg-dark-accent/10 text-dark-accent" : "bg-dark-bg3 text-dark-text3"}`}>{fix?.openCount ?? 0} to do</span>
                      {stuckHere > 0 && <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-red-700 dark:text-red-300">{stuckHere} stuck</span>}
                      <ChevronDown size={15} className={`ml-auto text-dark-text3 transition-transform duration-150 ${open ? "rotate-180" : ""}`} aria-hidden />
                    </span>
                  </button>

                  {open && (
                    <div className="space-y-4 border-t border-dark-border bg-dark-bg px-4 py-4">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-dark-text2">
                        {text(r, "why") && <span>{text(r, "why")}</span>}
                        {page && <Link to={`/v2/${page}`} className="inline-flex items-center gap-1 font-semibold text-dark-accent">Open the page <ExternalLink size={11} /></Link>}
                        {canEdit && Number(r.fields.added) === 1 && (
                          <button type="button" onClick={() => { setOpenId(""); void update({ page: PAGE, row: r.id, changes: { removed: true } }); }} className="ml-auto inline-flex cursor-pointer items-center gap-1 font-semibold text-red-600 dark:text-red-300"><Trash2 size={12} /> Remove this line</button>
                        )}
                      </div>
                      {canEdit ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Saved row={r} field="asked" label="What Farzan asked for" placeholder="In his words" area />
                          <Saved row={r} field="note" label="Notes" placeholder="What came in, what is missing, where the data is" area />
                          <Saved row={r} field="owner" label="Who has it" placeholder="A person or a team" />
                          <Saved row={r} field="blocked" label="Blocked by" placeholder="Leave empty when nothing blocks it" />
                        </div>
                      ) : (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Fact label="What Farzan asked for">{text(r, "asked")}</Fact>
                          <Fact label="Notes">{text(r, "note")}</Fact>
                        </div>
                      )}
                      {board ? (
                        <div className="overflow-x-auto"><PageTaskViews board={board} connectionKey={connectionKey} tasks={fix?.tasks ?? []} newTaskStyle={taskStyleFor(PAGE, r.id)} storageKey={`v2:${PAGE}:todo`}
                          toolbar={<span className="text-sm font-semibold text-dark-text">To-dos for {r.title}</span>} emptyText="No to-dos yet. Press “New task” to add the first one." /></div>
                      ) : <div className="h-20 animate-pulse rounded-xl bg-dark-bg3" />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {canEdit && !isLoading && !isError && <AddLine />}
    </div>
  );
}

function AddLine() {
  const [create, { isLoading }] = useCreateRowsMutation();
  const [title, setTitle] = useState("");
  const [asked, setAsked] = useState("");
  return (
    <form className="flex flex-wrap gap-2 rounded-2xl border border-dashed border-dark-border p-3"
      onSubmit={(e) => { e.preventDefault(); if (!title.trim()) return; void create({ page: PAGE, data: { title, asked } }).unwrap().then(() => { setTitle(""); setAsked(""); }); }}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a dashboard or an ask" autoComplete="off" aria-label="Name" className="input-field h-9 min-w-[160px] flex-1 text-[13px]" />
      <input value={asked} onChange={(e) => setAsked(e.target.value)} placeholder="What was asked for" autoComplete="off" aria-label="What was asked for" className="input-field h-9 min-w-[160px] flex-[2] text-[13px]" />
      <button type="submit" disabled={isLoading || !title.trim()} className="btn-secondary inline-flex h-9 items-center gap-1"><Plus size={14} /> Add</button>
    </form>
  );
}
